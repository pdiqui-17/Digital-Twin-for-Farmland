"""Kịch bản co giãn và chịu lỗi ở mức MÁY (node), dành cho cluster nhiều node (AKS).

S5 cluster_autoscale : tải tăng -> HPA đòi thêm pod processor -> node hết chỗ, pod Pending
                       -> Cluster Autoscaler thêm node -> pod chạy -> hết tải thì bớt node
S6 node_failure      : một node rời cluster khi hệ thống đang chạy
                       drain: bảo trì có kế hoạch (pod được đuổi gọn, StatefulSet chuyển ổ Azure Disk sang node khác)
                       stop : VM bị tắt đột ngột (az vmss stop --skip-shutdown), như máy hỏng

Mọi thay đổi được khôi phục trong try/finally (tải, request CPU, HPA, cordon, VM, taint).
"""
from __future__ import annotations

import copy
import json
import re
import shutil
import subprocess
import threading
import time

import scenarios as sc
from common import Env, log, q_cpu, q_db_rate, q_ingest_rate, q_latency, rnd, write_csv

AKS_LABEL = "kubernetes.azure.com/cluster"


# --------------------------------------------------------------------------- tiện ích node/pod
def _nodes(env: Env) -> list[dict]:
    return env.kjson("get", "nodes", ns=False)["items"]


def _node_ready(n: dict) -> bool:
    return any(c["type"] == "Ready" and c["status"] == "True" for c in n["status"].get("conditions", []))


def _is_aks(env: Env) -> bool:
    return any(AKS_LABEL in n["metadata"].get("labels", {}) for n in _nodes(env))


def _cpu_m(v: str | None) -> int:
    if not v:
        return 0
    return int(float(v[:-1])) if v.endswith("m") else int(float(v) * 1000)


def _free_cpu_by_node(env: Env) -> dict[str, int]:
    """CPU còn trống theo requests (millicore) trên mỗi node Ready và không bị cordon."""
    free = {n["metadata"]["name"]: _cpu_m(n["status"]["allocatable"]["cpu"]) for n in _nodes(env)
            if _node_ready(n) and not n["spec"].get("unschedulable")}
    for p in env.kjson("get", "pods", "-A", ns=False)["items"]:
        node = p["spec"].get("nodeName")
        if node not in free or p["status"].get("phase") in ("Succeeded", "Failed"):
            continue
        for c in p["spec"]["containers"]:
            free[node] -= _cpu_m(c.get("resources", {}).get("requests", {}).get("cpu"))
    return free


def _pending(env: Env, app: str | None = None) -> int:
    sel = ["-l", f"app.kubernetes.io/name={app}"] if app else []
    return sum(1 for p in env.kjson("get", "pods", *sel)["items"]
               if p["status"].get("phase") == "Pending" and not p["spec"].get("nodeName"))


def _processor_resources(env: Env) -> dict:
    return env.kjson("get", "deploy", "processor")["spec"]["template"]["spec"]["containers"][0].get("resources", {})


def _set_processor_resources(env: Env, res: dict) -> None:
    env.kubectl("patch", "deploy/processor", "--type=json", "-p", json.dumps(
        [{"op": "replace", "path": "/spec/template/spec/containers/0/resources", "value": res}]))
    env.rollout_wait("deploy/processor", timeout=600)


def _group_lag(env: Env, group: str) -> int | None:
    out = env.kubectl("exec", "kafka-0", "--", "/opt/kafka/bin/kafka-consumer-groups.sh",
                      "--bootstrap-server", "localhost:9092", "--describe", "--group", group, check=False)
    lags = [int(c) for line in out.splitlines()[1:] for c in line.split()[5:6] if c.isdigit()]
    return sum(lags) if lags else None


def _reset_twin_backlog(env: Env, timeout: int = 900) -> None:
    """Bỏ bản tin cảm biến ảo còn tồn cho twin (twin xử lý ~300 msg/s, tải S5 cao hơn nhiều).

    Phải đợi processor xả hết telemetry.raw trước: nếu không, phần processor đẩy sang telemetry.clean sau lúc
    reset lại thành tồn đọng mới cho twin.
    """
    t0 = time.time()
    while time.time() - t0 < timeout:
        lag = _group_lag(env, "processor-telemetry-group")
        if lag is not None and lag < 1000:
            break
        log(f"   chờ processor xả telemetry.raw (lag {lag})")
        time.sleep(15)
    log("   bỏ tồn đọng telemetry.clean của twin-service (chỉ dữ liệu cảm biến ảo của thí nghiệm)")
    env.kubectl("scale", "deploy/twin-service", "--replicas=0")
    kafka = ["exec", "kafka-0", "--", "/opt/kafka/bin/kafka-consumer-groups.sh",
             "--bootstrap-server", "localhost:9092", "--group", "twin-service"]
    for _ in range(40):  # group phải rỗng mới reset được (consumer cũ rời group)
        if "Empty" in env.kubectl(*kafka, "--describe", "--state", check=False):
            break
        time.sleep(3)
    out = env.kubectl(*kafka, "--topic", "telemetry.clean", "--reset-offsets", "--to-latest", "--execute", check=False)
    if "NEW-OFFSET" not in out:
        log(f"   ! reset offset không thành công:\n{out}")
    env.kubectl("scale", "deploy/twin-service", "--replicas=1")
    env.rollout_wait("deploy/twin-service")


# --------------------------------------------------------------------------- S5
def s5_events(rows: list[dict], n0: int, expected: float) -> dict[str, float]:
    """Các mốc của S5 tính trên cả dòng thời gian (node mới có thể Ready sau khi pha tải đã kết thúc)."""
    f = lambda v: float(v) if v not in (None, "") else None  # noqa: E731
    ev: dict[str, float] = {}
    for r in rows:
        t, nodes, ready = f(r["t_s"]), int(f(r["nodes"])), int(f(r["nodes_ready"]))
        want, run, pend = int(f(r["processor_desired"])), int(f(r["processor_ready"])), int(f(r["processor_pending"]))
        if pend and "first_pending_s" not in ev:
            ev["first_pending_s"] = t
        if nodes > n0 and "node_added_s" not in ev:
            ev["node_added_s"] = t
        if ready > n0 and "node_ready_s" not in ev:
            ev["node_ready_s"] = t
        if "node_ready_s" in ev and "all_running_s" not in ev and not pend and run == want > 1:
            ev["all_running_s"] = t
        db = f(r.get("db_rows_s"))
        if db is not None and db >= 0.95 * expected and "throughput_ok_s" not in ev:
            ev["throughput_ok_s"] = t
        if r["phase"] == "scale_in" and "node_ready_s" in ev and nodes <= n0 and "node_removed_s" not in ev:
            ev["node_removed_s"] = t
        if r["phase"] == "scale_in" and "load_end_s" not in ev:
            ev["load_end_s"] = t
    return ev


def cluster_autoscale(env: Env, rate: int, cpu: str, load_s: int, scaledown_timeout: int,
                      interval: int = 10) -> None:
    """Tải `rate` msg/s + pod processor lớn (request = limit = `cpu`) để 4 pod không vừa các node hiện có."""
    if not _is_aks(env):
        log("   ! cluster không phải AKS (không có Cluster Autoscaler), bỏ qua S5")
        return
    tick = sc._tick_seconds(env)
    # Mỗi cảm biến gửi 1 bản tin mỗi tick: tick 1 s (k3d) và 5 s (cloud/AKS) cần số cảm biến ảo khác nhau
    virtual = max(0, round(rate * tick / sc.ZONES) - sc.REAL_PER_ZONE)
    log(f"== S5: Cluster Autoscaler (tải ~{rate} msg/s = {virtual} cảm biến ảo/zone ở tick {tick:g}s, "
        f"processor request=limit={cpu})")
    expected = round(sc.ZONES * (sc.REAL_PER_ZONE + virtual) / tick, 1)
    orig_v = sc._sim_virtual(env)
    orig_hpa = sc._hpa_get(env)
    orig_res = _processor_resources(env)
    n0 = len(_nodes(env))
    want = _cpu_m(cpu)
    free = _free_cpu_by_node(env)
    cur = _cpu_m(orig_res.get("requests", {}).get("cpu"))  # pod processor hiện tại sẽ được thay
    fit = sum((f + cur) // want for f in free.values())
    log(f"   {n0} node, CPU trống theo requests: { {k[-8:]: f'{v}m' for k, v in free.items()} }"
        f" -> ước tính vừa khoảng {fit} pod {cpu}")
    if fit >= 4:
        log("   ! 4 pod vẫn vừa các node hiện có: Cluster Autoscaler có thể không cần thêm node (tăng --ca-cpu)")

    rows: list[dict] = []
    t0 = time.time()

    def sample(phase: str) -> dict:
        nodes = _nodes(env)
        want_r, ready_r = sc._processor_replicas(env)
        row = {"phase": phase, "t_s": round(time.time() - t0), "nodes": len(nodes),
               "nodes_ready": sum(1 for n in nodes if _node_ready(n)),
               "processor_desired": want_r, "processor_ready": ready_r, "processor_pending": _pending(env, "processor"),
               "expected_msg_s": expected if phase == "load" else "",
               "ingest_msg_s": rnd(env.prom(q_ingest_rate("1m")), 1), "db_rows_s": rnd(env.prom(q_db_rate("1m")), 1),
               "lat_p95_s": rnd(env.prom(q_latency(0.95, "1m")), 3),
               "processor_cpu_cores": rnd(env.prom(q_cpu(env.namespace, "processor", "1m")), 3)}
        t = row["t_s"]
        rows.append(row)
        log(f"   [{phase}] t={t:>4}s node={row['nodes_ready']}/{row['nodes']} "
            f"processor={ready_r}/{want_r} pending={row['processor_pending']} "
            f"db={row['db_rows_s']}/{expected} p95={row['lat_p95_s']}s")
        return row

    restored = False

    def restore() -> None:
        nonlocal restored
        if restored:
            return
        restored = True
        log("   khôi phục tải, request CPU, HPA")
        sc._set_sim_virtual(env, orig_v)
        _set_processor_resources(env, orig_res)
        sc._hpa_restore(env, orig_hpa)

    try:
        big = copy.deepcopy(orig_res)
        big.setdefault("requests", {})["cpu"] = cpu
        big.setdefault("limits", {})["cpu"] = cpu
        log("-- chuẩn bị: 1 pod processor cỡ lớn, HPA 1-4")
        sc._hpa_limit(env, orig_hpa, 1, 1)
        env.kubectl("scale", "deploy/processor", "--replicas=1")
        _set_processor_resources(env, big)
        sc._wait_processor(env, 1, timeout=300)
        sc._hpa_limit(env, orig_hpa, 1, 4)
        log(f"-- pha tải: {expected} msg/s trong {load_s}s")
        t0 = time.time()
        sc._set_sim_virtual(env, virtual)
        while time.time() - t0 < load_s:
            sample("load")
            time.sleep(interval)
        restore()
        _reset_twin_backlog(env)
        log(f"-- pha thu hẹp: chờ Cluster Autoscaler bớt node (tối đa {scaledown_timeout}s)")
        t_in = time.time()
        while time.time() - t_in < scaledown_timeout:
            if sample("scale_in")["nodes"] <= n0:
                break
            time.sleep(30)
        else:
            log("   ! hết thời gian chờ bớt node (Cluster Autoscaler vẫn sẽ tự bớt sau)")
    finally:
        restore()
        write_csv(env.out_dir / "s5_cluster_autoscale.csv", rows)
        ev = s5_events(rows, n0, expected)
        summary = {"nodes_before": n0, "nodes_max": max((r["nodes"] for r in rows), default=n0),
                   "processor_max": max((r["processor_ready"] for r in rows), default=0),
                   "expected_msg_s": expected, "processor_cpu": cpu, **ev}
        write_csv(env.out_dir / "s5_summary.csv", [summary])
        log(f"   tóm tắt: {summary}")


# --------------------------------------------------------------------------- S6
def _az() -> str:
    path = shutil.which("az") or shutil.which("az.cmd")
    if not path:
        raise RuntimeError("Thiếu Azure CLI (az) cho S6 mode stop")
    return path


def _vmss_of(node: dict) -> tuple[str, str, str]:
    m = re.search(r"resourceGroups/([^/]+)/providers/Microsoft.Compute/virtualMachineScaleSets/([^/]+)"
                  r"/virtualMachines/(\d+)", node["spec"].get("providerID", ""), re.I)
    if not m:
        raise RuntimeError(f"Node {node['metadata']['name']} không thuộc VM Scale Set")
    return m.group(1), m.group(2), m.group(3)


def _az_vmss(action: str, rg: str, vmss: str, iid: str, *extra: str) -> None:
    cmd = [_az(), "vmss", action, "-g", rg, "-n", vmss, "--instance-ids", iid, *extra]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    if r.returncode != 0 and "--skip-shutdown" in extra:  # bản az cũ không có cờ này
        r = subprocess.run([c for c in cmd if c != "--skip-shutdown"], capture_output=True, text=True, timeout=900)
    if r.returncode != 0:
        raise RuntimeError(f"az vmss {action} lỗi: {r.stderr.strip()}")


class _ApiProbe:
    """Mỗi giây gọi GET /zones qua Ingress: mã HTTP và lastDataAt mới nhất (dữ liệu có còn chảy tới twin)."""

    def __init__(self, env: Env):
        self.env, self.samples, self._stop = env, [], threading.Event()
        self._t = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.is_set():
            code, latest = sc._max_last_data(self.env)
            self.samples.append((time.time(), code, latest))
            time.sleep(1)

    def __enter__(self) -> "_ApiProbe":
        self._t.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._stop.set()
        self._t.join(timeout=10)


def node_failure(env: Env, mode: str, node_name: str | None, timeout: int, oos_after: int) -> None:
    log(f"== S6 ({mode}): một node rời cluster khi hệ thống đang chạy")
    nodes = _nodes(env)
    if len(nodes) < 2:
        log("   ! cần ít nhất 2 node, bỏ qua S6")
        return
    if mode == "stop" and not _is_aks(env):
        log("   ! mode stop cần VM Scale Set (AKS), bỏ qua")
        return
    if not node_name:  # mặc định: node đang chạy kafka-0 (StatefulSet có ổ đĩa)
        node_name = env.kjson("get", "pod", "kafka-0")["spec"]["nodeName"]
    victim = next(n for n in nodes if n["metadata"]["name"] == node_name)
    gap_limit = max(3 * sc._tick_seconds(env), 4.0)
    sc._wait_twin_caught_up(env)
    sc._wait_steady(env, gap_limit)

    farm = [p for p in env.kjson("get", "pods")["items"] if p["spec"].get("nodeName") == node_name
            and p["status"].get("phase") == "Running" and not p["metadata"].get("ownerReferences", [{}])[0].get(
                "kind") == "Job"]
    kind = {"ReplicaSet": "Deployment"}  # pod của Deployment thuộc ReplicaSet
    apps = {p["metadata"]["labels"].get("app.kubernetes.io/name"):
            kind.get(p["metadata"]["ownerReferences"][0]["kind"], p["metadata"]["ownerReferences"][0]["kind"])
            for p in farm if p["metadata"].get("ownerReferences")}
    old_uids = {p["metadata"]["uid"] for p in farm}
    log(f"   node {node_name}: {len(apps)} thành phần {sorted(apps)}")
    n0 = len(nodes)
    rec: dict[str, float] = {}
    new_node: dict[str, str] = {}
    ev: dict[str, float] = {}
    rows: list[dict] = []
    rg = vmss = iid = ""
    drain_proc: subprocess.Popen | None = None
    oos = False

    with _ApiProbe(env) as probe:
        time.sleep(5)
        t0 = time.time()
        try:
            if mode == "drain":
                log("-- kubectl drain (đuổi pod gọn gàng, như bảo trì hoặc Cluster Autoscaler thu hồi node)")
                drain_proc = subprocess.Popen(
                    ["kubectl", "--context", env.context, "drain", node_name, "--ignore-daemonsets",
                     "--delete-emptydir-data", "--timeout=900s"], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            else:
                rg, vmss, iid = _vmss_of(victim)
                log(f"-- tắt đột ngột VM {vmss}/{iid} (az vmss stop --skip-shutdown)")
                _az_vmss("stop", rg, vmss, iid, "--skip-shutdown", "--no-wait")
            while time.time() - t0 < timeout:
                t = round(time.time() - t0)
                ns = _nodes(env)
                vn = next((n for n in ns if n["metadata"]["name"] == node_name), None)
                if vn is not None and not _node_ready(vn) and "node_notready_s" not in ev:
                    ev["node_notready_s"] = t
                if len(ns) > n0 and "node_added_s" not in ev:
                    ev["node_added_s"] = t
                pods = env.kjson("get", "pods")["items"]
                for app in apps:
                    if app in rec:
                        continue
                    for p in pods:
                        if (p["metadata"]["labels"].get("app.kubernetes.io/name") == app
                                and p["metadata"]["uid"] not in old_uids and env.pod_ready(p)
                                and p["spec"].get("nodeName") != node_name):
                            rec[app] = t
                            new_node[app] = p["spec"]["nodeName"]
                            log(f"   t={t:>4}s {app} chạy lại trên {p['spec']['nodeName']}")
                            break
                # StatefulSet trên node chết hẳn: Kubernetes không tự tạo lại (tránh 2 bản cùng ghi một ổ).
                # Mô phỏng người vận hành xác nhận node đã tắt: taint out-of-service -> xóa pod, tháo ổ.
                if (mode == "stop" and not oos and oos_after >= 0 and "node_notready_s" in ev
                        and t - ev["node_notready_s"] >= oos_after
                        and any(k == "StatefulSet" and a not in rec for a, k in apps.items())):
                    log(f"   t={t:>4}s taint out-of-service lên {node_name} (người vận hành xác nhận node đã tắt)")
                    env.kubectl("taint", "nodes", node_name, "node.kubernetes.io/out-of-service=nodeshutdown:NoExecute",
                                "--overwrite", ns=False)
                    ev["out_of_service_s"] = t
                    oos = True
                pend = _pending(env)
                rows.append({"t_s": t, "nodes": len(ns), "nodes_ready": sum(1 for n in ns if _node_ready(n)),
                             "pending_pods": pend, "recovered": len(rec), "components": len(apps)})
                if len(rec) == len(apps):
                    lat = [s for s in probe.samples if s[0] >= time.time() - 20]
                    adv = sc._advances(lat)
                    if lat and all(c == 200 for _, c, _ in lat) and adv and time.time() - adv[-1] < gap_limit:
                        ev["all_recovered_s"] = max(rec.values())
                        break
                time.sleep(5)
            else:
                log(f"   ! hết {timeout}s, còn {sorted(set(apps) - set(rec))} chưa chạy lại")
            time.sleep(15)
        finally:
            log("   khôi phục node")
            if drain_proc is not None:
                drain_proc.kill()
                env.kubectl("uncordon", node_name, ns=False, check=False)
            if mode == "stop":
                if oos:
                    env.kubectl("taint", "nodes", node_name, "node.kubernetes.io/out-of-service-", ns=False, check=False)
                try:
                    _az_vmss("start", rg, vmss, iid)
                except Exception as e:  # noqa: BLE001
                    log(f"   ! không bật lại được VM, bật tay: az vmss start -g {rg} -n {vmss} --instance-ids {iid}\n{e}")

    s = [x for x in probe.samples if x[0] >= t0]
    api = [c for _, c, _ in s]
    pts = [t0] + [a for a in sc._advances(s) if a > t0] + ([s[-1][0]] if s else [])
    gaps = [(a, b) for a, b in zip(pts, pts[1:]) if b - a > gap_limit]
    fails = [x[0] for x in s if x[1] != 200]
    comp = [{"mode": mode, "component": a, "kind": k, "recovered_s": rec.get(a, ""), "new_node": new_node.get(a, "")}
            for a, k in sorted(apps.items())]
    summary = {"mode": mode, "node": node_name, "components": len(apps), "recovered": len(rec), **ev,
               "api_availability_pct": round(100 * sum(1 for c in api if c == 200) / max(len(api), 1), 1),
               "api_downtime_s": round(max(fails) - min(fails), 1) if fails else 0.0,
               "data_gap_s": round(max((b - a for a, b in gaps), default=0.0), 1),
               "data_recovered_s": round(gaps[-1][1] - t0, 1) if gaps else 0.0}
    log(f"   tóm tắt: {summary}")
    prev = [r for r in _read(env, "s6_node_failure.csv") if r.get("mode") != mode]
    write_csv(env.out_dir / "s6_node_failure.csv", prev + comp)
    prev = [r for r in _read(env, "s6_summary.csv") if r.get("mode") != mode]
    write_csv(env.out_dir / "s6_summary.csv", prev + [summary])
    write_csv(env.out_dir / f"s6_timeline_{mode}.csv", rows)
    _wait_nodes_ready(env, n0)


def _read(env: Env, name: str) -> list[dict]:
    from common import read_csv
    return read_csv(env.out_dir / name)


def _wait_nodes_ready(env: Env, n: int, timeout: int = 600) -> None:
    t0 = time.time()
    while time.time() - t0 < timeout:
        ns = _nodes(env)
        if sum(1 for x in ns if _node_ready(x) and not x["spec"].get("unschedulable")) >= n:
            return
        time.sleep(10)
    log(f"   ! sau {timeout}s vẫn chưa đủ {n} node Ready")
