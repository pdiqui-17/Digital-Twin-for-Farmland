# 8. Đánh giá thực nghiệm

Sáu kịch bản trong [`load-test/`](../../load-test/README.md) đo bằng số liệu các lợi ích mà Kubernetes mang lại cho hệ
thống: **co giãn tự động** (pod và máy), **tự phục hồi** (pod và máy), **cập nhật không gián đoạn**, cùng năng lực xử lý
và các nút thắt.

| Kịch bản | Mức | Môi trường | Mục |
|---|---|---|---|
| S1 Tăng tải theo bậc | pod | k3d | 8.2 |
| S2 HPA tắt / bật | pod | k3d | 8.3 |
| S3 Xóa pod | pod | k3d | 8.4 |
| S4 Rolling update | pod | k3d | 8.5 |
| S5 Cluster Autoscaler | **máy** | AKS | 8.8 |
| S6 Node rời cluster | **máy** | AKS | 8.9 |

Báo cáo đầy đủ (bảng, biểu đồ) sinh tự động: [`k3d-local/REPORT.md`](../../load-test/results/k3d-local/REPORT.md) (S1–S4),
[`aks-20261212-2340/REPORT.md`](../../load-test/results/aks-20261212-2340/REPORT.md) (S5–S6).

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

Hai kịch bản mức máy **S5, S6** (mục 8.8, 8.9) cần cluster nhiều node nên đo trên **AKS**:

| Mục | Giá trị |
|---|---|
| Cluster | AKS `farm-aks` (Japan East), 2 node `Standard_B2s_v2` (2 vCPU / 8 GB), Cluster Autoscaler 2–3 node |
| Phiên bản | Nhánh `c/aks` (chart như `main`, thêm values AKS), image `main` |
| Chu kỳ simulator | 5 s (tăng tốc 60×) |
| Thời gian | 12–13/12/2026 |
| Kết quả | [`load-test/results/aks-20261212-2340/REPORT.md`](../../load-test/results/aks-20261212-2340/REPORT.md) |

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
  twin-service chỉ có 1 replica và đọc Kafka **từng bản tin một**, mỗi bản tin hai lần gọi CSDL (`SELECT` rồi `upsert`
  `twin_state`).
- **Năng lực của twin là ước lượng, không đo trực tiếp.** Suy ngược từ độ trễ ở bậc 416 msg/s ra khoảng 300 msg/s; cùng
  cách tính ở bậc 1016 msg/s ra 500–650 msg/s (kafkajs lấy lô lớn hơn khi hàng đợi dài). Phát biểu chắc chắn được là
  "twin không theo kịp từ khoảng 400 msg/s". Muốn có con số chính xác: thêm `rate(twin_readings_applied_total)` vào S1.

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
| **twin-service không theo kịp từ ~400 msg/s, 1 replica** | S1: độ trễ twin 53 s ở 416 msg/s, 129 s ở 1016 msg/s. Sau S2, twin tụt hậu tới ~37 phút. S6 drain: twin bị đuổi khỏi node là API mất 164 s | Ghi DB theo lô thay vì upsert mỗi bản tin; scale theo partition (mỗi pod một nhóm khu) và phát SSE qua pub/sub để chạy ≥ 2 replica |
| **processor kẹt ~10 phút sau khi Kafka vắng ~5 phút** | S6 stop: Kafka chạy lại ở 354 s nhưng processor không đọc `telemetry.raw` tới ~976 s, dù pod processor không bị ảnh hưởng (lịch sử Prometheus). S3 (Kafka vắng 14 s) thì phục hồi 36 s | Tái hiện trên k3d (`kubectl scale sts kafka --replicas=0` 5 phút) để đọc log kafkajs; đặt `retry`/`restartOnFailure` của consumer, hoặc để `/readyz`/liveness của processor phản ánh consumer chết để Kubernetes restart pod |
| **Pod quá tải bị liveness giết, HPA mất số liệu** | S5: pod processor giới hạn 600m bị throttle 59 % thời gian, khởi động lại 4 lần (không phải OOM); HPA tới 291 s mới lên 2 pod. S2 với limit 200m cũng vậy | Liveness probe khoan dung hơn (`timeoutSeconds`, `failureThreshold`), tách health check khỏi vòng xử lý; không đặt CPU limit quá sát mức dùng |
| **StatefulSet không tự chuyển node khi VM chết đột ngột** | S6 stop: Kafka, Mosquitto chỉ chạy lại sau khi gắn taint `out-of-service` | Đúng thiết kế của Kubernetes (tránh hai bản cùng ghi một ổ). Production: Kafka 3 broker RF 3 (mất 1 broker vẫn chạy); quy trình vận hành có bước xác nhận node chết |
| **Service của vai B không xử lý SIGTERM** | S3 twin: dữ liệu mất 63 s; S4 Recreate: chờ 30 s để pod cũ tắt | Bắt SIGTERM: ngừng nhận request, `consumer.disconnect()` (hàm đã có ở `twin-service/src/ingest.ts`), đóng MQTT/DB rồi thoát |
| Kafka phục hồi 36 s | S3 | Chấp nhận với 1 broker; production dùng 3 broker, RF 3 |
| Số đo QoS 0 mất khi broker/processor gián đoạn | S3 | QoS 1 + phiên bền nếu không chấp nhận mất số đo |
| Một pod quá tải có thể bị loại khỏi dịch vụ | S2 với limit 200m | Đặt limit theo số đo thật (S1), dùng HPA thay vì nâng limit |

## 8.7. Tóm tắt

| Lợi ích của Kubernetes | Kịch bản | Kết quả đo |
|---|---|---|
| Co giãn pod | S2 (k3d) | 1 → 4 pod trong khoảng 15 s; từ 44 % lên 100 % tải; p95 từ ≥ 10 s xuống 1,1 s |
| **Co giãn máy** | S5 (AKS) | 2 → 3 node tự động: pod Pending ở 416 s, VM mới 64 s sau; 4 pod chạy, ghi DB vượt tải; hết tải thì thu hồi về 2 node |
| Tự phục hồi pod | S3 (k3d) | 6/6 thành phần tự phục hồi; pod mới Ready trong 6–14 s; API twin 100 % khi thành phần khác chết |
| **Chịu lỗi máy** | S6 (AKS) | drain: 5/5 thành phần chạy lại trên node khác trong 171 s, Azure Disk chuyển theo, Autoscaler tự thêm node thay thế; VM tắt đột ngột: Kafka, Mosquitto chạy lại sau 354 s (cần xác nhận node chết) |
| Cập nhật không gián đoạn | S4 (k3d) | 0 request lỗi với RollingUpdate, so với 76 % lỗi và 59 s gián đoạn khi dùng Recreate |
| Quan sát được | tất cả | Mọi số liệu lấy từ Prometheus, metrics của chính service và Kubernetes API, không cần công cụ ngoài |

## 8.8. S5: co giãn máy (Cluster Autoscaler, AKS)

**Câu hỏi:** khi các máy hiện có không còn chỗ cho pod mà HPA yêu cầu, cluster có tự thêm máy không, và có tự bớt khi hết
tải không?

**Cách làm** (`python load-test/run.py ... s5`):

1. Tạm đặt processor `requests = limits = 600m` CPU (pod "cỡ lớn"): 2 node chỉ còn chỗ cho khoảng 2 pod như vậy.
2. Bơm tải ~2000 msg/s (2496 cảm biến ảo mỗi khu ở tick 5 s), HPA 1–4 pod.
3. Lấy mẫu mỗi 10 s: số node, pod processor (Ready / mong muốn / Pending), dòng ghi DB.
4. Hết tải: trả request về 100m, chờ processor xả hàng đợi, bỏ tồn đọng của twin, chờ Cluster Autoscaler thu hồi node.

**Kết quả** (mốc tính từ lúc bật tải):

| Mốc | Thời điểm |
|---|---|
| HPA lên 2 pod | 291 s |
| Pod thứ 3 `Pending` (hết chỗ trên 2 node) | 416 s |
| VM thứ 3 xuất hiện trong cluster | 480 s (**64 s** sau khi có pod Pending) |
| Node mới Ready, 4 pod chạy, ghi DB 2283 dòng/s (> tải, đang xả tồn đọng) | muộn nhất 597 s |
| Node thừa bắt đầu bị thu hồi / về 2 node | ~923 s / 1119 s |

```mermaid
xychart-beta
  title "S5: node Ready và pod processor theo thời gian (s)"
  x-axis ["7", "81", "156", "229", "304", "379", "416", "454", "597", "794", "989", "1119"]
  y-axis "số lượng" 0 --> 5
  bar [2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 2, 2]
  line [1, 0, 1, 0, 1, 2, 2, 2, 4, 4, 4, 2]
```

*cột: node Ready · đường: pod processor Ready*

**Kết luận:**

- **Co giãn hai tầng hoạt động mà không ai thao tác:** HPA tăng pod theo CPU; pod không xếp được chỗ thì Cluster
  Autoscaler thêm VM vào VM Scale Set; hết tải thì HPA giảm pod và VM thừa bị thu hồi (tiết kiệm chi phí).
- Thêm VM mất khoảng 1–3 phút (tạo VM, cài node, kéo image), chậm hơn nhiều so với thêm pod (khoảng 15 s). Kafka làm
  bộ đệm trong lúc chờ nên không mất dữ liệu, chỉ đến trễ.
- **HPA chậm ở giai đoạn đầu** (291 s mới lên 2 pod): pod quá tải bị CPU throttle, liveness probe giết 4 lần, mỗi lần
  restart HPA mất số liệu CPU. Đây là phát hiện về cấu hình probe/limit (8.6), không phải giới hạn của Autoscaler.
- Mốc 597 s là "muộn nhất": trong khoảng 480–597 s script đang khôi phục tải nên không lấy mẫu. Lần chạy sau giữ tải 900 s.

## 8.9. S6: một máy rời cluster (AKS)

**Câu hỏi:** khi một VM rời cluster, các thành phần trên đó có chạy lại ở VM khác không, dữ liệu trên ổ đĩa có theo
không, người dùng bị ảnh hưởng bao lâu?

**Cách làm** (`python load-test/run.py ... s6`): chọn node đang chạy `kafka-0`, mỗi giây gọi `GET /zones` qua Ingress
để đo API và độ mới của dữ liệu, chạy hai lượt:

- **drain**: `kubectl drain`, pod được đuổi gọn gàng, như bảo trì có kế hoạch hoặc Cluster Autoscaler thu hồi node.
- **stop**: `az vmss stop --skip-shutdown`, VM tắt đột ngột như máy hỏng. Kubernetes chờ node mất liên lạc mới đuổi pod
  Deployment; pod StatefulSet **không** được tạo lại khi chưa chắc VM cũ đã tắt (hai bản cùng ghi một ổ sẽ hỏng dữ liệu),
  nên script mô phỏng người vận hành xác nhận bằng taint `node.kubernetes.io/out-of-service` sau 120 s NotReady.

**Kết quả:**

| | drain (bảo trì) | stop (VM chết đột ngột) |
|---|---|---|
| Thành phần trên node | 5: controller, console, twin-service, mosquitto, kafka | 2: mosquitto, kafka |
| Node NotReady | — | 67 s |
| Taint out-of-service | — | 187 s |
| Autoscaler thêm node thay thế | 73 s | có (node mới nhận kafka, mosquitto) |
| Chạy lại trên node khác | controller 14 s, console 21 s, mosquitto 131 s, kafka 144 s, twin 171 s | mosquitto 334 s, kafka 354 s |
| Ổ Azure Disk chuyển theo pod | ✅ | ✅ |
| API twin khả dụng | 20,5 % (gián đoạn 164 s) | 99,6 % (twin ở node khác) |
| Dữ liệu chảy lại | 168 s | 976 s |

**Kết luận:**

- **Mọi thành phần đều chạy lại trên máy khác**, StatefulSet mang theo ổ Azure Disk nên Kafka và Mosquitto giữ nguyên
  dữ liệu. Với k3s một VM, trường hợp này là mất toàn bộ hệ thống.
- **Cluster Autoscaler thay máy:** node còn lại không đủ chỗ cho mọi pod, pod `Pending` làm Autoscaler tự thêm VM
  (73 s sau khi drain). Không ai thao tác.
- **Bảo trì có kế hoạch nhanh hơn hỏng đột ngột nhiều** (171 s so với 354 s), vì Kubernetes biết chắc pod cũ đã dừng.
- **Điểm yếu lộ ra:** twin-service 1 replica nên API mất 164 s khi node của nó bị rút; StatefulSet cần xác nhận node chết;
  processor kẹt ~10 phút sau khi Kafka vắng ~5 phút (8.6). Đây là việc cần làm tiếp ở tầng ứng dụng, Kubernetes đã
  làm đúng phần của nó.
