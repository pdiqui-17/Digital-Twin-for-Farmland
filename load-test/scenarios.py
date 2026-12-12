"""Bốn kịch bản thực nghiệm. Mỗi hàm tự khôi phục cluster về trạng thái ban đầu (try/finally).

S1 step_load      : tăng tải theo bậc (cảm biến ảo của simulator), 1 pod processor cố định
                    -> throughput, độ trễ end-to-end, CPU theo từng mức tải (năng lực của 1 pod)
S2 hpa            : cùng mức tải cao, so sánh HPA tắt (max 1 pod) và HPA bật (tối đa 4 pod)
                    -> số pod theo thời gian, độ trễ, tốc độ xử lý
S3 failover       : xóa pod từng thành phần trong lúc hệ thống chạy
                    -> thời gian pod mới Ready, thời gian dữ liệu chảy lại, API twin có bị ảnh hưởng không
S4 rolling_update : bắn request liên tục vào twin-service khi cập nhật phiên bản
                    -> RollingUpdate (mặc định) so với Recreate: số request lỗi, thời gian gián đoạn
"""
from __future__ import annotations

import json
import time
from datetime import datetime

from common import (Env, Hammer, log, q_cpu, q_db_rate, q_ingest_rate, q_latency, q_mem, rnd, write_csv)

SIM_ENV = "SIMULATOR_VIRTUAL_SENSORS_PER_ZONE"
ZONES = 4
REAL_PER_ZONE = 4  # moisture, temp, humidity, light


def _tick_seconds(env: Env) -> float:
    cm = env.kjson("get", "configmap", "farm-twin-config")
    return int(cm["data"].get("SIMULATOR_TICK_INTERVAL_MS", "5000")) / 1000


def _sim_virtual(env: Env) -> str:
    dep = env.kjson("get", "deploy", "simulator")
    for e in dep["spec"]["template"]["spec"]["containers"][0].get("env", []):
        if e["name"] == SIM_ENV:
            return e.get("value", "0")
    return "0"


def _set_sim_virtual(env: Env, v: int | str) -> None:
    env.kubectl("set", "env", "deploy/simulator", f"{SIM_ENV}={v}")
    env.rollout_wait("deploy/simulator")


def _snapshot(env: Env, w: str) -> dict:
    ns = env.namespace
    mem = env.prom(q_mem(ns, "processor"))
    return {
        "ingest_msg_s": rnd(env.prom(q_ingest_rate(w)), 1),
        "db_rows_s": rnd(env.prom(q_db_rate(w)), 1),
        "lat_p50_s": rnd(env.prom(q_latency(0.50, w)), 3),
        "lat_p95_s": rnd(env.prom(q_latency(0.95, w)), 3),
        "lat_p99_s": rnd(env.prom(q_latency(0.99, w)), 3),
        "processor_cpu_cores": rnd(env.prom(q_cpu(ns, "processor", w)), 3),
        "processor_mem_mib": rnd(None if mem is None else mem / 2**20, 0),
        "simulator_cpu_cores": rnd(env.prom(q_cpu(ns, "simulator", w)), 3),
        # twin-service chỉ 1 replica: độ trễ từ ts cảm biến tới lúc twin áp dụng (gauge)
        "twin_lag_s": rnd(env.prom("max(twin_ingest_lag_seconds)"), 2),
    }


def _processor_replicas(env: Env) -> tuple[int, int]:
    dep = env.kjson("get", "deploy", "processor")
    return dep["spec"].get("replicas", 0), dep["status"].get("readyReplicas", 0)


# --------------------------------------------------------------------------- S1
def step_load(env: Env, steps: list[int], warmup: int, window: int) -> None:
    log("== S1: tăng tải theo bậc (1 pod processor, HPA tạm bỏ)")
    tick = _tick_seconds(env)
    orig = _sim_virtual(env)
    hpa = _hpa_get(env)
    rows: list[dict] = []
    try:
        _hpa_limit(env, hpa, 1, 1)
        env.kubectl("scale", "deploy/processor", "--replicas=1")
        env.rollout_wait("deploy/processor")
        for v in steps:
            sensors = ZONES * (REAL_PER_ZONE + v)
            log(f"-- {v} cảm biến ảo/zone = {sensors} cảm biến, kỳ vọng {sensors / tick:.0f} msg/s")
            _set_sim_virtual(env, v)
            time.sleep(warmup + window)
            row = {"virtual_per_zone": v, "sensors": sensors, "expected_msg_s": round(sensors / tick, 1)}
            row.update(_snapshot(env, f"{window}s"))
            log(f"   {row}")
            rows.append(row)
            write_csv(env.out_dir / "s1_step_load.csv", rows)
    finally:
        log("   khôi phục simulator và HPA")
        _set_sim_virtual(env, orig)
        _hpa_restore(env, hpa)


# --------------------------------------------------------------------------- S2
def _hpa_get(env: Env) -> dict | None:
    out = env.kubectl("get", "hpa", "processor", "-o", "json", check=False)
    return json.loads(out) if out.strip() else None


def _hpa_limit(env: Env, orig: dict | None, mn: int, mx: int) -> None:
    """Đặt min/max của HPA processor; chưa có (k3d) thì tạo HPA tạm (target CPU 70% như chart)."""
    if orig is None and not _hpa_get(env):
        manifest = {
            "apiVersion": "autoscaling/v2", "kind": "HorizontalPodAutoscaler",
            "metadata": {"name": "processor", "labels": {"load-test/temporary": "true"}},
            "spec": {
                "scaleTargetRef": {"apiVersion": "apps/v1", "kind": "Deployment", "name": "processor"},
                "minReplicas": mn, "maxReplicas": mx,
                "metrics": [{"type": "Resource", "resource": {
                    "name": "cpu", "target": {"type": "Utilization", "averageUtilization": 70}}}],
            },
        }
        _apply(env, manifest)
    else:
        env.kubectl("patch", "hpa", "processor", "--type=merge",
                    "-p", json.dumps({"spec": {"minReplicas": mn, "maxReplicas": mx}}))


def _hpa_restore(env: Env, orig: dict | None) -> None:
    if orig is None:
        env.kubectl("delete", "hpa", "processor", "--ignore-not-found")
        env.kubectl("scale", "deploy/processor", "--replicas=1")
    else:
        env.kubectl("patch", "hpa", "processor", "--type=merge", "-p", json.dumps(
            {"spec": {"minReplicas": orig["spec"]["minReplicas"], "maxReplicas": orig["spec"]["maxReplicas"]}}))


def _apply(env: Env, obj: dict) -> None:
    import subprocess
    subprocess.run(["kubectl", "--context", env.context, "-n", env.namespace, "apply", "-f", "-"],
                   input=json.dumps(obj), text=True, check=True, capture_output=True)


def _processor_cpu_limit(env: Env) -> str | None:
    c = env.kjson("get", "deploy", "processor")["spec"]["template"]["spec"]["containers"][0]
    return c.get("resources", {}).get("limits", {}).get("cpu")


def _set_processor_cpu_limit(env: Env, limit: str | None) -> None:
    if limit:
        env.kubectl("set", "resources", "deploy/processor", f"--limits=cpu={limit}")
    else:  # bỏ limit CPU (giá trị gốc của chart)
        env.kubectl("patch", "deploy/processor", "--type=json", "-p", json.dumps(
            [{"op": "remove", "path": "/spec/template/spec/containers/0/resources/limits/cpu"}]), check=False)
    env.rollout_wait("deploy/processor")


def _wait_processor(env: Env, n: int, timeout: int = 180) -> None:
    """Chờ đúng n pod processor Ready và không còn pod nào đang tắt."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        pods = env.pods("processor")
        if len(pods) == n and all(env.pod_ready(p) for p in pods):
            return
        time.sleep(3)
    log(f"   ! chờ {n} pod processor quá {timeout}s, vẫn tiếp tục")


def _drain_backlog(env: Env, orig_hpa: dict | None, orig_v: str, timeout: int = 300) -> None:
    """Giữa hai pha: tắt tải thêm, cho tối đa 4 pod xử lý nốt bản tin tồn trong Kafka (p95 < 2 s)."""
    log("-- xả hàng đợi Kafka còn tồn từ pha trước (tải về mức gốc, tối đa 4 pod)")
    _set_sim_virtual(env, orig_v)
    _hpa_limit(env, orig_hpa, 1, 4)
    t0 = time.time()
    time.sleep(60)
    while time.time() - t0 < timeout:
        p95 = env.prom(q_latency(0.95, "1m"))
        if p95 is not None and p95 < 2:
            log(f"   đã xả xong sau {time.time() - t0:.0f}s (p95 {p95:.2f}s)")
            return
        time.sleep(15)
    log("   ! hết thời gian xả hàng đợi, vẫn tiếp tục")


def hpa(env: Env, virtual: int, duration: int, cpu_limit: str | None, interval: int = 15) -> None:
    log(f"== S2: HPA tắt vs bật ở cùng tải ({virtual} cảm biến ảo/zone)")
    tick = _tick_seconds(env)
    sensors = ZONES * (REAL_PER_ZONE + virtual)
    orig_v = _sim_virtual(env)
    orig_hpa = _hpa_get(env)
    orig_limit = _processor_cpu_limit(env)
    rows: list[dict] = []
    try:
        if cpu_limit:
            log(f"   đặt CPU limit processor = {cpu_limit} (mô phỏng pod nhỏ để 1 pod bão hòa được)")
            _set_processor_cpu_limit(env, cpu_limit)
        for phase, mx in (("hpa_off", 1), ("hpa_on", 4)):
            if phase == "hpa_on":
                _drain_backlog(env, orig_hpa, orig_v)
            log(f"-- pha {phase}: 1 pod, HPA min 1, max {mx}, bật tải")
            _hpa_limit(env, orig_hpa, 1, 1)  # luôn bắt đầu từ đúng 1 pod
            env.kubectl("scale", "deploy/processor", "--replicas=1")
            _wait_processor(env, 1)
            _hpa_limit(env, orig_hpa, 1, mx)
            _set_sim_virtual(env, virtual)
            t0 = time.time()
            while (el := time.time() - t0) < duration:
                time.sleep(interval)
                want, ready = _processor_replicas(env)
                row = {"phase": phase, "t_s": round(time.time() - t0), "replicas_desired": want,
                       "replicas_ready": ready, "expected_msg_s": round(sensors / tick, 1)}
                row.update(_snapshot(env, "1m"))
                rows.append(row)
                log(f"   t={row['t_s']:>4}s pod={ready}/{want} ingest={row['ingest_msg_s']} "
                    f"db={row['db_rows_s']} p95={row['lat_p95_s']}s cpu={row['processor_cpu_cores']}")
            write_csv(env.out_dir / "s2_hpa.csv", rows)
    finally:
        log("   khôi phục simulator, HPA, CPU limit")
        _set_sim_virtual(env, orig_v)
        _hpa_restore(env, orig_hpa)
        if cpu_limit:
            _set_processor_cpu_limit(env, orig_limit)


# --------------------------------------------------------------------------- S3
def _max_last_data(env: Env) -> tuple[int, float | None]:
    code, zones, _ = env.twin_get("/zones", timeout=3)
    if code != 200 or not zones:
        return code, None
    ts = [datetime.fromisoformat(z["lastDataAt"].replace("Z", "+00:00")).timestamp()
          for z in zones if z.get("lastDataAt")]
    return code, max(ts) if ts else None


def _advances(samples: list[tuple[float, int, float | None]]) -> list[float]:
    """Các thời điểm (giờ máy) thấy lastDataAt tăng."""
    out, seen = [], None
    for t, _, latest in samples:
        if latest is not None and (seen is None or latest > seen):
            if seen is not None:
                out.append(t)
            seen = latest
    return out


def _wait_steady(env: Env, gap_limit: float, need: float = 20, timeout: int = 180) -> None:
    """Chờ dữ liệu chảy đều (không khoảng trống > gap_limit) liên tục `need` giây."""
    t0 = time.time()
    samples: list[tuple[float, int, float | None]] = []
    while time.time() - t0 < timeout:
        code, latest = _max_last_data(env)
        samples.append((time.time(), code, latest))
        adv = _advances(samples)
        now = time.time()
        if adv and now - adv[-1] < gap_limit:
            recent = [a for a in adv if a >= now - need]
            pts = [now - need] + recent + [now]
            if now - t0 >= need and max(b - a for a, b in zip(pts, pts[1:])) < gap_limit:
                return
        time.sleep(1)
    log("   ! hệ thống chưa ổn định, vẫn tiếp tục")


def _wait_twin_caught_up(env: Env, limit: float = 5.0, timeout: int = 600) -> None:
    """twin-service phải theo kịp dữ liệu (twin_ingest_lag_seconds nhỏ) thì phép đo phục hồi mới đúng."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        lag = env.prom("max(twin_ingest_lag_seconds)")
        if lag is not None and lag < limit:
            return
        log(f"   chờ twin-service theo kịp dữ liệu (độ trễ {lag}s)")
        time.sleep(15)
    log("   ! twin-service vẫn tụt hậu, số liệu S3 có thể không chính xác")


def failover(env: Env, targets: list[str], observe: int = 75, timeout: int = 300) -> None:
    """Xóa pod và ghi chuỗi (thời điểm, mã HTTP, lastDataAt) mỗi giây trong `observe` giây sau khi pod mới Ready.

    Gián đoạn dữ liệu = khoảng không thấy lastDataAt tăng dài hơn ngưỡng (3 chu kỳ tick, tối thiểu 4 s).
    Phục hồi dữ liệu = thời điểm kết thúc khoảng gián đoạn cuối cùng (0 nếu không gián đoạn).
    """
    log("== S3: xóa pod, đo thời gian tự phục hồi")
    gap_limit = max(3 * _tick_seconds(env), 4.0)
    rows: list[dict] = []
    for app in targets:
        _wait_twin_caught_up(env)
        _wait_steady(env, gap_limit)
        old = [p for p in env.pods(app) if env.pod_ready(p)]
        if not old:
            log(f"-- {app}: không có pod Ready, bỏ qua")
            continue
        victim = old[0]["metadata"]["name"]
        victim_uid = old[0]["metadata"]["uid"]  # StatefulSet tạo lại pod cùng tên nên so theo uid
        log(f"-- {app}: xóa {victim}")
        samples: list[tuple[float, int, float | None]] = [(time.time(), *_max_last_data(env))]
        t0 = time.time()
        env.kubectl("delete", "pod", victim, "--wait=false")
        t_ready = None
        while time.time() - t0 < timeout:
            now = time.time()
            if t_ready is None:
                if [p for p in env.pods(app) if p["metadata"]["uid"] != victim_uid and env.pod_ready(p)]:
                    t_ready = now - t0
            samples.append((now, *_max_last_data(env)))
            if t_ready is not None and now - t0 > t_ready + observe:
                break
            time.sleep(1)
        # Khoảng trống dữ liệu: giữa các lần lastDataAt tăng (tính cả mốc xóa và mốc kết thúc)
        pts = [t0] + [a for a in _advances(samples) if a > t0] + [samples[-1][0]]
        gaps = [(a, b) for a, b in zip(pts, pts[1:]) if b - a > gap_limit]
        max_gap = max((b - a for a, b in zip(pts, pts[1:])), default=0.0)
        recovered = (gaps[-1][1] - t0) if gaps else 0.0
        api = [c for _, c, _ in samples[1:]]
        row = {"component": app, "pod_deleted": victim, "pod_ready_s": rnd(t_ready, 1),
               "data_interrupted": "có" if gaps else "không",
               "data_recovered_s": round(recovered, 1), "max_data_gap_s": round(max_gap, 1),
               "twin_api_checks": len(api), "twin_api_failed": sum(1 for c in api if c != 200),
               "twin_api_availability_pct": round(100 * sum(1 for c in api if c == 200) / max(len(api), 1), 1)}
        log(f"   {row}")
        rows.append(row)
        write_csv(env.out_dir / "s3_failover.csv", rows)


# --------------------------------------------------------------------------- S4
def _strategy(env: Env, dep: str) -> dict:
    return env.kjson("get", "deploy", dep)["spec"]["strategy"]


def _set_strategy(env: Env, dep: str, strategy: dict) -> None:
    env.kubectl("patch", f"deploy/{dep}", "--type=merge", "-p",
                json.dumps({"spec": {"strategy": strategy if strategy.get("type") == "RollingUpdate"
                                     else {"type": "Recreate", "rollingUpdate": None}}}))


def rolling_update(env: Env, dep: str = "twin-service", settle: int = 10) -> None:
    log(f"== S4: cập nhật {dep} trong lúc có traffic liên tục")
    orig = _strategy(env, dep)
    rows: list[dict] = []
    timeline: list[dict] = []
    try:
        for name, strat in (("RollingUpdate", {"type": "RollingUpdate",
                                               "rollingUpdate": {"maxSurge": 1, "maxUnavailable": 0}}),
                            ("Recreate", {"type": "Recreate"})):
            log(f"-- chiến lược {name}")
            _set_strategy(env, dep, strat)
            env.rollout_wait(f"deploy/{dep}")
            time.sleep(settle)
            with Hammer(env) as h:
                time.sleep(settle)
                t0 = time.time()
                env.kubectl("rollout", "restart", f"deploy/{dep}")
                env.rollout_wait(f"deploy/{dep}")
                t_roll = time.time() - t0
                time.sleep(settle)
            s = h.samples
            fails = [x for x in s if x[1] != 200]
            downtime = (max(x[0] for x in fails) - min(x[0] for x in fails)) if fails else 0.0
            ok_ms = sorted(x[2] for x in s if x[1] == 200)
            row = {"strategy": name, "deployment": dep, "rollout_s": round(t_roll, 1), "requests": len(s),
                   "failed": len(fails), "success_pct": round(100 * (len(s) - len(fails)) / max(len(s), 1), 2),
                   "downtime_s": round(downtime, 1),
                   "p50_ms": round(ok_ms[len(ok_ms) // 2], 1) if ok_ms else "",
                   "p99_ms": round(ok_ms[int(len(ok_ms) * 0.99) - 1], 1) if ok_ms else ""}
            log(f"   {row}")
            rows.append(row)
            start = s[0][0] if s else t0
            for sec in range(int((s[-1][0] - start) if s else 0) + 1):
                bucket = [x for x in s if int(x[0] - start) == sec]
                timeline.append({"strategy": name, "t_s": sec - int(t0 - start), "requests": len(bucket),
                                 "failed": sum(1 for x in bucket if x[1] != 200)})
        write_csv(env.out_dir / "s4_rolling_update.csv", rows)
        write_csv(env.out_dir / "s4_timeline.csv", timeline)
    finally:
        log("   khôi phục chiến lược gốc")
        _set_strategy(env, dep, orig)
        env.rollout_wait(f"deploy/{dep}")
