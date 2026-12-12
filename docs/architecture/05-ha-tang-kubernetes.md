# 5. Hạ tầng Kubernetes

## 5.1. Ba môi trường, một bộ cấu hình

| | Local | Cloud (VM) | AKS |
|---|---|---|---|
| Cluster | k3d (k3s chạy trong Docker): 1 server + 2 agent | k3s trên 1 VM Azure (`farm-vm`, Korea Central), 4 vCPU / 8 GB | **Azure Kubernetes Service** (Japan East): 2–3 node `Standard_B2s_v2` (2 vCPU / 8 GB) trong VM Scale Set |
| Control plane | Trong container k3d | **Chung VM** với ứng dụng | **Azure quản lý**, tách khỏi node (gói Free) |
| Tạo cluster | `deploy/scripts/k3d-up.sh` | Cài k3s bằng script chính thức, `--tls-san <ip>` | `deploy/scripts/aks-up.sh` |
| Image | Build tại máy, `k3d image import` | CI push lên GHCR `ghcr.io/pdiqui-17/dtf-*:<sha>` | Như cloud |
| Values | `values-local.yaml` | `values-cloud.yaml` | `values-aks.yaml` (cả `farm-twin` và `farm-infra`) |
| Cổng vào | `*.localhost` qua HTTP | ServiceLB của k3s (IP của VM), HTTPS `*.20.194.24.143.sslip.io` | **Azure Load Balancer** + Traefik 2 replica, IP tĩnh, HTTPS `*.<ip>.sslip.io` |
| Lưu trữ PVC | `local-path` (thư mục trên node) | `local-path` | **Azure Disk** `managed-csi` (ổ mạng, chuyển node được) |
| Tốc độ mô phỏng | Tick 1 s (300×) | Tick 5 s (60×) | Tick 5 s (60×) |
| Co giãn pod (HPA processor) | Tắt | Bật (1–4 pod) | Bật (1–4 pod) |
| **Co giãn máy** | Không | Không (1 VM) | **Cluster Autoscaler** 2–3 node |

Cả ba dùng **cùng Helm chart và cùng script** `deploy/scripts/deploy.sh local|cloud|aks [sha]`, chỉ khác file values.
Điều này đảm bảo thứ chạy trên máy cũng là thứ chạy trên cloud. Môi trường AKS được thêm sau nhận xét "chạy một VM là
rủi ro, cần cơ chế co giãn ở mức máy" (xem [5.8](#58-aks-co-giãn-và-chịu-lỗi-ở-mức-máy)).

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
| `traefik` *(chỉ AKS)* | Traefik 2 replica, Service `LoadBalancer` | Helm `traefik/traefik` 43.2.0 (`deploy.sh aks` tự cài) |

Trên AKS, `kube-system` do Azure quản lý (CoreDNS, metrics-server, CSI driver của Azure Disk, kube-proxy); Traefik
không có sẵn nên nằm ở namespace riêng.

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

**Ổ đĩa đi theo môi trường** (`storageClass` trong values): `local-path` là thư mục trên chính node, nên pod hạ tầng bị
"ghim" vào node đó; trên AKS dùng `managed-csi` (Azure Disk), node chết thì Azure tháo ổ và gắn sang node mới cùng
pod. Ổ ext4 mới có thư mục `lost+found` ở gốc, nên TimescaleDB (`PGDATA`), Kafka (`KAFKA_LOG_DIRS`) và MinIO
(`minio.dataSubPath` trên AKS) ghi vào thư mục con.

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

**HPA** (processor trên cloud và AKS): giữ CPU trung bình ≈ 70 % của request (100m), 1–4 pod. Trần 4 = số partition
Kafka, vì consumer thứ 5 sẽ không được chia partition nào. metrics-server cung cấp số liệu CPU.

**Cluster Autoscaler** (chỉ AKS): HPA chỉ thêm pod; khi node không còn chỗ (theo `requests`), pod mới nằm `Pending` và
Cluster Autoscaler yêu cầu VM Scale Set thêm VM. Node rảnh quá 5 phút thì bị thu hồi. Hai tầng này nối với nhau bằng
`resources.requests`: requests đặt sai thì HPA tính sai và Cluster Autoscaler xếp sai.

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

Với `aks`, trước bước 2 có thêm bước **Traefik + Azure Load Balancer**: script chờ Azure cấp IP cho Service
`LoadBalancer`, rồi thay `__INGRESS_IP__` trong các file values bằng IP đó (tên miền `*.<ip>.sslip.io`), và tự apply
ClusterIssuer Let's Encrypt sau bước cert-manager.

Xóa sạch: `helm -n farm uninstall farm-twin farm-infra && kubectl delete ns farm`. AKS: `az group delete -n farm-rg`.

## 5.8. AKS: co giãn và chịu lỗi ở mức máy

VM k3s có hai giới hạn: **máy chết thì cả hệ thống chết** (control plane, ứng dụng, dữ liệu cùng một VM) và **HPA chỉ
thêm pod trong cùng máy** (trần là 4 vCPU của VM). Môi trường AKS giải quyết bằng các cơ chế sau, Helm chart giữ nguyên:

```mermaid
flowchart TB
    I((Internet)) --> LB[Azure Load Balancer<br/>IP tĩnh farm-aks-ingress-ip]
    subgraph AKS["AKS (control plane do Azure quản lý)"]
        CA[Cluster Autoscaler]
        subgraph VMSS["VM Scale Set: 2–3 node"]
            N1[node 1<br/>traefik, processor, ...]
            N2[node 2<br/>traefik, kafka-0, ...]
            N3[node 3<br/>thêm khi có pod Pending]
        end
    end
    LB --> N1 & N2
    CA -. thêm / bớt VM .-> VMSS
    D[(Azure Disk<br/>managed-csi)] -. gắn theo pod .-> N2
```

| Cơ chế | Cấu hình | Tác dụng |
|---|---|---|
| Control plane managed | `az aks create --tier free` | Azure lo API server, etcd, nâng cấp; không nằm chung máy với ứng dụng |
| Cluster Autoscaler | `--enable-cluster-autoscaler --min-count 2 --max-count 3`, `scale-down-unneeded-time=5m` | Pod `Pending` thì thêm VM; node rảnh thì thu hồi |
| Azure Load Balancer | Service `LoadBalancer` của Traefik, annotation `azure-pip-name` | Cổng vào managed, chia traffic tới các node; IP tĩnh giữ nguyên khi cài lại |
| Traefik 2 replica | `deploy/traefik/values-aks.yaml`: `topologySpreadConstraints`, PodDisruptionBudget `minAvailable: 1` | Một node chết hoặc bị thu hồi vẫn còn cổng vào |
| Trải replica | `spreadAcrossNodes: true` (chart `farm-twin`) | Replica của cùng service ưu tiên nằm khác node |
| Azure Disk | `storageClass: managed-csi` | StatefulSet chuyển node mà không mất dữ liệu |

**Ràng buộc của subscription Azure for Students** (gặp khi triển khai): chỉ cho phép một số vùng (`japaneast`,
`koreacentral`, ...); quota 6 vCPU mỗi vùng, dòng B thế hệ 1 (`BS Family`) chỉ 4 vCPU nên dùng dòng `Bsv2`. Với 3 node × 2
vCPU, cluster dùng hết quota của vùng. Chi tiết và cách tạo ở [deploy/README.md](../../deploy/README.md#chạy-trên-aks-nhiều-node-tự-co-giãn).

Số liệu đo co giãn máy và chịu lỗi máy: [tài liệu 8, mục 8.8–8.9](08-danh-gia-thuc-nghiem.md#88-s5-co-giãn-máy-cluster-autoscaler-aks).
