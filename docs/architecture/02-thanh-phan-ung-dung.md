# 2. Thành phần ứng dụng

Hệ thống gồm 6 service tự viết và 4 thành phần hạ tầng. Các service giao tiếp qua **hợp đồng chung** trong
`packages/shared` (topic, schema zod, kiểu `ZoneState`), nên thay đổi ở đó cần cả nhóm đồng ý.

## 2.1. Bảng tổng hợp service

| Service | Cổng | Vai trò | Vào | Ra | Trạng thái |
|---|---|---|---|---|---|
| **simulator** | 3001 | Mô phỏng ruộng: cảm biến, van, vật lý đất, thời tiết | MQTT lệnh van; HTTP điều khiển kịch bản | MQTT số đo, trạng thái van | Trong bộ nhớ (1 replica) |
| **processor** | 3002 | Cầu nối MQTT→Kafka, làm sạch, lưu trữ | MQTT số đo; Kafka `telemetry.raw` | Kafka `telemetry.raw`, `telemetry.clean`; DB `sensor_readings`; MinIO | Không trạng thái (scale ngang) |
| **twin-service** | 3010 | Bản sao số: trạng thái từng khu | Kafka `telemetry.clean`; MQTT trạng thái van | DB `twin_state`; HTTP + SSE | DB + bộ nhớ |
| **controller** | 3011 | Vòng khép kín, cảnh báo | HTTP twin `/zones`; analytics `/forecast` | MQTT lệnh van; DB `commands`, `alerts`; Kafka `alerts`; Telegram | DB (khôi phục khi restart) |
| **analytics** | 3012 | Dự báo độ ẩm, what-if, hiệu chỉnh mô hình | HTTP | HTTP; file mô hình trên PVC | File `/data/analytics-model.json` |
| **console** | 8080 | Trang vận hành (React) + reverse proxy | Trình duyệt | nginx `/api/*` → các service | Không |

## 2.2. Hợp đồng MQTT

Định nghĩa trong `packages/shared/src/topics.ts`.

| Topic | Gửi | Nhận | QoS | Retained |
|---|---|---|---|---|
| `farm/{farmId}/zone/{zoneId}/sensor/{sensorId}/telemetry` | simulator | processor qua shared subscription `$share/processor-bridge/...` | 0 | Không |
| `farm/{farmId}/zone/{zoneId}/actuator/valve/cmd` | controller | simulator | 1 | Không |
| `farm/{farmId}/zone/{zoneId}/actuator/valve/state` | simulator | twin-service | 1 | **Có** (subscriber mới nhận ngay trạng thái van hiện tại) |

- **Shared subscription** (MQTT 5) chia số đo cho các replica processor, nên có thể scale processor mà không xử lý trùng.
- Số đo dùng QoS 0 (chấp nhận mất lẻ tẻ, đổi lấy thông lượng). Lệnh và trạng thái van dùng QoS 1 (đảm bảo tới nơi).

**Bản tin số đo** (`SensorTelemetryMessageSchema`):

```json
{ "sensorId": "s-A-moisture", "zoneId": "zone-A", "farmId": "farm-01", "type": "soil_moisture",
  "value": 54.2, "unit": "%", "ts": "2026-12-07T15:57:55.202Z", "quality": "ok" }
```

**Lệnh van** gồm `commandId`, `action: open|close`, `durationSec` (thiết bị tự đóng sau thời gian này, phòng khi mất
kết nối), `reason`, `issuedBy`. **Trạng thái van** gồm `state: open|closed`, `lastCommandId` (dùng làm xác nhận), `flowRateLitersPerMin`.

## 2.3. Hợp đồng Kafka

| Topic | Khóa | Gửi | Nhận | Mục đích |
|---|---|---|---|---|
| `telemetry.raw` | zoneId | processor (phần bridge) | processor (group `processor-telemetry-group`) | Đệm bản tin thô; tách tốc độ nhận MQTT khỏi tốc độ xử lý |
| `telemetry.clean` | zoneId | processor | twin-service (group `twin-service`) | Số đo đã làm sạch, đã gắn cờ chất lượng |
| `alerts` | zoneId | controller | (chưa có consumer) | Sự kiện cảnh báo cho tích hợp sau này |

- 4 partition mỗi topic (`PROCESSOR_KAFKA_PARTITIONS`), replication factor 1 (một broker).
- Khóa = `zoneId` giữ **thứ tự theo khu**: mọi số đo của một khu đi vào cùng một partition.
- Số partition là **trần số replica processor có ích**: HPA giới hạn tối đa 4 pod cho khớp.

## 2.4. Làm sạch dữ liệu (processor)

```mermaid
flowchart LR
    A[Bản tin MQTT] --> B{JSON và schema hợp lệ?}
    B -- không --> X[Bỏ, đếm processor_invalid_messages_total]
    B -- có --> C{Đổi được đơn vị?<br/>% / pct / ratio, °F / K, klux}
    C -- không --> X
    C -- có --> D{Ngoài dải vật lý?}
    D -- có --> Q1[quality = out_of_range]
    D -- không --> E{Giống hệt 5 lần liên tiếp?}
    E -- có --> Q2[quality = stuck]
    E -- không --> F{Nhảy quá xa so với EMA?}
    F -- có --> Q3[làm mượt, quality = noisy_smoothed]
    F -- không --> Q4[quality = ok]
```

Ngoài ra một watchdog chạy mỗi 5 s: cảm biến im lặng quá 20 s thì sinh một bản ghi `missing_signal`.
Twin chỉ dùng số đo có chất lượng `ok` hoặc `noisy_smoothed`; các loại còn lại làm cảm biến vào danh sách `faultySensors`.

## 2.5. Cơ sở dữ liệu (TimescaleDB)

Migration trong `db/migrations`, chạy bởi Job `farm-twin-db-migrate` trước mỗi lần cài/nâng cấp chart.

| Bảng | Loại | Ghi | Đọc | Ghi chú |
|---|---|---|---|---|
| `farms`, `zones`, `sensors`, `actuators` | Thường | Seed | twin-service (đọc `zones` lúc khởi động) | Danh mục; ngưỡng độ ẩm tối ưu theo khu |
| `sensor_readings` | **Hypertable**, chunk 1 ngày | processor | twin (lịch sử, thống kê), analytics (xuất mẫu), Grafana | `UNIQUE(zone_id, sensor_id, ts)` chống trùng; nén sau 7 ngày; xóa sau 30 ngày |
| `sensor_readings_hourly` | Continuous aggregate 1 giờ | Timescale tự làm mới mỗi 15 phút | Chưa service nào đọc (dành cho truy vấn dài hạn, Grafana) | Chỉ tính số đo chất lượng tốt; giữ 365 ngày |
| `twin_state` | Thường, khóa `zone_id` | twin-service | — | JSONB trạng thái + chỉ số stress, nấm |
| `commands` | Thường | controller | controller, console | `sent → acknowledged → completed` hoặc `failed` |
| `alerts` | Thường | controller | controller, console | Một dòng cho cả vòng đời: mở (insert), đóng (`closed_at`) |

**Quyền ghi tách bạch:** mỗi bảng chỉ có một service ghi. Điều này tránh tranh chấp và giúp xác định trách nhiệm dữ liệu.

## 2.6. API HTTP chính

Chi tiết tham số: [docs/api.md](../api.md).

| Service | Endpoint |
|---|---|
| simulator | `GET /simulation/state`, `POST /simulation/scenario` (hạn hán), `POST /simulation/faults` (tiêm lỗi), `POST /simulation/valve` (van thủ công) |
| processor | `GET /processor/status`, `POST /processor/flush` |
| twin-service | `GET /zones`, `GET /zones/:id`, `GET /zones/:id/history`, `GET /stats/data`, `GET /stream` (SSE) |
| controller | `GET /status`, `GET /commands`, `GET /alerts` |
| analytics | `GET /model`, `POST /model/calibrate`, `POST /forecast`, `POST /whatif` |
| Tất cả | `GET /healthz` (liveness), `GET /readyz` (readiness), `GET /metrics` (Prometheus) |

## 2.7. Console

- SPA React, gọi **đường dẫn tương đối** `/api/<svc>/...`. nginx trong cùng pod bỏ tiền tố và chuyển tới Service:
  `/api/twin` → `twin-service:3010`, `/api/sim` → `simulator:3001`, `/api/analytics` → `analytics:3012`,
  `/api/controller` → `controller:3011`.
- Một origin duy nhất nên **không cần CORS**, và các service nội bộ không phải mở ra Internet.
- Dữ liệu realtime qua SSE `/api/twin/stream` (nginx tắt buffer cho SSE). Các phần khác polling 3–15 s.
- 5 trang: Tổng quan, Điều khiển demo, Tưới & dự đoán, Cảnh báo, Dữ liệu & hệ thống.
