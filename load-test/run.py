#!/usr/bin/env python3
"""Chạy các kịch bản thực nghiệm trên cluster Kubernetes của dự án và sinh báo cáo.

Ví dụ (từ gốc repo, Git Bash hoặc Linux):
  python load-test/run.py --context k3d-farm --twin-url http://127.0.0.1:8088 all
  python load-test/run.py --context k3d-farm --twin-url http://127.0.0.1:8088 s3
  python load-test/run.py --context farm-cloud --twin-url https://20.194.24.143.sslip.io --yes all
  python load-test/run.py --context farm-aks --twin-url https://<ip>.sslip.io --yes s6   # rồi s5
  python load-test/run.py report load-test/results/<thư-mục>

Xem load-test/README.md để biết mỗi kịch bản chứng minh điều gì.
"""
from __future__ import annotations

import argparse
import json
import platform
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
# Console Windows mặc định cp1252: in tiếng Việt sẽ lỗi UnicodeEncodeError
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

import report  # noqa: E402
import cluster_scenarios  # noqa: E402
import scenarios  # noqa: E402
from common import Env, log, require_safe_context  # noqa: E402

HERE = Path(__file__).resolve().parent


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--context", help="kubectl context (mặc định: context hiện tại)")
    ap.add_argument("--namespace", default="farm")
    ap.add_argument("--twin-url", default="http://127.0.0.1:8080",
                    help="URL Ingress tới twin-service. k3d: http://127.0.0.1:<cổng HTTP của k3d>")
    ap.add_argument("--twin-host", default=None,
                    help="Header Host khi --twin-url là IP (mặc định twin.localhost nếu URL là 127.0.0.1)")
    ap.add_argument("--out", help="Thư mục kết quả (mặc định load-test/results/<context>-<thời gian>)")
    ap.add_argument("--yes", action="store_true", help="Cho phép chạy trên cluster không phải k3d")
    # S1
    ap.add_argument("--steps", default="0,25,100,250", help="S1: số cảm biến ảo mỗi zone ở từng bậc")
    ap.add_argument("--warmup", type=int, default=45, help="S1: giây chờ ổn định sau khi đổi tải")
    ap.add_argument("--window", type=int, default=90, help="S1: giây đo ở mỗi bậc")
    # S2
    ap.add_argument("--hpa-virtual", type=int, default=250, help="S2: cảm biến ảo mỗi zone (tải cao)")
    ap.add_argument("--hpa-duration", type=int, default=300, help="S2: giây cho mỗi pha")
    ap.add_argument("--hpa-cpu-limit", default="400m",
                    help="S2: CPU limit tạm cho processor ('' = giữ nguyên)")
    # S3
    ap.add_argument("--targets", default="processor,twin-service,controller,simulator,mosquitto,kafka",
                    help="S3: thành phần sẽ bị xóa pod, theo thứ tự")
    # S5, S6: cluster nhiều node (AKS). Không nằm trong 'all'
    ap.add_argument("--ca-rate", type=int, default=2000, help="S5: tải msg/s (tự quy ra cảm biến ảo theo tick)")
    ap.add_argument("--ca-cpu", default="600m", help="S5: request = limit CPU tạm của processor (pod cỡ lớn)")
    ap.add_argument("--ca-load", type=int, default=900, help="S5: giây giữ tải cao")
    ap.add_argument("--ca-scaledown-timeout", type=int, default=1500, help="S5: giây tối đa chờ bớt node")
    ap.add_argument("--s6-modes", default="drain,stop", help="S6: drain (bảo trì), stop (VM tắt đột ngột)")
    ap.add_argument("--s6-node", default=None, help="S6: node bị đưa ra (mặc định node chạy kafka-0)")
    ap.add_argument("--s6-timeout", type=int, default=1500, help="S6: giây tối đa chờ phục hồi mỗi mode")
    ap.add_argument("--s6-oos-after", type=int, default=120,
                    help="S6 stop: giây sau khi node NotReady thì taint out-of-service (-1 = không, chờ node sống lại)")
    ap.add_argument("scenario", choices=["all", "s1", "s2", "s3", "s4", "s5", "s6", "report"])
    ap.add_argument("result_dir", nargs="?", help="Chỉ dùng với 'report'")
    a = ap.parse_args()

    if a.scenario == "report":
        if not a.result_dir:
            sys.exit("Dùng: run.py report <thư mục kết quả>")
        report.build(Path(a.result_dir))
        return

    ctx = a.context or subprocess.run(["kubectl", "config", "current-context"],
                                      capture_output=True, text=True, check=True).stdout.strip()
    host = a.twin_host if a.twin_host is not None else (
        "twin.localhost" if "127.0.0.1" in a.twin_url or "localhost" in a.twin_url else None)
    out = Path(a.out) if a.out else HERE / "results" / f"{ctx}-{time.strftime('%Y%m%d-%H%M')}"
    out.mkdir(parents=True, exist_ok=True)
    env = Env(context=ctx, namespace=a.namespace, twin_url=a.twin_url, twin_host=host, out_dir=out)
    require_safe_context(env, a.yes)

    code, _, _ = env.twin_get("/healthz")
    if code != 200:
        sys.exit(f"Không gọi được twin qua {a.twin_url} (Host: {host}) -> {code}. Kiểm tra --twin-url.")
    nodes = env.kjson("get", "nodes", ns=False)["items"]
    meta_path = out / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    meta.update({
        "context": ctx, "twin_url": a.twin_url, "started": meta.get("started", time.strftime("%Y-%m-%d %H:%M:%S")),
        "client": platform.platform(),
        "nodes": [{"name": n["metadata"]["name"], "cpu": n["status"]["capacity"]["cpu"],
                   "memory": n["status"]["capacity"]["memory"]} for n in nodes],
        "tick_interval_s": scenarios._tick_seconds(env),
        "args": {**meta.get("args", {}), **{k: v for k, v in vars(a).items() if k not in ("scenario", "result_dir")}},
    })
    log(f"Context {ctx}, {len(nodes)} node, kết quả -> {out}")

    # S3, S4 chạy trước: S1/S2 bơm tải lớn, twin-service (1 replica) cần nhiều phút để tiêu hóa hết,
    # đo tự phục hồi trong lúc đó sẽ sai (xem README, mục "Giới hạn").
    run = {a.scenario} if a.scenario != "all" else {"s1", "s2", "s3", "s4"}
    with env.prometheus():
        if "s3" in run:
            scenarios.failover(env, a.targets.split(","))
        if "s4" in run:
            scenarios.rolling_update(env)
        if "s1" in run:
            scenarios.step_load(env, [int(x) for x in a.steps.split(",")], a.warmup, a.window)
        if "s2" in run:
            scenarios.hpa(env, a.hpa_virtual, a.hpa_duration, a.hpa_cpu_limit or None)
        if "s6" in run:
            for mode in [m.strip() for m in a.s6_modes.split(",") if m.strip()]:
                cluster_scenarios.node_failure(env, mode, a.s6_node, a.s6_timeout, a.s6_oos_after)
        if "s5" in run:
            cluster_scenarios.cluster_autoscale(env, a.ca_rate, a.ca_cpu, a.ca_load, a.ca_scaledown_timeout)
    meta["finished"] = time.strftime("%Y-%m-%d %H:%M:%S")
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    report.build(out)


if __name__ == "__main__":
    main()
