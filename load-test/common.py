"""Tiện ích dùng chung cho các kịch bản thực nghiệm (chỉ thư viện chuẩn Python 3.9+).

- kubectl: gọi qua subprocess, luôn kèm --context để không chạy nhầm cluster.
- Prometheus: tự port-forward svc/kube-prometheus-stack-prometheus về máy.
- HTTP: gọi API qua Ingress (cùng đường đi với người dùng thật).
"""
from __future__ import annotations

import csv
import json
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator


def _ssl_context() -> ssl.SSLContext:
    """CA của certifi nếu có: kho CA của Python trên Windows có thể thiếu gốc mới của Let's Encrypt (ISRG Root YR)."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


SSL_CTX = _ssl_context()


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


@dataclass
class Env:
    """Cấu hình một lần chạy: cluster nào, namespace nào, gọi twin qua URL nào."""

    context: str
    namespace: str = "farm"
    monitoring_ns: str = "monitoring"
    twin_url: str = "http://127.0.0.1:8080"
    twin_host: str | None = "twin.localhost"  # header Host cho Ingress local; None khi URL đã là tên miền thật
    out_dir: Path = field(default_factory=lambda: Path("."))
    prom_url: str = ""

    # ---------- kubectl ----------
    def kubectl(self, *args: str, ns: bool = True, check: bool = True, timeout: int = 120) -> str:
        cmd = ["kubectl", "--context", self.context]
        if ns:
            cmd += ["-n", self.namespace]
        cmd += list(args)
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        if check and r.returncode != 0:
            raise RuntimeError(f"{' '.join(cmd)}\n{r.stderr.strip()}")
        return r.stdout

    def kjson(self, *args: str, ns: bool = True) -> Any:
        return json.loads(self.kubectl(*args, "-o", "json", ns=ns))

    def pods(self, app: str) -> list[dict]:
        return self.kjson("get", "pods", "-l", f"app.kubernetes.io/name={app}")["items"]

    @staticmethod
    def pod_ready(p: dict) -> bool:
        if p["metadata"].get("deletionTimestamp"):
            return False
        return any(c["type"] == "Ready" and c["status"] == "True" for c in p.get("status", {}).get("conditions", []))

    def rollout_wait(self, kind_name: str, timeout: int = 300) -> None:
        self.kubectl("rollout", "status", kind_name, f"--timeout={timeout}s", timeout=timeout + 30)

    # ---------- Prometheus ----------
    def prom(self, query: str, at: float | None = None) -> float | None:
        """Giá trị đầu tiên của một truy vấn instant (None nếu rỗng/NaN)."""
        params = {"query": query}
        if at is not None:
            params["time"] = f"{at:.3f}"
        url = f"{self.prom_url}/api/v1/query?{urllib.parse.urlencode(params)}"
        try:
            with urllib.request.urlopen(url, timeout=15) as r:
                data = json.load(r)["data"]["result"]
        except Exception as e:  # Prometheus tạm lỗi: không làm hỏng cả thí nghiệm
            log(f"  ! Prometheus lỗi: {e}")
            # Pod Prometheus chuyển node (S6) làm port-forward chết: mở lại cho lần gọi sau
            if self._pf is not None and self._pf.poll() is not None:
                self._start_pf()
            return None
        if not data:
            return None
        v = float(data[0]["value"][1])
        return None if v != v else v  # NaN

    _pf: subprocess.Popen | None = None

    def _start_pf(self) -> None:
        port = free_port()
        cmd = ["kubectl", "--context", self.context, "-n", self.monitoring_ns, "port-forward",
               "svc/kube-prometheus-stack-prometheus", f"{port}:9090"]
        self._pf = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.prom_url = f"http://127.0.0.1:{port}"
        for _ in range(40):
            try:
                with urllib.request.urlopen(f"{self.prom_url}/-/ready", timeout=2):
                    log(f"Prometheus: {self.prom_url}")
                    return
            except Exception:
                time.sleep(0.5)
        log("  ! chưa port-forward được Prometheus")

    @contextmanager
    def prometheus(self) -> Iterator[None]:
        self._start_pf()
        if self._pf is not None and self._pf.poll() is not None:
            raise RuntimeError("Không port-forward được Prometheus (đã cài kube-prometheus-stack chưa?)")
        try:
            yield
        finally:
            if self._pf is not None:
                self._pf.terminate()

    # ---------- HTTP qua Ingress ----------
    def twin_get(self, path: str, timeout: float = 5.0) -> tuple[int, Any, float]:
        """(mã HTTP, JSON hoặc None, độ trễ ms). Mã 0 = lỗi kết nối/timeout."""
        req = urllib.request.Request(self.twin_url.rstrip("/") + path)
        if self.twin_host:
            req.add_header("Host", self.twin_host)
        t = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
                body = r.read()
                code = r.status
        except urllib.error.HTTPError as e:
            return e.code, None, (time.perf_counter() - t) * 1000
        except Exception:
            return 0, None, (time.perf_counter() - t) * 1000
        ms = (time.perf_counter() - t) * 1000
        try:
            return code, json.loads(body), ms
        except ValueError:
            return code, None, ms


# ---------- Truy vấn PromQL dùng chung ----------
def q_ingest_rate(w: str) -> str:
    return f"sum(rate(processor_mqtt_messages_received_total[{w}]))"


def q_db_rate(w: str) -> str:
    return f"sum(rate(processor_db_rows_inserted_total[{w}]))"


def q_latency(quantile: float, w: str) -> str:
    return (f"histogram_quantile({quantile}, sum(rate("
            f"processor_pipeline_end_to_end_latency_seconds_bucket[{w}])) by (le))")


def q_cpu(ns: str, app: str, w: str) -> str:
    return (f'sum(rate(container_cpu_usage_seconds_total{{namespace="{ns}",'
            f'pod=~"{app}-.*",container="{app}"}}[{w}]))')


def q_mem(ns: str, app: str) -> str:
    return f'sum(container_memory_working_set_bytes{{namespace="{ns}",pod=~"{app}-.*",container="{app}"}})'


# ---------- Khác ----------
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        return
    keys: list[str] = []
    for r in rows:
        for k in r:
            if k not in keys:
                keys.append(k)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(rows)
    log(f"  -> {path}")


def read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def rnd(v: float | None, n: int = 2) -> float | str:
    return "" if v is None else round(v, n)


class Hammer:
    """Gửi request liên tục tới twin qua Ingress ở nhiều luồng, ghi lại từng kết quả."""

    def __init__(self, env: Env, path: str = "/zones", workers: int = 4, interval: float = 0.05):
        self.env, self.path, self.workers, self.interval = env, path, workers, interval
        self.samples: list[tuple[float, int, float]] = []  # (t, code, ms)
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._threads: list[threading.Thread] = []

    def _run(self) -> None:
        while not self._stop.is_set():
            code, _, ms = self.env.twin_get(self.path, timeout=3)
            with self._lock:
                self.samples.append((time.time(), code, ms))
            time.sleep(self.interval)

    def __enter__(self) -> "Hammer":
        for _ in range(self.workers):
            t = threading.Thread(target=self._run, daemon=True)
            t.start()
            self._threads.append(t)
        return self

    def __exit__(self, *exc: object) -> None:
        self._stop.set()
        for t in self._threads:
            t.join(timeout=5)


def require_safe_context(env: Env, yes: bool) -> None:
    if not env.context.startswith("k3d-") and not yes:
        sys.exit(f"Context '{env.context}' không phải k3d. Các kịch bản sẽ xóa pod, đổi tải, restart service.\n"
                 f"Chạy trên cluster này thật sự? Thêm --yes (tránh giờ demo).")
