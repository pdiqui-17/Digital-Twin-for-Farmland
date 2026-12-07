# Triển khai lên Kubernetes

```
deploy/
├── docker-compose.dev.yml          # hạ tầng chạy local không cần K8s (npm run infra:up)
├── helm/
│   ├── farm-infra/                 # TimescaleDB, Kafka (KRaft), Mosquitto, MinIO: StatefulSet + PVC
│   └── farm-twin/                  # 5 service + console + Job migrate + ConfigMap/Ingress/HPA/ServiceMonitor
│       ├── values.yaml             # mặc định chung
│       ├── values-local.yaml       # k3d trên máy cá nhân
│       └── values-cloud.yaml       # k3s trên VM cloud
├── monitoring/
│   └── kube-prometheus-stack-values.yaml
└── scripts/
    ├── k3d-up.sh                   # tạo cluster local
    ├── build-images.sh             # build 7 image (5 service + console + db-migrate)
    ├── create-secrets.sh           # Secret từ .env (mật khẩu không vào Git)
    └── deploy.sh                   # dựng toàn bộ bằng 1 lệnh
```

Namespace: `farm` (hạ tầng + ứng dụng), `monitoring` (Prometheus, Grafana).

Tên Service trong cluster: `timescaledb:5432`, `kafka:9092`, `mosquitto:1883`, `minio:9000`,
`simulator:3001`, `processor:3002`, `twin-service:3010`, `controller:3011`, `analytics:3012`, `console:8080`.

## Yêu cầu

- `kubectl`, `helm` 3, Docker. Local thêm `k3d`.
- Windows: chạy script trong Git Bash.
- File `.env` ở gốc repo (chép từ `.env.example`, đặt `POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD` >= 8 ký tự,
  `MQTT_DEVICE_PASSWORD`, `MQTT_SERVICE_PASSWORD`, `CONSOLE_PASSWORD`).
  Chỉ các biến mật khẩu/định danh được đọc vào Secret; cấu hình còn lại nằm trong `values*.yaml`.

## Chạy trên máy (k3d)

```bash
deploy/scripts/k3d-up.sh farm                 # cluster 1 server + 2 agent, Ingress ở cổng 8080
                                              # cổng bận: HTTP_PORT=8088 HTTPS_PORT=8444 deploy/scripts/k3d-up.sh farm
deploy/scripts/build-images.sh --k3d farm     # build + import image, không cần registry
deploy/scripts/deploy.sh local                # SKIP_MONITORING=1 nếu máy ít RAM
```

- Console: http://console.localhost:8080/ (local không bắt đăng nhập)
- Twin API: http://twin.localhost:8080/zones
- Simulator: `curl -X POST http://sim.localhost:8080/simulation/scenario -H 'Content-Type: application/json' -d '{"droughtMode":true}'`
- Grafana: `kubectl -n monitoring port-forward svc/kube-prometheus-stack-grafana 3000:80`, user `admin`,
  mật khẩu: `kubectl -n monitoring get secret kube-prometheus-stack-grafana -o jsonpath='{.data.admin-password}' | base64 -d`

Build lại một service sau khi sửa code: build + import lại, rồi `kubectl -n farm rollout restart deploy/<service>`.

## Chạy trên VM cloud (k3s)

Cấu hình tối thiểu 4 vCPU / 8 GB RAM, Ubuntu 22.04/24.04. Mở cổng 22, 80, 443 (và 6443 nếu GitHub Actions deploy).

1. Cài k3s trên VM:
   ```bash
   curl -sfL https://get.k3s.io | sh -s - --tls-san <ip-public>
   sudo cat /etc/rancher/k3s/k3s.yaml     # chép về máy, đổi server: https://<ip-public>:6443
   ```
2. Image: CI (`.github/workflows/ci.yml`) tự push lên `ghcr.io/<owner-chữ-thường>/dtf-*` khi merge vào `main`.
   Sửa `image.registry` trong `values-cloud.yaml` cho khớp. Package GHCR private thì tạo
   `kubectl -n farm create secret docker-registry ghcr --docker-server=ghcr.io --docker-username=<user> --docker-password=<PAT read:packages>`
   và bật `image.pullSecrets`.
3. Sửa `<domain>` trong `values-cloud.yaml` (chưa có tên miền: `twin.<ip-public>.sslip.io`).
4. TLS (một lần):
   ```bash
   helm repo add jetstack https://charts.jetstack.io
   helm upgrade --install cert-manager jetstack/cert-manager -n cert-manager --create-namespace --set crds.enabled=true
   # Tạo ClusterIssuer letsencrypt-prod (ACME HTTP-01, ingress class traefik)
   ```
5. Deploy: `deploy/scripts/deploy.sh cloud <sha>`, hoặc chạy workflow **Deploy** trên GitHub
   (cần secret `KUBECONFIG_B64`, `DOTENV`).

## Console

Trang `services/console` (Vite + React) được build thành file tĩnh và phục vụ bằng nginx (`services/console/Dockerfile`,
`services/console/nginx/nginx.conf`). Trình duyệt chỉ nói chuyện với một origin; nginx chuyển tiếp và bỏ tiền tố:

| Trang gọi | nginx chuyển tới |
|---|---|
| `/api/twin/*` (kể cả SSE `/stream`) | `twin-service:3010/*` |
| `/api/sim/*` | `simulator:3001/*` |
| `/api/analytics/*` | `analytics:3012/*` |
| `/api/controller/*` | `controller:3011/*` |

- Helm: `services.console` (`static: true`: không nhận ConfigMap/Secret, không có `/metrics`). Ingress host
  `console.localhost` (local) và `console.<ip>.sslip.io` (cloud).
- Cloud bắt buộc đăng nhập vì console điều khiển được simulator/controller: host có `basicAuth: true` được tách sang
  Ingress `farm-twin-auth` gắn Middleware Traefik `farm-twin-basic-auth`, đọc Secret `console-auth`
  (`CONSOLE_USER`/`CONSOLE_PASSWORD` trong `.env`, tạo bởi `create-secrets.sh`).
- Thử đăng nhập trên local: thêm `basicAuth: true` vào host `console.localhost` trong `values-local.yaml`.
- Phát triển giao diện không cần build image: `npm run dev -w @digital-twin/console` (Vite proxy tới Ingress k3d, `K3D_PORT=8088` nếu cluster dùng cổng đó).

## Ghi chú vận hành

- **Job migrate** (`db/Dockerfile`, chạy `db/migrate.ts setup`) là Helm hook chạy trước mỗi install/upgrade;
  migration và seed idempotent nên chạy lại an toàn. Lỗi: `kubectl -n farm logs job/farm-twin-db-migrate`.
- **controller** luôn 1 replica, chiến lược `Recreate`: hai controller song song sẽ gửi lệnh van trùng.
- **simulator** 1 replica (giữ trạng thái vật lý trong bộ nhớ).
- **processor** HPA 1→4 (bật trong `values-cloud.yaml`). Muốn hơn 4 thì tăng `PROCESSOR_KAFKA_PARTITIONS`.
- **twin-service** HPA tắt mặc định: các replica chia partition Kafka, SSE `/stream` của mỗi pod chỉ đẩy
  zone mà pod đó nhận. Cần sửa code (vd. group Kafka riêng cho mỗi pod) trước khi bật.
- **analytics** lưu hệ số calibrate trên PVC `analytics-data` (giữ lại cả khi `helm uninstall`).
- Tốc độ mô phỏng (`SIMULATOR_TICK_INTERVAL_MS`, `SIMULATOR_PHYSICS_MINUTES_PER_TICK`) nằm trong ConfigMap
  chung nên simulator, twin, controller luôn khớp nhau.
- Mosquitto đang `allow_anonymous true` (`helm/farm-infra/files/mosquitto.conf`); TLS + xác thực thiết bị là việc tuần 5.
- Xóa sạch: `helm -n farm uninstall farm-twin farm-infra && kubectl delete ns farm` (PVC của StatefulSet
  không tự xóa theo helm uninstall; xóa namespace thì mất).
