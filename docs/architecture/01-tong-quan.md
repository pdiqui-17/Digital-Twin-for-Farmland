# 1. Tổng quan

## 1.1. Bài toán

Một nông trại có nhiều khu canh tác. Mỗi khu có cảm biến độ ẩm đất, nhiệt độ, độ ẩm không khí, ánh sáng và một van tưới.
Hệ thống cần:

1. **Thu thập** số đo cảm biến liên tục, làm sạch và lưu lại lịch sử.
2. **Phản ánh** trạng thái hiện tại của từng khu dưới dạng một bản sao số (digital twin): độ ẩm, mức căng thẳng nước,
   nguy cơ nấm, cảm biến hỏng, trạng thái van.
3. **Điều khiển tự động** (vòng khép kín): khu khô thì mở van, đủ ẩm thì đóng, có xác nhận từ thiết bị.
4. **Dự báo** độ ẩm vài giờ tới và **mô phỏng what-if** các lịch tưới khác nhau.
5. **Cảnh báo** khi đất khô, khô nguy cấp, cảm biến lỗi, nguy cơ nấm, van không phản hồi.
6. Chạy trên **hạ tầng cloud** có khả năng co giãn (pod và máy), tự phục hồi, bảo mật và giám sát.

Dữ liệu là **mô phỏng**: không có cảm biến thật. Simulator mô phỏng vật lý đất hai lớp và dùng thời tiết lịch sử thật
từ Open-Meteo (Lâm Đồng). Chi tiết ở [tài liệu 4](04-mo-hinh-twin-va-phan-tich.md).

## 1.2. Mức độ "twin"

| Mức | Ý nghĩa | Trong dự án |
|---|---|---|
| Digital Model | Mô hình tách rời, cập nhật thủ công | Mô hình vật lý trong simulator, mô hình cân bằng nước của analytics |
| Digital Shadow | Dữ liệu chảy một chiều từ vật thể vào bản sao | twin-service nhận số đo liên tục, tính trạng thái và chỉ số dẫn xuất |
| **Digital Twin** | Hai chiều: bản sao ra quyết định tác động ngược lại vật thể | controller đọc twin, gửi lệnh van qua MQTT, thiết bị xác nhận, twin cập nhật lại |

## 1.3. Sơ đồ tổng thể

```mermaid
flowchart TB
    subgraph Edge["Lớp thiết bị (mô phỏng)"]
        SIM["simulator :3001<br/>4 khu × 4 cảm biến + van<br/>(+ cảm biến ảo khi load test)"]
    end

    subgraph Ingest["Lớp thu thập và xử lý"]
        MQ[("Mosquitto<br/>MQTT 5, TLS 8883")]
        PROC["processor :3002<br/>bridge MQTT→Kafka, làm sạch"]
        K[("Kafka (KRaft)<br/>telemetry.raw / telemetry.clean / alerts")]
    end

    subgraph Store["Lớp lưu trữ"]
        DB[("TimescaleDB<br/>sensor_readings (hypertable)<br/>twin_state, commands, alerts")]
        S3[("MinIO<br/>kho thô NDJSON")]
    end

    subgraph Core["Lõi twin"]
        TWIN["twin-service :3010<br/>ZoneState, SSE"]
        CTRL["controller :3011<br/>vòng khép kín, cảnh báo"]
        AN["analytics :3012<br/>dự báo, what-if, hiệu chỉnh"]
    end

    subgraph Present["Lớp trình bày"]
        CON["console :8080<br/>React SPA + nginx"]
        GRAF["Grafana"]
        TG["Telegram (tùy chọn)"]
    end

    SIM -->|telemetry QoS0| MQ
    MQ -->|"$share/processor-bridge"| PROC
    PROC -->|telemetry.raw| K
    K -->|telemetry.raw| PROC
    PROC -->|batch insert| DB
    PROC -->|NDJSON| S3
    PROC -->|telemetry.clean| K
    K -->|telemetry.clean| TWIN
    MQ -->|valve/state retained| TWIN
    TWIN -->|upsert| DB
    CTRL -->|"GET /zones (poll)"| TWIN
    CTRL -->|POST /forecast| AN
    CTRL -->|valve/cmd QoS1| MQ
    MQ -->|valve/cmd| SIM
    CTRL -->|commands, alerts| DB
    CTRL -.-> TG
    CON -->|"/api/* (nginx proxy)"| TWIN
    CON --> AN
    CON --> CTRL
    CON --> SIM
    GRAF --> DB
```

## 1.4. Công nghệ

| Lớp | Công nghệ | Ghi chú |
|---|---|---|
| Ngôn ngữ | TypeScript (Node.js 22), npm workspaces (monorepo) | Hợp đồng dùng chung ở `packages/shared` (zod schema) |
| Service | Express, `mqtt`, `kafkajs`, `pg`, `minio`, `prom-client` | Mỗi service có `/healthz`, `/readyz`, `/metrics` |
| Giao diện | React 19, Vite, Chart.js | Phục vụ tĩnh bằng nginx |
| Message broker | Eclipse Mosquitto 2 (MQTT 5) | Giao thức IoT, nhẹ, QoS, retained message |
| Event streaming | Apache Kafka 3.8 (KRaft, không ZooKeeper) | Tách thu thập và xử lý, phát lại, chia partition để scale |
| CSDL chuỗi thời gian | TimescaleDB 2.17 (PostgreSQL 16) | Hypertable, nén, retention, continuous aggregate |
| Lưu trữ đối tượng | MinIO (tương thích S3) | Kho dữ liệu thô |
| Container | Docker (multi-stage, image nhỏ, chạy non-root) | 7 image: 6 service + Job migrate |
| Điều phối | Kubernetes: k3d (local), k3s (VM Azure), **AKS** (nhiều node, Cluster Autoscaler) | Helm chart `farm-infra`, `farm-twin`; khác nhau chỉ ở file values |
| Ingress / TLS | Traefik, cert-manager (Let's Encrypt + CA nội bộ) | |
| Quan sát | kube-prometheus-stack (Prometheus, Grafana) | ServiceMonitor tự thu `/metrics` |
| CI/CD | GitHub Actions, GHCR | Test, lint chart, build image theo SHA, deploy tay |

## 1.5. Phân vai và cấu trúc repo

| Vai | Phạm vi | Thư mục |
|---|---|---|
| A: Data & Pipeline | Simulator, processor, schema CSDL | `services/simulator`, `services/processor`, `db/` |
| B: Twin Core | Twin, controller, analytics, console | `services/twin-service`, `services/controller`, `services/analytics`, `services/console` |
| C: Cloud & Platform | Container, Kubernetes, bảo mật, giám sát, CI/CD, thực nghiệm | `deploy/`, `.github/`, `load-test/` |
| Chung | Hợp đồng topic, schema, kiểu `ZoneState` | `packages/shared` |

```
digital-twin-for-farmland/
├── packages/shared/     # hợp đồng: topic, schema zod, ZoneState, observability
├── services/            # 6 service (mỗi service một Dockerfile)
├── db/                  # migration + seed, image Job migrate
├── deploy/              # Helm chart, script, cấu hình monitoring, docker-compose
├── load-test/           # kịch bản thực nghiệm
├── docs/                # tài liệu (thư mục này)
└── .github/workflows/   # CI, Deploy
```

## 1.6. Thông số chính

| Thông số | Giá trị |
|---|---|
| Nông trại / khu | `farm-01`, 4 khu `zone-A..D` (cà chua, xà lách, ớt chuông, dâu) |
| Cảm biến | 16 cảm biến thật (`s-{A..D}-{moisture,temp,humidity,light}`), thêm cảm biến ảo khi load test |
| Chu kỳ gửi | `SIMULATOR_TICK_INTERVAL_MS`: 5 s (cloud, AKS), 1 s (local) |
| Tăng tốc thời gian | Mỗi tick = 5 phút vật lý, tức 60× (cloud, AKS) hoặc 300× (local) |
| Lưu trữ | Số đo thô giữ 30 ngày (nén sau 7 ngày), tổng hợp theo giờ giữ 365 ngày |
