# 8. Đánh giá thực nghiệm

Bốn kịch bản trong [`load-test/`](../../load-test/README.md) đo bằng số liệu các lợi ích mà Kubernetes mang lại cho hệ
thống: **co giãn tự động**, **tự phục hồi**, **cập nhật không gián đoạn**, cùng năng lực xử lý và các nút thắt.
Báo cáo đầy đủ (bảng, biểu đồ) sinh tự động: [`load-test/results/k3d-local/REPORT.md`](../../load-test/results/k3d-local/REPORT.md).

## 8.1. Môi trường đo

| Mục | Giá trị |
|---|---|
| Cluster | k3d `farm` trên laptop: 3 node (1 server + 2 agent), máy 20 luồng CPU, 12 GB RAM mỗi node |
| Phiên bản | Nhánh `main` sau khi gộp console và MQTT TLS (`b2c319b`) |
| Chu kỳ simulator | 1 s (tăng tốc 300×) |
| Thời gian | 07–08/12/2026 |
| Công cụ | `python load-test/run.py`: gọi `kubectl`, đọc Prometheus, gọi API qua Ingress |

Số tuyệt đối phụ thuộc phần cứng laptop. Nên đọc kết quả theo **so sánh tương đối** (1 pod và 4 pod, RollingUpdate và
Recreate). Có thể chạy lại cùng script trên cloud bằng `--context farm-cloud --yes`.

## 8.2. S1: năng lực của một pod processor

Tăng số cảm biến (cảm biến ảo của simulator), giữ 1 pod processor, không giới hạn CPU.

| Cảm biến | Tải (msg/s) | Ghi DB (dòng/s) | p50 (s) | p95 (s) | p99 (s) | CPU processor (core) | RAM (MiB) | Độ trễ twin (s) |
|---|---|---|---|---|---|---|---|---|
| 16 | 16 | 16,0 | 0,75 | 0,98 | 1,00 | 0,04 | 60 | 0,1 |
| 116 | 116 | 115,7 | 0,07 | 0,82 | 0,96 | 0,09 | 61 | 0,4 |
| 416 | 416 | 414,9 | 0,19 | 0,48 | 0,86 | 0,26 | 72 | **53** |
| 1016 | 1016 | 1013,6 | 0,48 | 0,98 | 2,08 | 0,65 | 86 | **129** |

```mermaid
xychart-beta
  title "S1: CPU của 1 pod processor theo tải"
  x-axis ["16", "116", "416", "1016"]
  y-axis "core" 0 --> 0.8
  line [0.039, 0.086, 0.264, 0.654]
```

**Kết luận:**

- Pipeline thu thập (Mosquitto → processor → Kafka → TimescaleDB) **theo kịp 1016 msg/s** với p95 < 1 s. CPU tăng gần
  tuyến tính, khoảng **0,65 ms CPU cho mỗi bản tin**. RAM gần như không đổi.
- Độ trễ nền khoảng 1 s là do processor **gom lô ghi DB mỗi 1 s**, không phải do quá tải. Ở tải cao, lô đầy (50 dòng) sớm
  hơn nên p50 lại giảm.
- **Nút thắt là twin-service**, không phải pipeline: từ khoảng 400 msg/s, độ trễ của twin tăng liên tục (53 s rồi 129 s).
  twin-service chỉ có 1 replica và xử lý được khoảng 300 msg/s (xem 8.6).

## 8.3. S2: autoscaling (HPA)

Tải 1016 msg/s. Processor bị giới hạn **400m CPU mỗi pod** (khoảng 2/3 lượng một pod cần theo S1), mô phỏng pod nhỏ trên
VM dùng chung. Pha 1 khóa HPA ở 1 pod; pha 2 cho HPA tối đa 4 pod (bằng số partition Kafka). Giữa hai pha, hàng đợi tồn
đọng được xả hết và đưa về đúng 1 pod.

| Pha | Pod | Ghi DB (dòng/s) | Tỉ lệ theo kịp | p95 | p99 | CPU tổng (core) |
|---|---|---|---|---|---|---|
| HPA tắt | 1 | 447 | 44 % | ≥ 10 s, tăng mãi | ≥ 10 s | 0,38 (chạm limit) |
| **HPA bật** | **4** | **1013** | **100 %** | **1,1 s** | 2,1 s | 0,80 |

*(trung bình nửa sau mỗi pha; histogram độ trễ có bucket lớn nhất 10 s)*

```mermaid
xychart-beta
  title "S2: dòng ghi DB mỗi giây (tải 1016 msg/s)"
  x-axis ["15s", "48s", "81s", "115s", "148s", "181s", "213s", "246s", "279s", "312s"]
  y-axis "dòng/s" 0 --> 1200
  line [357, 334, 410, 317, 421, 386, 406, 481, 499, 445]
  line [126, 875, 1108, 1017, 1007, 1019, 1013, 1016, 1013, 1011]
```

*đường 1: HPA tắt (1 pod) · đường 2: HPA bật (tự lên 4 pod)*

**Kết luận:**

- Không có autoscaling, một pod bị giới hạn CPU chỉ xử lý được **44 %** tải. Phần còn lại dồn trong Kafka, độ trễ tăng
  không giới hạn: dữ liệu trên dashboard ngày càng cũ.
- Có HPA, Kubernetes tự tăng lên **4 pod trong khoảng 15 s**. Hệ thống xử lý nhanh hơn tải (tới 1108 dòng/s ở giây 81) để
  xả phần tồn đọng lúc khởi động, p95 về khoảng 1 s sau **khoảng 2,5 phút**, rồi ổn định ở 100 % tải. Không có thao tác tay nào.
- Kafka consumer group tự chia 4 partition cho 4 pod; MQTT shared subscription chia bản tin, nên **không xử lý trùng**.
- Thí nghiệm phụ: với limit 200m, pod quá tải tới mức không trả lời kịp `/healthz` và bị readiness probe loại khỏi dịch
  vụ. Đặt resource limit quá chặt có thể biến quá tải thành mất dịch vụ.

## 8.4. S3: tự phục hồi khi pod bị xóa

Xóa pod (`kubectl delete pod`) của từng thành phần khi hệ thống đang chạy. Script chờ hệ thống ổn định trước mỗi lần xóa,
rồi quan sát 75 s sau khi pod mới Ready.

| Thành phần | Loại | Pod mới Ready (s) | Dữ liệu tới twin gián đoạn | Dữ liệu phục hồi sau (s) | API twin khả dụng |
|---|---|---|---|---|---|
| processor | Deployment | 6,0 | có | **6,0** | 100 % |
| twin-service | Deployment | 6,1 | có | 63,1 | 93,8 % |
| controller | Deployment | 7,2 | **không** | 0 | 100 % |
| simulator | Deployment | 7,3 | có | 5,1 | 100 % |
| mosquitto | StatefulSet | 5,8 | có | 7,9 | 100 % |
| kafka | StatefulSet | 13,9 | có | 36,1 | 100 % |

```mermaid
xychart-beta
  title "S3: thời gian phục hồi (giây)"
  x-axis ["processor", "twin-service", "controller", "simulator", "mosquitto", "kafka"]
  y-axis "giây" 0 --> 70
  bar [6.0, 6.1, 7.2, 7.3, 5.8, 13.9]
  line [6.0, 63.1, 0, 5.1, 7.9, 36.1]
```

*cột: pod mới Ready · đường: dữ liệu tới twin phục hồi*

**Kết luận:**

- **Mọi thành phần tự phục hồi, không ai can thiệp.** Pod mới Ready trong 6–14 s; StatefulSet tạo lại `kafka-0`,
  `mosquitto-0` cùng tên và gắn lại đúng ổ đĩa nên không mất dữ liệu.
- **Cô lập lỗi:** khi processor, controller, simulator, Mosquitto hay Kafka chết, **API twin vẫn trả lời 100 %**
  (vẫn phục vụ trạng thái gần nhất). Controller chết không làm gián đoạn dữ liệu.
- Dữ liệu phục hồi gần như ngay khi pod Ready với processor, simulator, Mosquitto: client MQTT tự kết nối lại.
- Kafka lâu hơn (36 s) vì broker phải nạp lại log và các consumer phải vào lại group.
- **twin-service lâu nhất (63 s):** pod mới Ready sau 6 s, nhưng phải chờ Kafka chia lại partition. twin-service không xử lý
  tín hiệu tắt (SIGTERM) nên không rời consumer group gọn gàng; Kafka phải chờ hết session timeout (đã quan sát group ở
  trạng thái `Stable` khoảng 25 s sau khi pod tắt). Trong 6 s pod khởi động, API twin trả lỗi (93,8 %), vì twin chỉ có 1 replica.
- Simulator dùng QoS 0 cho số đo nên các bản tin trong thời gian processor/broker chết bị mất (vài giây dữ liệu). Đây là
  đánh đổi có chủ đích (xem [tài liệu 9](09-quyet-dinh-va-han-che.md)).

## 8.5. S4: cập nhật phiên bản khi đang có traffic

4 luồng gọi `GET /zones` của twin-service qua Ingress liên tục trong lúc `kubectl rollout restart` (tương đương deploy
image mới).

| Chiến lược | Thời gian rollout | Request | Lỗi | Thành công | Gián đoạn | p50 / p99 |
|---|---|---|---|---|---|---|
| **RollingUpdate** (maxSurge 1, maxUnavailable 0) | 7 s | 1565 | **0** | **100 %** | **0 s** | 12 / 43 ms |
| Recreate | 61 s | 5432 | 4150 | 23,6 % | 59,4 s | 10 / 38 ms |

**Kết luận:**

- Với RollingUpdate, pod mới phải **qua readiness probe** rồi Service mới chuyển traffic sang và tắt pod cũ:
  **không mất request nào** dù chỉ có 1 replica.
- Recreate tắt pod cũ trước: dịch vụ mất gần 60 s. Phần lớn thời gian là chờ pod cũ tắt hẳn: `node` chạy là
  PID 1 trong container và twin-service không đăng ký xử lý SIGTERM, nên tiến trình bỏ qua tín hiệu; Kubernetes chờ hết
  `terminationGracePeriodSeconds` (30 s) rồi mới buộc dừng. Sau đó mới tới thời gian khởi động pod mới.
- Đây là lý do chart dùng RollingUpdate cho các service không giữ trạng thái (processor, twin-service, console), chỉ dùng
  Recreate cho service không được chạy hai bản cùng lúc (simulator, controller) hoặc giữ ổ đĩa `ReadWriteOnce` (analytics).

## 8.6. Nút thắt và đề xuất

| Phát hiện | Bằng chứng | Đề xuất |
|---|---|---|
| **twin-service xử lý khoảng 300 msg/s, 1 replica** | S1: độ trễ twin 53 s ở 416 msg/s, 129 s ở 1016 msg/s. Sau S2, twin tụt hậu tới ~37 phút | Ghi DB theo lô thay vì upsert mỗi bản tin; scale theo partition (mỗi pod một nhóm khu) và phát SSE qua pub/sub để mọi pod đều có đủ cập nhật |
| **Service của vai B không xử lý SIGTERM** | S3 twin: dữ liệu mất 63 s; S4 Recreate: chờ 30 s để pod cũ tắt | Bắt SIGTERM: ngừng nhận request, `consumer.disconnect()` (hàm đã có ở `twin-service/src/ingest.ts`), đóng MQTT/DB rồi thoát |
| Kafka phục hồi 36 s | S3 | Chấp nhận với 1 broker; production dùng 3 broker, RF 3 |
| Số đo QoS 0 mất khi broker/processor gián đoạn | S3 | QoS 1 + phiên bền nếu không chấp nhận mất số đo |
| Một pod quá tải có thể bị loại khỏi dịch vụ | S2 với limit 200m | Đặt limit theo số đo thật (S1), dùng HPA thay vì nâng limit |

## 8.7. Tóm tắt

| Lợi ích của Kubernetes | Kết quả đo |
|---|---|
| Co giãn tự động | 1 → 4 pod trong khoảng 15 s; từ 44 % lên 100 % tải; p95 từ ≥ 10 s xuống 1,1 s |
| Tự phục hồi | 6/6 thành phần tự phục hồi; pod mới Ready trong 6–14 s; API twin 100 % khi thành phần khác chết |
| Cập nhật không gián đoạn | 0 request lỗi với RollingUpdate, so với 76 % lỗi và 59 s gián đoạn khi dùng Recreate |
| Quan sát được | Mọi số liệu trên lấy từ Prometheus và metrics của chính service, không cần công cụ ngoài |
