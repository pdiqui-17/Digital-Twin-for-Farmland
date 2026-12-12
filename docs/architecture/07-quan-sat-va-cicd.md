# 7. Quan sát (observability) và CI/CD

## 7.1. Ba nguồn tín hiệu

| Tín hiệu | Ở đâu | Dùng để |
|---|---|---|
| **Metrics** | `/metrics` mỗi service → Prometheus (giữ 7 ngày) → Grafana | Throughput, độ trễ, lỗi, tài nguyên, autoscaling |
| **Log** | stdout dạng JSON (`createLogger` của shared) → `kubectl logs` | Gỡ lỗi từng sự kiện |
| **Trạng thái nghiệp vụ** | Console, bảng `alerts`, `commands`, `twin_state`, Telegram | Người vận hành theo dõi ruộng |

`ServiceMonitor` của chart `farm-twin` chọn các Service có label `farm-twin/metrics: "true"`, nên Prometheus tự thu
`/metrics` của mọi service mới mà không phải sửa cấu hình Prometheus. Console (nginx) không có label này.

## 7.2. Metrics chính

| Service | Metric | Ý nghĩa |
|---|---|---|
| simulator | `simulator_telemetry_published_total` | Số bản tin đã gửi |
| | `simulator_zone_soil_moisture_percent` | Độ ẩm thật của mô hình (ground truth) |
| processor | `processor_mqtt_messages_received_total` | Throughput đầu vào |
| | `processor_db_rows_inserted_total` | Throughput ghi DB |
| | `processor_pipeline_end_to_end_latency_seconds` | **Độ trễ end-to-end** từ cảm biến tới DB (histogram) |
| | `processor_invalid_messages_total{reason}` | Bản tin bị loại |
| | `processor_cleaned_messages_total{quality}` | Phân bố chất lượng dữ liệu |
| twin-service | `twin_readings_applied_total`, `twin_readings_dropped_total{reason}` | Số đo được/không được dùng |
| | `twin_ingest_lag_seconds` | Độ trễ tới twin |
| | `twin_zone_status{zone,status}` | Trạng thái từng khu |
| controller | `controller_commands_total{action}` | Số lệnh van |
| | `controller_alerts_total{rule,state}` | Cảnh báo mở/đóng |
| | `controller_predictions_total{result}` | Dự đoán thành công / chưa hiệu chỉnh / lỗi |
| analytics | `analytics_requests_total{endpoint,status}` | Số request |
| Kubernetes | `container_cpu_usage_seconds_total`, `kube_deployment_status_replicas`... | Tài nguyên, số pod (kube-state-metrics, cAdvisor) |

Ví dụ truy vấn dùng trong thực nghiệm:

```promql
sum(rate(processor_db_rows_inserted_total[1m]))                       # dòng/giây ghi DB
histogram_quantile(0.95, sum(rate(processor_pipeline_end_to_end_latency_seconds_bucket[1m])) by (le))  # p95
sum(rate(container_cpu_usage_seconds_total{namespace="farm",container="processor"}[1m]))              # CPU
```

**Grafana:** dashboard nạp tự động từ ConfigMap có label `grafana_dashboard=1`, datasource TimescaleDB đọc trực tiếp số đo.
Trên cloud mở tại `https://grafana.<ip>.sslip.io` (đăng nhập `admin`).

Console cũng có trang **Dữ liệu & hệ thống**: health từng service, chất lượng và độ trễ dữ liệu (`/stats/data`).

## 7.3. CI/CD

```mermaid
flowchart LR
    PR[Pull request] --> T[test<br/>npm ci, typecheck, test]
    PR --> L[helm-lint<br/>farm-infra, farm-twin × local/cloud]
    M[Merge vào main] --> T2[test] & L2[helm-lint]
    T2 --> IMG
    L2 --> IMG[images: build song song 7 image<br/>push ghcr.io/.../dtf-*:SHA và :latest]
    IMG -. bấm tay .-> D[Deploy workflow<br/>deploy.sh cloud SHA]
    D --> VM[(k3s trên VM)]
```

**CI** (`.github/workflows/ci.yml`):

- **PR**: chỉ kiểm tra (test của mọi workspace, typecheck, `helm lint` cho ba bộ values local, cloud, aks). Không build image.
- **Push vào main**: kiểm tra, rồi build 7 image (simulator, processor, twin-service, controller, analytics, console,
  db-migrate) bằng matrix chạy song song, có cache. Tag = **SHA commit** và `latest`.

**CD** (`.github/workflows/deploy.yml`):

- Chạy tay (`workflow_dispatch`) để không tự ghi đè hệ thống đang demo. Input `target` = `cloud` (VM k3s) hoặc `aks`, `tag` = SHA cần deploy.
- `concurrency: deploy-<target>`: không cho hai lần deploy chồng nhau lên cùng cluster.
- Kubeconfig và `.env` lấy từ GitHub Environment cùng tên với target (`cloud`, `aks`), bị xóa cuối job.
- Chạy đúng `deploy.sh <target> <sha>`, giống hệt khi chạy từ máy.

**Vì sao deploy theo SHA:** node chỉ pull image khi tag mới. Dùng `latest` thì node có sẵn bản `latest` cũ và sẽ không
kéo bản mới (`imagePullPolicy: IfNotPresent`). SHA cũng cho biết chính xác phiên bản nào đang chạy và cho phép quay lại.

**Quay lại phiên bản trước:** `helm -n farm rollback farm-twin [revision]`, hoặc chạy Deploy với SHA cũ (lưu ý chart vẫn
lấy từ commit hiện tại).

## 7.4. Môi trường phát triển

| Cách | Khi nào |
|---|---|
| `npm run infra:up` + `npm run dev:<service>` | Sửa code một service, chạy nhanh không cần K8s |
| `npm run dev -w @digital-twin/console` | Sửa giao diện; Vite proxy `/api/*` tới Ingress k3d |
| k3d + `deploy.sh local` | Thử như thật: Helm, Ingress, probe, TLS, HPA, thực nghiệm S1–S4 |
| AKS + `deploy.sh aks` | Nhiều node: Cluster Autoscaler, chuyển node, thực nghiệm S5–S6. `az aks stop` khi không dùng |
