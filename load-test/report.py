"""Sinh REPORT.md (bảng + biểu đồ Mermaid xychart) từ CSV của một lần chạy.

Biểu đồ Mermaid hiển thị trực tiếp trên GitHub và VS Code (Markdown Preview Mermaid), không cần thư viện vẽ.
Mermaid xychart chưa có chú thích (legend) nên thứ tự đường được ghi ngay dưới mỗi biểu đồ.
"""
from __future__ import annotations

import json
from pathlib import Path

from common import log, read_csv


def _f(v: str | None) -> float | None:
    try:
        return float(v) if v not in (None, "") else None
    except ValueError:
        return None


def _num(v: float | None, nd: int = 2) -> str:
    return "—" if v is None else f"{v:.{nd}f}".rstrip("0").rstrip(".") if nd else f"{v:.0f}"


def _lat(v: float | None) -> str:
    """Histogram độ trễ có bucket lớn nhất 10 s: giá trị 10 nghĩa là >= 10 s."""
    return "≥ 10" if v is not None and v >= 9.99 else _num(v, 3)


def _chart(title: str, xs: list[str], series: list[tuple[str, str, list[float | None]]], y_label: str) -> str:
    """series: (kiểu 'line'|'bar', tên, giá trị)."""
    vals = [v for _, _, s in series for v in s if v is not None]
    top = max(vals) * 1.15 if vals else 1
    lines = ["```mermaid", "xychart-beta", f'  title "{title}"',
             "  x-axis [" + ", ".join(f'"{x}"' for x in xs) + "]",
             f'  y-axis "{y_label}" 0 --> {top:.3g}']
    for kind, _, s in series:
        lines.append(f"  {kind} [" + ", ".join("0" if v is None else f"{v:.4g}" for v in s) + "]")
    lines.append("```")
    legend = " · ".join(f"{'đường' if k == 'line' else 'cột'} {i + 1}: {n}" for i, (k, n, _) in enumerate(series))
    return "\n".join(lines) + f"\n\n*{legend}*\n"


def _table(rows: list[dict], cols: list[tuple[str, str]]) -> str:
    out = ["| " + " | ".join(h for _, h in cols) + " |", "|" + "---|" * len(cols)]
    for r in rows:
        out.append("| " + " | ".join(str(r.get(k, "")) if r.get(k, "") != "" else "—" for k, _ in cols) + " |")
    return "\n".join(out) + "\n"


def _s1(d: Path) -> str:
    rows = read_csv(d / "s1_step_load.csv")
    if not rows:
        return ""
    xs = [r["sensors"] for r in rows]
    exp = [_f(r.get("expected_msg_s")) for r in rows]
    db = [_f(r.get("db_rows_s")) for r in rows]
    p95 = [_f(r.get("lat_p95_s")) for r in rows]
    cpu = [_f(r.get("processor_cpu_cores")) for r in rows]
    keep = [i for i, (e, x) in enumerate(zip(exp, db)) if e and x is not None and x >= 0.95 * e]
    cap = rows[keep[-1]] if keep else None
    s = ["## S1. Tăng tải theo bậc (1 pod processor)\n",
         "Simulator sinh thêm cảm biến ảo ở mỗi bậc. Processor giữ **cố định 1 pod** để đo năng lực của một pod.\n",
         _table(rows, [("sensors", "Cảm biến"), ("expected_msg_s", "Kỳ vọng msg/s"), ("ingest_msg_s", "Nhận msg/s"),
                       ("db_rows_s", "Ghi DB dòng/s"), ("lat_p50_s", "p50 (s)"), ("lat_p95_s", "p95 (s)"),
                       ("lat_p99_s", "p99 (s)"), ("processor_cpu_cores", "CPU processor (core)"),
                       ("processor_mem_mib", "RAM processor (MiB)"), ("twin_lag_s", "Độ trễ twin (s)")]),
         _chart("Throughput theo số cảm biến", xs,
                [("bar", "kỳ vọng msg/s", exp), ("line", "ghi DB dòng/s", db)], "msg/s"),
         _chart("Độ trễ p95 end-to-end (cảm biến → DB)", xs, [("line", "p95 (s)", p95)], "giây"),
         _chart("CPU của 1 pod processor", xs, [("line", "CPU (core)", cpu)], "core")]
    if cap:
        s.append(f"**Nhận xét tự động:** một pod processor theo kịp tải tới **{cap['sensors']} cảm biến "
                 f"(~{cap['db_rows_s']} dòng/s)** với p95 = {cap['lat_p95_s']} s, CPU {cap['processor_cpu_cores']} core. "
                 "Độ trễ nền khoảng 1 s chủ yếu do processor gom lô ghi DB mỗi `PROCESSOR_FLUSH_INTERVAL_MS` = 1000 ms.\n")
    return "\n".join(s)


def _s2(d: Path) -> str:
    rows = read_csv(d / "s2_hpa.csv")
    if not rows:
        return ""
    s = ["## S2. Autoscaling: HPA tắt và HPA bật ở cùng mức tải\n",
         "Pha 1 giới hạn HPA ở tối đa 1 pod (tương đương không có autoscaling). Pha 2 cho phép tối đa 4 pod "
         "(bằng số partition Kafka). Ngưỡng CPU 70% của request.\n"]
    summary = []
    for ph, name in (("hpa_off", "HPA tắt (1 pod)"), ("hpa_on", "HPA bật (tối đa 4 pod)")):
        pr = [r for r in rows if r["phase"] == ph]
        if not pr:
            continue
        xs = [r["t_s"] for r in pr]
        s.append(f"### {name}\n")
        s.append(_chart(f"{name}: số pod và độ trễ p95", xs,
                        [("bar", "số pod Ready", [_f(r.get("replicas_ready")) for r in pr]),
                         ("line", "p95 (s)", [_f(r.get("lat_p95_s")) for r in pr])], "pod / giây"))
        s.append(_chart(f"{name}: tốc độ nhận và ghi", xs,
                        [("line", "nhận msg/s", [_f(r.get("ingest_msg_s")) for r in pr]),
                         ("line", "ghi DB dòng/s", [_f(r.get("db_rows_s")) for r in pr])], "msg/s"))
        tail = pr[len(pr) // 2:]  # nửa sau: đã qua giai đoạn khởi động/scale
        avg = lambda k: (lambda v: sum(v) / len(v) if v else None)([x for x in (_f(r[k]) for r in tail) if x is not None])
        summary.append({"phase": name, "pods_max": max(int(_f(r.get("replicas_ready")) or 0) for r in pr),
                        "p95": _lat(avg("lat_p95_s")), "p99": _lat(avg("lat_p99_s")),
                        "db": _num(avg("db_rows_s"), 1), "exp": pr[0]["expected_msg_s"],
                        "cpu": _num(avg("processor_cpu_cores"), 3),
                        "twin": pr[-1].get("twin_lag_s") or "—"})
    s.append("### So sánh (trung bình nửa sau mỗi pha)\n")
    s.append("Histogram độ trễ có bucket lớn nhất 10 s, nên \"≥ 10\" nghĩa là hàng đợi tồn đọng ngày càng dài.\n")
    s.append(_table(summary, [("phase", "Pha"), ("pods_max", "Pod tối đa"), ("exp", "Kỳ vọng msg/s"),
                              ("db", "Ghi DB dòng/s"), ("p95", "p95 (s)"), ("p99", "p99 (s)"),
                              ("cpu", "CPU tổng (core)"), ("twin", "Độ trễ twin cuối pha (s)")]))
    return "\n".join(s)


def _s3(d: Path) -> str:
    rows = read_csv(d / "s3_failover.csv")
    if not rows:
        return ""
    return "\n".join([
        "## S3. Tự phục hồi khi pod bị xóa\n",
        "Mỗi thành phần bị `kubectl delete pod` trong lúc hệ thống đang chạy. Không ai can thiệp thủ công: "
        "Deployment/StatefulSet tự tạo pod mới, probe quyết định khi nào pod nhận traffic.\n",
        "- **Pod Ready**: từ lúc xóa tới khi pod thay thế qua readiness probe.\n"
        "- **Dữ liệu gián đoạn**: có khoảng nào twin không nhận số đo mới lâu hơn 3 chu kỳ tick "
        "(đọc `lastDataAt` qua `GET /zones` mỗi giây).\n"
        "- **Dữ liệu phục hồi sau**: từ lúc xóa tới khi kết thúc khoảng gián đoạn cuối cùng (0 = không gián đoạn).\n"
        "- **Khoảng trống dài nhất**: thời gian dài nhất `lastDataAt` không tăng. Bình thường ≈ chu kỳ tick.\n"
        "- **API twin khả dụng**: tỉ lệ `GET /zones` qua Ingress thành công, quan sát tới 75 s sau khi pod mới Ready.\n",
        _table(rows, [("component", "Thành phần"), ("pod_ready_s", "Pod Ready (s)"),
                      ("data_interrupted", "Dữ liệu gián đoạn"), ("data_recovered_s", "Dữ liệu phục hồi sau (s)"),
                      ("max_data_gap_s", "Khoảng trống dài nhất (s)"),
                      ("twin_api_availability_pct", "API twin khả dụng (%)")]),
        _chart("Thời gian phục hồi", [r["component"] for r in rows],
               [("bar", "pod Ready (s)", [_f(r.get("pod_ready_s")) for r in rows]),
                ("line", "dữ liệu phục hồi sau (s)", [_f(r.get("data_recovered_s")) for r in rows])], "giây"),
    ])


def _s4(d: Path) -> str:
    rows = read_csv(d / "s4_rolling_update.csv")
    if not rows:
        return ""
    tl = read_csv(d / "s4_timeline.csv")
    s = ["## S4. Cập nhật phiên bản khi đang có traffic\n",
         "4 luồng gọi `GET /zones` của twin-service qua Ingress liên tục, trong lúc `kubectl rollout restart` "
         "(giống deploy image mới). So sánh chiến lược **RollingUpdate** (maxSurge 1, maxUnavailable 0: pod mới "
         "Ready rồi mới tắt pod cũ) với **Recreate** (tắt pod cũ trước).\n",
         _table(rows, [("strategy", "Chiến lược"), ("rollout_s", "Thời gian rollout (s)"), ("requests", "Request"),
                       ("failed", "Lỗi"), ("success_pct", "Thành công (%)"), ("downtime_s", "Gián đoạn (s)"),
                       ("p50_ms", "p50 (ms)"), ("p99_ms", "p99 (ms)")])]
    for st in ("RollingUpdate", "Recreate"):
        pts = [r for r in tl if r["strategy"] == st]
        if pts:
            s.append(_chart(f"{st}: request lỗi mỗi giây (0 = lúc bắt đầu rollout)", [r["t_s"] for r in pts],
                            [("bar", "request/giây", [_f(r.get("requests")) for r in pts]),
                             ("line", "lỗi/giây", [_f(r.get("failed")) for r in pts])], "request"))
    return "\n".join(s)


def build(d: Path) -> Path:
    meta = json.loads((d / "meta.json").read_text(encoding="utf-8")) if (d / "meta.json").exists() else {}
    nodes = meta.get("nodes", [])
    head = [f"# Kết quả thực nghiệm: {meta.get('context', d.name)}\n",
            "| Mục | Giá trị |", "|---|---|",
            f"| Cluster (context) | `{meta.get('context', '?')}` |",
            f"| Node | {len(nodes)}: " + ", ".join(f"{n['name']} ({n['cpu']} CPU)" for n in nodes) + " |",
            f"| Chu kỳ simulator | {meta.get('tick_interval_s', '?')} s |",
            f"| Thời gian | {meta.get('started', '?')} → {meta.get('finished', '?')} |",
            f"| Máy chạy script | {meta.get('client', '?')} |", "",
            "Sinh bởi `load-test/run.py`. Ý nghĩa từng kịch bản: [load-test/README.md](../../README.md).\n"]
    parts = [p for p in (_s1(d), _s2(d), _s3(d), _s4(d)) if p]
    out = d / "REPORT.md"
    out.write_text("\n".join(head) + "\n" + "\n\n".join(parts), encoding="utf-8")
    log(f"Báo cáo: {out}")
    return out
