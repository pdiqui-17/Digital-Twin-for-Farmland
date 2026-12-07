# 5. Hạ tầng Kubernetes

## 5.1. Hai môi trường, một bộ cấu hình

| | Local | Cloud |
|---|---|---|
| Cluster | k3d (k3s chạy trong Docker): 1 server + 2 agent | k3s trên 1 VM Azure (`farm-vm`), 4 vCPU / 8 GB khuyến nghị |
| Tạo cluster | `deploy/scripts/k3d-up.sh` | Cài k3s bằng script chính thức, `--tls-san <ip>` |
| Image | Build tại máy, `k3d image import` (`build-images.sh --k3d farm`) | CI push lên GHCR `ghcr.io/pdiqui-17/dtf-*:<sha>` |
| Values | `values-local.yaml` | `values-cloud.yaml` |
| Ingress | `*.localhost` qua HTTP, cổng do k3d map (8080 hoặc 8088) | `*.20.194.24.143.sslip.io` qua HTTPS (Let's Encrypt) |
| Tốc độ mô phỏng | Tick 1 s (300×) | Tick 5 s (60×) |
| HPA processor | Tắt | Bật (1–4 pod) |

Cả hai dùng **cùng Helm chart và cùng script** `deploy/scripts/deploy.sh local|cloud [sha]`, chỉ khác file values.
Điều này đảm bảo thứ chạy trên máy cũng là thứ chạy trên cloud.

## 5.2. Bố cục cluster

```mermaid
flowchart TB
    Internet((Internet)) -->|80/443| TR
    subgraph ks["kube-system"]
        TR[Traefik<br/>Ingress controller]
        MS[metrics-server]
        LP[local-path<br/>provisioner]
    end
    subgraph cm["cert-manager"]
        CMG[cert-manager]
    end
    subgraph mon["monitoring"]
        PR[Prometheus]
        GR[Grafana]
        KSM[kube-state-metrics<br/>node-exporter]
    end
    subgraph farm["farm"]
        direction TB
        subgraph app["Deployment (chart farm-twin)"]
            SIM[simulator]
            PROC[processor<br/>HPA 1–4]
            TWIN[twin-service]
            CTRL[controller]
            AN[analytics<br/>+ PVC]
            CON[console]
        end
        subgraph infra["StatefulSet + PVC (chart farm-infra)"]
            DB[(timescaledb 5Gi)]
            K[(kafka 5Gi)]
            MQ[(mosquitto)]
            S3[(minio 5Gi)]
        end
        JOB[Job db-migrate<br/>Helm hook]
    end
    TR --> CON
    TR --> TWIN
    TR --> GR
    PR -. scrape /metrics .-> app
    CMG -. cấp chứng chỉ .-> TR
    CMG -. CA nội bộ .-> MQ
```

| Namespace | Thành phần | Cài bởi |
|---|---|---|
| `farm` | 6 service, 4 hạ tầng, Job migrate | Helm `farm-infra`, `farm-twin` |
| `monitoring` | Prometheus, Grafana, kube-state-metrics, node-exporter | Helm `kube-prometheus-stack` |
| `cert-manager` | cert-manager | Helm `jetstack/cert-manager` (deploy.sh tự cài nếu chưa có) |
| `kube-system` | Traefik, CoreDNS, metrics-server, local-path | Có sẵn trong k3s |

## 5.3. Hai Helm chart

**`farm-infra`**: hạ tầng có trạng thái, đều là **StatefulSet + PersistentVolumeClaim**:

| Thành phần | Image | Lưu trữ | Ghi chú |
|---|---|---|---|
| timescaledb | `timescale/timescaledb:2.17.2-pg16` | 5 Gi | |
| kafka | `apache/kafka:3.8.1` (KRaft) | 5 Gi | Service thường + headless; heap 384 MB |
| mosquitto | `eclipse-mosquitto:2.0.20` | 256 Mi | Cấu hình, mật khẩu, ACL, chứng chỉ TLS mount từ ConfigMap/Secret |
| minio | tương thích S3 | 5 Gi | |

StatefulSet cho mỗi pod một tên cố định (`kafka-0`) và gắn đúng ổ đĩa của nó khi được tạo lại, nên dữ liệu không mất khi
pod bị xóa hay node khởi động lại.

**`farm-twin`**: các service ứng dụng, sinh từ **một danh sách** `services:` trong `values.yaml`. Mỗi mục tạo ra
Deployment + Service (+ HPA nếu bật). Thêm một service mới chỉ cần thêm một mục.

| Service | Replica | Chiến lược cập nhật | Lý do |
|---|---|---|---|
| simulator | 1 | Recreate | Giữ trạng thái vật lý trong bộ nhớ; 2 bản cùng lúc sẽ gửi số đo trùng |
| processor | 1–4 (HPA trên cloud) | RollingUpdate | Không trạng thái; scale theo partition Kafka |
| twin-service | 1 | RollingUpdate | SSE chỉ đẩy cập nhật mà chính pod đó nhận, nên chưa scale ngang |
| controller | 1 | Recreate | Hai controller cùng chạy sẽ gửi lệnh van trùng |
| analytics | 1 | Recreate | PVC `ReadWriteOnce` chứa file mô hình |
| console | 1 | RollingUpdate | nginx tĩnh, `static: true` (không nhận ConfigMap/Secret, không có `/metrics`) |

Ngoài ra chart có: ConfigMap `farm-twin-config` (biến chung), Job `db-migrate` (Helm hook `pre-install,pre-upgrade`:
chạy migration trước khi các service khởi động), Ingress, ServiceMonitor.

## 5.4. Cấu hình và bí mật

- **ConfigMap** `farm-twin-config`: địa chỉ hạ tầng (`timescaledb`, `kafka:9092`, `mqtts://mosquitto:8883`), tốc độ mô phỏng,
  URL nội bộ (`TWIN_URL`, `ANALYTICS_URL`). Pod có annotation checksum của ConfigMap nên **đổi cấu hình là pod tự khởi động lại**.
- **Secret** `farm-secrets`, `console-auth`: tạo bởi `create-secrets.sh` từ file `.env` (không bao giờ commit).
  Mỗi service chỉ nhận mật khẩu MQTT theo vai trò của nó (`mqttRole: device | service`).
- Mọi pod ứng dụng chạy **non-root** (UID 1000), `allowPrivilegeEscalation: false`, `enableServiceLinks: false`.

## 5.5. Mạng

| Đường | Cơ chế |
|---|---|
| Service gọi nhau | DNS nội bộ theo tên Service: `twin-service:3010`, `kafka:9092`... |
| Ra Internet | Ingress Traefik, phân theo host |
| Local | `twin.localhost`, `sim.localhost`, `analytics.localhost`, `console.localhost` |
| Cloud | `20.194.24.143.sslip.io` → twin-service (chỉ đọc, công khai); `console.20.194.24.143.sslip.io` → console (bắt buộc đăng nhập); `grafana.…` → Grafana (đăng nhập của Grafana) |

Trên cloud, simulator, controller, analytics, các cơ sở dữ liệu và broker **không** có Ingress. Chỉ vào được qua
console (đã đăng nhập) hoặc `kubectl port-forward`. [sslip.io](https://sslip.io) phân giải `*.<ip>.sslip.io` về `<ip>`,
nên có tên miền để cấp HTTPS mà không cần mua domain.

## 5.6. Sức khỏe, co giãn, tài nguyên

**Probe** (mọi service): `startupProbe` (cho phép khởi động tới 2 phút), `livenessProbe` `/healthz` (chết thì khởi động lại),
`readinessProbe` `/readyz` (chưa sẵn sàng thì không nhận traffic). `/readyz` kiểm tra phụ thuộc thật: ví dụ processor chỉ
ready khi MQTT, Kafka, DB, MinIO đều kết nối được; controller chỉ ready sau tick đầu tiên thành công.

**HPA** (processor trên cloud): giữ CPU trung bình ≈ 70 % của request (100m), 1–4 pod. Trần 4 = số partition Kafka,
vì consumer thứ 5 sẽ không được chia partition nào. metrics-server cung cấp số liệu CPU.

**Resource requests/limits** đặt cho mọi container: requests dùng để xếp lịch và tính HPA, limits bộ nhớ chặn rò rỉ làm
sập cả node. Tổng requests của 6 service ứng dụng chỉ khoảng 0,36 CPU và 560 MiB RAM; phần nặng là Kafka, TimescaleDB và stack giám sát.

## 5.7. Quy trình deploy (`deploy.sh`)

```mermaid
flowchart LR
    A[Kiểm tra context<br/>local phải là k3d-*<br/>cloud không được là k3d-*] --> B[1. Secret từ .env]
    B --> C[2. kube-prometheus-stack<br/>+ dashboard]
    C --> D[3. cert-manager<br/>nếu chưa có]
    D --> E[4. farm-infra<br/>--wait tới khi Ready]
    E --> F[5. farm-twin<br/>Job migrate chạy trước<br/>image.tag = SHA]
```

- **Idempotent:** chạy lại bao nhiêu lần cũng được; `helm upgrade --install` chỉ thay phần đã đổi.
- Monitoring cài trước để CRD `ServiceMonitor` có sẵn khi chart ứng dụng cần.
- Hạ tầng phải Ready trước khi cài ứng dụng, tránh service khởi động lỗi hàng loạt.
- Deploy theo **SHA commit** (không phải `latest`) để mỗi lần deploy chỉ đúng một phiên bản và có thể quay lại.

Xóa sạch: `helm -n farm uninstall farm-twin farm-infra && kubectl delete ns farm`.
