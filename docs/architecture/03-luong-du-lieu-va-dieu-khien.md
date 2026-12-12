# 3. Luồng dữ liệu và điều khiển

## 3.1. Đường đi của một số đo

```mermaid
sequenceDiagram
    autonumber
    participant S as simulator
    participant M as Mosquitto
    participant P as processor
    participant K as Kafka
    participant D as TimescaleDB
    participant O as MinIO
    participant T as twin-service
    participant C as console (trình duyệt)

    S->>M: telemetry (QoS 0, ts = giờ thật)
    M->>P: $share/processor-bridge (một replica nhận)
    P->>K: telemetry.raw (khóa zoneId)
    K->>P: consumer group processor-telemetry-group
    P->>O: lô NDJSON (100 bản ghi hoặc 10 s)
    P->>P: làm sạch, gắn cờ quality
    P->>D: INSERT lô (50 dòng hoặc 1 s)
    P->>K: telemetry.clean
    K->>T: consumer group twin-service
    T->>T: applyReading → ZoneState mới
    T->>D: upsert twin_state
    T-->>C: SSE "event: zone" (qua nginx /api/twin/stream)
```

**Vì sao đi qua Kafka hai lần (raw rồi clean)?**

- **Tách nhận và xử lý.** Phần bridge chỉ việc nhận MQTT và đẩy vào Kafka, rất nhanh. Nếu phần làm sạch/ghi DB chậm
  hoặc pod xử lý bị khởi động lại, bản tin nằm chờ trong Kafka thay vì bị mất (MQTT QoS 0 không giữ lại).
- **Chia tải.** Consumer group chia 4 partition cho các replica processor.
- **Nhiều bên đọc.** `telemetry.clean` cho twin-service; sau này thêm consumer khác (ví dụ analytics realtime) không ảnh hưởng ai.

**Độ trễ end-to-end** (từ `ts` của cảm biến tới lúc ghi DB) được đo bằng histogram
`processor_pipeline_end_to_end_latency_seconds`. Phần lớn độ trễ nền (~1 s) là do gom lô ghi DB mỗi 1 s, đánh đổi lấy
số lần ghi ít hơn nhiều.

## 3.2. Trạng thái van

Trạng thái van đi đường riêng, không qua Kafka:

```mermaid
sequenceDiagram
    participant Ctl as controller
    participant M as Mosquitto
    participant S as simulator (van)
    participant T as twin-service
    Ctl->>M: valve/cmd {commandId, action: open, durationSec}
    M->>S: valve/cmd
    S->>S: mở van, hẹn giờ tự đóng sau durationSec
    S->>M: valve/state {state: open, lastCommandId} (retained)
    M->>T: valve/state
    T->>T: ZoneState.valve = open
    Ctl->>T: GET /zones (tick sau)
    Note over Ctl: thấy lastCommandId khớp → lệnh đã được xác nhận
```

Bản tin trạng thái là **retained**: twin-service khởi động lại sẽ nhận ngay trạng thái van hiện tại mà không cần chờ lệnh mới.

## 3.3. Vòng điều khiển khép kín (controller)

Mỗi tick (mặc định 10 s thật), controller gọi `GET /zones` của twin rồi chạy máy trạng thái cho từng khu:

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> pending: độ ẩm < dryBelow<br/>hoặc dự báo sẽ < dryBelow
    pending --> watering: twin báo van open,<br/>lastCommandId khớp (ack)
    pending --> cooldown: quá CTRL_ACK_TIMEOUT_SEC (30 s)<br/>gửi close, cảnh báo valve_ack_timeout
    watering --> cooldown: đủ ẩm (target_reached)<br/>mất dữ liệu (data_lost)<br/>quá thời gian tối đa (max_run)<br/>van tự đóng (closed_externally)
    cooldown --> idle: sau CTRL_MIN_REST_SEC
```

| Quy tắc | Giá trị mặc định | Ý nghĩa |
|---|---|---|
| Mở van | độ ẩm < `dryBelow` (= mức tối ưu thấp của khu) | Ví dụ khu A: tối ưu 45–70 %, mở khi < 45 % |
| Mở sớm theo dự báo | analytics dự báo trong `CTRL_PREDICT_HOURS` (1 giờ ruộng) độ ẩm sẽ < `dryBelow` | Chỉ khi mô hình đã hiệu chỉnh cho khu đó; lỗi hay chưa hiệu chỉnh thì quay về luật ngưỡng |
| Đóng van | độ ẩm ≥ optimalLow + 0,5 × (optimalHigh − optimalLow) | Tưới tới giữa khoảng tối ưu, tránh dao động |
| Thời gian tưới tối đa | 1800 s giờ ruộng | Kèm `durationSec` trong lệnh để thiết bị tự đóng nếu mất liên lạc |
| Nghỉ tối thiểu | 3600 s giờ ruộng | Tránh bật tắt liên tục |

**An toàn:** không mở van khi không có số đo độ ẩm; mọi lệnh được **ghi DB trước khi gửi**; khi controller khởi động
lại, nó khôi phục pha van từ lệnh gần nhất và các cảnh báo đang mở từ DB. Thời gian "giờ ruộng" được chia cho hệ số
tăng tốc (60× hoặc 300×) để ra giây thật.

## 3.4. Cảnh báo

| Quy tắc | Mức | Mở khi | Đóng khi |
|---|---|---|---|
| `soil_dry` | warning | độ ẩm < dryBelow | độ ẩm ≥ dryBelow + 4 |
| `soil_critical` | critical | độ ẩm < dryBelow − 10 | độ ẩm ≥ ngưỡng + 4 |
| `sensor_fault` | warning | có cảm biến lỗi liên tục 15 s | hết cảm biến lỗi |
| `zone_unknown` | warning | không có số đo độ ẩm liên tục 60 s | có lại số đo |
| `fungal_risk` | warning | nguy cơ nấm ≥ 0,7 | < 0,4 |
| `valve_ack_timeout` | (system) | van không xác nhận lệnh trong 30 s | — |

Khoảng trễ (hysteresis) 4 điểm phần trăm và thời gian chờ trước khi mở lại giúp không gửi cảnh báo dồn dập khi giá trị
dao động quanh ngưỡng. Mỗi sự kiện mở/đóng được ghi vào bảng `alerts`, gửi Kafka `alerts` và Telegram (nếu cấu hình).

## 3.5. Luồng của người vận hành

```mermaid
sequenceDiagram
    participant U as Người dùng
    participant Tr as Traefik (Ingress, TLS)
    participant N as console (nginx)
    participant Svc as service nội bộ
    U->>Tr: https://console.<ip>.sslip.io
    Tr-->>U: 401, yêu cầu đăng nhập (Basic Auth)
    U->>Tr: kèm thông tin đăng nhập
    Tr->>N: (đã kiểm tra, bỏ header Authorization)
    N-->>U: index.html + JS
    U->>Tr: /api/twin/stream (SSE), /api/sim/..., /api/controller/...
    Tr->>N: chuyển tiếp
    N->>Svc: bỏ tiền tố /api/<svc>, gọi Service trong cluster
    Svc-->>U: JSON / luồng sự kiện
```

Kịch bản demo tiêu biểu trên console:

1. Bật **Hạn hán** → simulator tắt mưa, tăng bốc hơi → độ ẩm giảm, thẻ khu chuyển `dry` rồi `critical`, cảnh báo mở.
2. Controller tự **mở van** → thẻ hiện van mở, độ ẩm phục hồi, van đóng khi đủ ẩm, cảnh báo đóng.
3. **Tiêm lỗi** `stuck` vào `s-A-moisture` → processor gắn cờ, twin hiện cảm biến lỗi, cảnh báo `sensor_fault`.
4. **What-if** hai lịch tưới → analytics trả quỹ đạo độ ẩm và lịch tốt nhất.
