# Triển khai lên Kubernetes

```
deploy/
├── docker-compose.dev.yml          # hạ tầng chạy local không cần K8s (npm run infra:up)
├── helm/
│   ├── farm-infra/                 # TimescaleDB, Kafka (KRaft), Mosquitto, MinIO: StatefulSet + PVC
│   └── farm-twin/                  # 5 service + console + Job migrate + ConfigMap/Ingress/HPA/ServiceMonitor
│       ├── values.yaml             # mặc định chung
│       ├── values-local.yaml       # k3d trên máy cá nhân
│       ├── values-cloud.yaml       # k3s trên VM cloud
│       └── values-aks.yaml         # AKS nhiều node (farm-infra cũng có values-aks.yaml)
├── monitoring/
│   └── kube-prometheus-stack-values*.yaml
├── traefik/
│   └── values-aks.yaml             # Traefik sau Azure Load Balancer (AKS không có sẵn như k3s)
└── scripts/
    ├── k3d-up.sh                   # tạo cluster local
    ├── aks-up.sh                   # tạo cluster AKS + Cluster Autoscaler + IP tĩnh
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
4. HTTPS cho Ingress (một lần): `deploy.sh` tự cài cert-manager nếu cluster chưa có; sau đó
   `kubectl apply -f deploy/helm/cluster-issuer.yaml` để tạo ClusterIssuer `letsencrypt-prod`.
5. Deploy: `deploy/scripts/deploy.sh cloud <sha>`, hoặc chạy workflow **Deploy** trên GitHub
   (target `cloud`, cần secret `KUBECONFIG_B64`, `DOTENV` trong GitHub Environment `cloud`).

## Chạy trên AKS (nhiều node, tự co giãn)

VM k3s ở trên là một máy: máy chết thì cả hệ thống chết, quá tải thì HPA chỉ thêm pod trong cùng máy.
Môi trường `aks` dùng cùng 2 chart và cùng image GHCR, thêm hai tầng co giãn:

| Tầng | Cơ chế | Kích hoạt |
|---|---|---|
| Pod | HPA processor 1→4 (như cloud) | CPU trung bình > 70 % request |
| Node | **Cluster Autoscaler** trên VM Scale Set, 2→3 node (`AKS_MIN_NODES`/`AKS_MAX_NODES`) | Có pod `Pending` vì hết CPU/RAM; node rảnh > 5 phút thì bớt |

Khác với `cloud`:

| | cloud (k3s 1 VM) | aks |
|---|---|---|
| Cổng vào | ServiceLB của k3s, IP của VM | **Azure Load Balancer** + Traefik 2 replica (PodDisruptionBudget), IP tĩnh `farm-aks-ingress-ip` |
| Lưu trữ PVC | `local-path` (thư mục trên máy) | **Azure Disk** `managed-csi`: node chết thì ổ được gắn sang node mới cùng pod |
| Phân bố pod | 1 máy | `spreadAcrossNodes: true` trải replica lên các node |
| Host | sửa tay trong values-cloud | `__INGRESS_IP__` trong values-aks được `deploy.sh` thay bằng IP của Load Balancer |
| ClusterIssuer | apply tay một lần | `deploy.sh aks` tự apply |

Các bước (Git Bash, đã `az login`):

```bash
az vm list-usage --location japaneast -o table | grep -E "Total Regional|Bsv2"   # quota đủ cho MAX node?
deploy/scripts/aks-up.sh                 # 5-10 phút; in IP và URL, đặt context kubectl = farm-aks
deploy/scripts/deploy.sh aks <sha>       # image của commit đã build trong CI
kubectl get nodes; kubectl -n farm get pods -o wide   # pod nằm trên nhiều node
```

- URL: `https://<ip>.sslip.io` (twin), `https://console.<ip>.sslip.io`, `https://grafana.<ip>.sslip.io`.
- Mặc định node `Standard_B2s_v2` (2 vCPU / 8 GB, quota "Standard Bsv2 Family"; dòng B burstable: chạy load test dài có thể hết credit CPU).
  Đổi bằng `AKS_NODE_SIZE`, vùng bằng `AKS_LOCATION` (mặc định `japaneast`; Azure for Students chỉ cho phép một số vùng, xem bằng `az policy assignment list --disable-scope-strict-match`). Không đủ quota thì deallocate VM k3s cũ hoặc giảm `AKS_MAX_NODES`.
- GitHub Actions: tạo Environment `aks` có `KUBECONFIG_B64`
  (`az aks get-credentials -g farm-rg -n farm-aks -f aks.kubeconfig && base64 -w0 aks.kubeconfig`) và `DOTENV`,
  rồi chạy workflow **Deploy** với target `aks`.
- Tiết kiệm credit: `az aks stop -g farm-rg -n farm-aks` (tắt mọi node), `az aks start ...` trước khi demo; IP tĩnh giữ nguyên.
- Xem co giãn node: `kubectl get nodes -w`, `kubectl get events -A --field-selector reason=TriggeredScaleUp`,
  `kubectl -n kube-system describe configmap cluster-autoscaler-status`. Cluster Autoscaler chạy trong control plane
  do Azure quản lý nên không có pod để xem log.
- Xóa hẳn: `az group delete -n farm-rg` (xóa cả cluster, node, ổ đĩa, IP).

Giới hạn còn lại (thêm node không tự giải quyết): twin-service vẫn 1 replica, Kafka 1 broker và TimescaleDB 1 bản
(node chứa chúng chết thì chờ Azure gắn ổ sang node khác, vài phút). Production: Kafka 3 broker RF 3, PostgreSQL managed.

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
- **Mosquitto** chỉ nghe `8883` (TLS), bắt buộc đăng nhập và ACL theo vai trò: xem mục *Bảo mật MQTT* bên dưới.
- Xóa sạch: `helm -n farm uninstall farm-twin farm-infra && kubectl delete ns farm` (PVC của StatefulSet
  không tự xóa theo helm uninstall; xóa namespace thì mất).

## Bảo mật MQTT

| Lớp | Cấu hình | Nằm ở |
|---|---|---|
| Mã hóa kênh (TLS 1 chiều) | Mosquitto chỉ nghe `8883`, TLS >= 1.2; cổng `1883` tắt | `farm-infra` values `mosquitto.tls` |
| Chứng chỉ | cert-manager: Issuer tự ký -> CA `farm-mqtt-ca` -> chứng chỉ server `mosquitto-tls` (tên `mosquitto`, `mosquitto.farm.svc`...) | `farm-infra/templates/mosquitto-tls.yaml` |
| Client tin broker | Service có `mqttRole` nhận `MQTT_BROKER_URL=mqtts://mosquitto:8883` và `NODE_EXTRA_CA_CERTS` trỏ tới `ca.crt` (chỉ mount khóa này, không mount khóa riêng của broker) | `farm-twin` values `mqttTls` |
| Xác thực | `allow_anonymous false`, 2 tài khoản `farm-device`, `farm-service`, mật khẩu từ Secret | `mosquitto.auth`, `mqttAuth` |
| Phân quyền | ACL theo topic: thiết bị không gửi được lệnh van, không đọc được số đo | `farm-infra/files/mosquitto-acl.conf` |

Hai chart phải bật/tắt TLS cùng nhau (`mosquitto.tls.enabled` và `mqttTls.enabled`).
Bản docker-compose dev (`deploy/mosquitto/mosquitto.conf`) vẫn chạy 1883 không xác thực để phát triển.

Gia hạn: cert-manager tự gia hạn chứng chỉ server trước `renewBefore` (mặc định 30 ngày trước khi hết hạn 1 năm),
nhưng Mosquitto chỉ nạp chứng chỉ lúc khởi động: sau khi gia hạn chạy `kubectl -n farm rollout restart statefulset/mosquitto`.

### Kiểm thử

```bash
export MSYS_NO_PATHCONV=1      # Git Bash trên Windows: không đổi /tmp/... thành đường dẫn Windows
kubectl -n farm get certificate                       # farm-mqtt-ca, mosquitto-tls: READY True

# Pod thử có sẵn mosquitto_sub, chép CA vào
kubectl -n farm run mqtt-test --image=eclipse-mosquitto:2.0.20 --restart=Never --command -- sleep 3600
kubectl -n farm wait --for=condition=Ready pod/mqtt-test
kubectl -n farm get secret mosquitto-tls -o jsonpath='{.data.ca\.crt}' | base64 -d   | kubectl -n farm exec -i mqtt-test -- sh -c 'cat > /tmp/ca.crt'

T=farm/farm-01/zone/zone-A/actuator/valve/cmd
sub() { kubectl -n farm exec mqtt-test -- mosquitto_sub -h mosquitto -t "$T" -C 1 -W 5 "$@"; }
sub -p 1883                                            # Connection refused        (không còn cổng thường)
sub -p 8883 --capath /etc/ssl/certs                    # Protocol error            (broker log: unknown ca)
sub -p 8883 --cafile /tmp/ca.crt                       # not authorised            (TLS ok, thiếu tài khoản)
sub -p 8883 --cafile /tmp/ca.crt -u farm-device -P sai # not authorised
sub -p 8883 --cafile /tmp/ca.crt -u farm-device -P "<MQTT_DEVICE_PASSWORD>" -d   # CONNACK (0), SUBACK: hợp lệ

kubectl -n farm logs mosquitto-0 -c mosquitto | grep -E "8883|unknown ca|not authorised" | tail
kubectl -n farm logs deploy/simulator | grep -m1 "Connected to MQTT"   # brokerUrl mqtts://mosquitto:8883
kubectl -n farm delete pod mqtt-test
```

Dòng `Client connection from 10.42.x.1 failed: ... unexpected eof` lặp lại mỗi 10-20 giây là probe TCP của kubelet
(mở rồi đóng kết nối không bắt tay TLS), không phải lỗi.
