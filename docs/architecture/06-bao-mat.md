# 6. Bảo mật

## 6.1. Bề mặt tiếp xúc

```mermaid
flowchart LR
    I((Internet))
    subgraph VM["VM Azure (NSG)"]
        T[Traefik 80/443]
        API[k3s API 6443]
        subgraph farm["namespace farm"]
            CON[console]
            TW[twin-service]
            OTHER[simulator, controller, analytics,<br/>Kafka, TimescaleDB, MinIO, Mosquitto]
        end
        G[Grafana]
    end
    I -->|HTTPS + Basic Auth| T --> CON
    T -->|HTTPS, chỉ đọc| TW
    T -->|HTTPS + đăng nhập Grafana| G
    I -->|chứng chỉ client kubeconfig,<br/>NSG giới hạn IP| API
    CON -->|proxy nội bộ| OTHER
```

| Cổng mở ra ngoài | Bảo vệ |
|---|---|
| 22 (SSH) | Khóa SSH |
| 80/443 (Traefik) | HTTPS Let's Encrypt. Console có Basic Auth; Grafana có đăng nhập riêng, tắt ẩn danh và tự đăng ký |
| 6443 (k3s API) | Chứng chỉ client trong kubeconfig; NSG chỉ cho IP của người vận hành |

Mọi thứ khác (broker MQTT, Kafka, CSDL, MinIO, API điều khiển simulator/controller) chỉ có **ClusterIP**, không ra Internet.

**Trên AKS** bề mặt gần như giống hệt, khác ở:

| Thành phần | AKS |
|---|---|
| Cổng 80/443 | Azure Load Balancer (IP tĩnh) → Traefik 2 replica; cùng Ingress, TLS, Basic Auth như VM |
| API server | Do Azure quản lý (endpoint công khai, TLS); kubeconfig dùng tài khoản local với chứng chỉ client. File kubeconfig là toàn quyền trên cluster, chỉ để trong GitHub Environment `aks` |
| SSH vào node | Không mở ra Internet (node nằm trong VNet do AKS tạo) |
| Hệ điều hành node | Azure cung cấp node image đã vá |

## 6.2. MQTT: ba lớp

| Lớp | Cơ chế | Cấu hình |
|---|---|---|
| **Mã hóa kênh** | TLS ≥ 1.2, chỉ nghe cổng 8883; cổng 1883 không mã hóa đã tắt | `mosquitto.tls` (chart farm-infra) |
| **Xác thực** | `allow_anonymous false`; hai tài khoản theo vai trò: `farm-device` (thiết bị) và `farm-service` (service); mật khẩu trong Secret | `mosquitto.auth`, `mqttAuth` |
| **Phân quyền (ACL)** | Mỗi tài khoản chỉ được quyền tối thiểu trên topic | `files/mosquitto-acl.conf` |

**ACL:**

| Tài khoản | Được gửi | Được nhận |
|---|---|---|
| `farm-device` (simulator) | số đo, trạng thái van | lệnh van |
| `farm-service` (processor, twin, controller) | lệnh van | số đo, trạng thái van |

Nhờ vậy một thiết bị bị chiếm quyền **không gửi được lệnh van** cho khu khác và không đọc được số đo của các thiết bị khác.

**Chứng chỉ MQTT** do cert-manager cấp từ một **CA nội bộ**:

```mermaid
flowchart LR
    SS[Issuer tự ký] --> CA[Certificate farm-mqtt-ca<br/>CA, 10 năm]
    CA --> I2[Issuer farm-mqtt-ca]
    I2 --> SRV[Certificate mosquitto-tls<br/>tên: mosquitto, mosquitto.farm.svc...<br/>1 năm, tự gia hạn trước 30 ngày]
    SRV --> MQ[Mosquitto mount tls.crt, tls.key]
    SRV --> CL[Service chỉ mount ca.crt<br/>NODE_EXTRA_CA_CERTS]
```

Không dùng Let's Encrypt vì broker chỉ có tên nội bộ. Service chỉ nhận `ca.crt` (công khai), không bao giờ nhận khóa riêng
của broker. Đã kiểm thử: cổng 1883 bị từ chối, client chỉ tin CA công cộng thì lỗi `unknown ca`, thiếu hoặc sai mật khẩu
thì `not authorised` (các bước ở `deploy/README.md`, mục *Bảo mật MQTT*).

Giới hạn: TLS một chiều (client xác minh broker). Thiết bị xác thực bằng mật khẩu, chưa dùng chứng chỉ client (mTLS).

## 6.3. HTTP

- **HTTPS** cho mọi host trên cloud: cert-manager + ClusterIssuer `letsencrypt-prod` (ACME HTTP-01 qua Traefik), tự gia hạn.
- **Console** điều khiển được simulator và controller nên bắt buộc đăng nhập: Ingress riêng `farm-twin-auth` gắn
  Middleware Traefik `basicAuth`, đọc Secret `console-auth`. Header `Authorization` bị bỏ trước khi vào trong.
- Twin API công khai chỉ là **đọc** (không có endpoint thay đổi trạng thái ngoài `/ingest` dành cho dev, mặc định tắt).
- nginx của console thêm `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, ẩn phiên bản nginx.

## 6.4. Quản lý bí mật

| Bí mật | Nằm ở | Không bao giờ |
|---|---|---|
| Mật khẩu Postgres, MinIO, MQTT, console | `.env` / `.env.cloud` trên máy → Secret K8s qua `create-secrets.sh` | Có trong Git, image hay ConfigMap |
| Kubeconfig, `.env` cho CI | GitHub Environment secrets (`KUBECONFIG_B64`, `DOTENV`) | Ghi ra log; file tạm bị xóa cuối job (`if: always()`) |
| Khóa riêng TLS | Secret do cert-manager tạo | Rời khỏi cluster |
| Token GHCR | `GITHUB_TOKEN` tự cấp mỗi lần chạy CI | Lưu lâu dài |

`.dockerignore` loại `.env*` khỏi build context nên mật khẩu không thể lọt vào image.

## 6.5. Container

- Chạy **non-root** (UID 1000 cho service, nginx-unprivileged cho console), cấm leo thang quyền.
- Image multi-stage: tầng chạy chỉ có mã đã build và dependency production.
- `enableServiceLinks: false`: pod không nhận hàng loạt biến môi trường lộ địa chỉ các Service khác.

## 6.6. Hạn chế và việc nên làm tiếp

| Hạn chế | Hướng xử lý |
|---|---|
| Chưa có NetworkPolicy: pod nào cũng gọi được pod nào trong namespace | Thêm NetworkPolicy chỉ cho phép các luồng ở [tài liệu 3](03-luong-du-lieu-va-dieu-khien.md) |
| Kafka, TimescaleDB, MinIO giao tiếp nội bộ không mã hóa | Chấp nhận trong một node; nhiều node thì bật TLS hoặc service mesh |
| Basic Auth một tài khoản chung | OIDC (ví dụ oauth2-proxy) nếu có nhiều người dùng |
| Cổng 6443 mở cho IP cố định; CI của GitHub không có IP cố định | Self-hosted runner trên VM hoặc GitOps (Argo CD kéo từ trong cluster) |
| Mosquitto không tự nạp lại chứng chỉ sau khi gia hạn | `rollout restart statefulset/mosquitto` hoặc dùng công cụ tự restart khi Secret đổi |
| Chưa quét lỗ hổng image | Thêm bước Trivy vào CI |
| Ingress twin mở `path: /` nên `/metrics` công khai | Chỉ mở `/zones`, `/stream`, `/stats` cho host công khai, hoặc chặn `/metrics` bằng Middleware |
| AKS: API server mở công khai, kubeconfig tài khoản local | Bật `--api-server-authorized-ip-ranges`, chuyển sang Microsoft Entra ID + RBAC |
