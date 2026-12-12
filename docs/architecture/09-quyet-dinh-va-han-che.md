# 9. Quyết định kiến trúc và hạn chế

## 9.1. Các quyết định chính

Mỗi quyết định ghi theo dạng: bối cảnh → lựa chọn → hệ quả.

### QĐ-1. MQTT cho thiết bị, Kafka cho xử lý

- **Bối cảnh:** thiết bị IoT cần giao thức nhẹ, chịu mạng chập chờn; phía xử lý cần đệm, phát lại và chia tải.
- **Lựa chọn:** thiết bị nói MQTT với Mosquitto; processor làm cầu nối sang Kafka.
- **Hệ quả:** thêm một bước chuyển tiếp, nhưng nhận và xử lý tách rời: xử lý chậm hay pod processor khởi động lại thì bản tin
  chờ trong Kafka. Thêm consumer mới (twin, sau này analytics realtime) không ảnh hưởng thiết bị.

### QĐ-2. Khóa Kafka theo `zoneId`, 4 partition

- **Lựa chọn:** mọi bản tin của một khu vào cùng partition.
- **Hệ quả:** giữ đúng thứ tự theo khu (twin loại bản tin đến sai thứ tự). Số replica processor có ích tối đa = số partition,
  nên HPA giới hạn 4. Muốn scale hơn thì tăng partition (khóa theo `sensorId` sẽ chia đều hơn nhưng mất thứ tự theo khu).

### QĐ-3. TimescaleDB thay vì CSDL chuỗi thời gian riêng

- **Lựa chọn:** PostgreSQL + TimescaleDB cho cả số đo (hypertable) lẫn dữ liệu quan hệ (danh mục, lệnh, cảnh báo, twin).
- **Hệ quả:** một CSDL, SQL quen thuộc, Grafana đọc trực tiếp; có nén, retention, continuous aggregate. Đánh đổi: chỉ một
  instance, chưa có replica đọc.

### QĐ-4. Mỗi bảng chỉ một service được ghi

- **Hệ quả:** rõ trách nhiệm dữ liệu, không tranh chấp ghi; service khác đọc qua API hoặc đọc bảng ở chế độ chỉ đọc.

### QĐ-5. Controller polling twin thay vì nghe sự kiện

- **Lựa chọn:** controller gọi `GET /zones` mỗi tick (10 s).
- **Hệ quả:** đơn giản, controller khởi động lại không cần khôi phục luồng sự kiện, tick đều giúp kiểm tra timeout. Độ trễ
  quyết định tối đa một tick, chấp nhận được vì độ ẩm đất thay đổi chậm.

### QĐ-6. Van có `durationSec` và xác nhận bằng `lastCommandId`

- **Hệ quả:** thiết bị tự đóng nếu mất liên lạc với controller (an toàn khi lỗi). Controller biết chắc lệnh đã được thực
  hiện, không dựa vào việc "đã gửi". Không xác nhận trong 30 s thì đóng van và cảnh báo.

### QĐ-7. Kubernetes (k3s) thay vì docker-compose trên VM

- **Bối cảnh:** docker-compose đủ để chạy demo, nhưng đề tài yêu cầu co giãn, chịu lỗi, CI/CD và đo đạc.
- **Lựa chọn:** k3s (bản Kubernetes nhẹ, có sẵn Traefik, metrics-server, local-path), k3d cho máy cá nhân; sau đó thêm
  AKS cho co giãn mức máy (QĐ-12).
- **Hệ quả:** tự phục hồi bằng probe và controller của K8s, HPA, rolling update, cấu hình khai báo dựng lại được bằng một
  lệnh. Đánh đổi: phức tạp hơn và tốn thêm khoảng 1–2 GB RAM cho phần điều phối và giám sát. Lợi ích được đo ở
  [tài liệu 8](08-danh-gia-thuc-nghiem.md).

### QĐ-8. Helm chart sinh service từ một danh sách

- **Hệ quả:** 6 service dùng chung một template Deployment/Service/HPA; khác biệt nằm ở `values.yaml`. Thêm service hay đổi
  môi trường chỉ sửa values, không sửa template.

### QĐ-9. Console cùng origin, proxy qua nginx

- **Hệ quả:** không CORS, các service nội bộ không ra Internet, chỉ một chỗ đặt đăng nhập (Traefik). Đánh đổi: console phụ
  thuộc tên Service cố định trong `nginx.conf`.

### QĐ-10. CA nội bộ cho MQTT, Let's Encrypt cho HTTP

- **Hệ quả:** broker chỉ có tên nội bộ nên không xin được chứng chỉ công khai; cert-manager quản lý cả hai loại, tự gia hạn.

### QĐ-11. Deploy theo SHA, chạy tay

- **Hệ quả:** mỗi lần deploy là một phiên bản xác định, có thể quay lại; không có merge nào tự ghi đè hệ thống đang demo.

### QĐ-12. Thêm môi trường AKS có Cluster Autoscaler, giữ nguyên chart

- **Bối cảnh:** k3s trên một VM là điểm lỗi đơn; HPA chỉ thêm pod trong giới hạn một máy. Yêu cầu: có cơ chế co giãn
  ở mức máy (ngang hoặc dọc) khi một VM quá tải.
- **Phương án đã cân nhắc:**

  | Phương án | Đánh giá |
  |---|---|
  | Co giãn dọc: resize VM | Phải khởi động lại VM (mất dịch vụ), làm tay, vẫn một máy. Loại |
  | k3s nhiều node trên VM Scale Set | Tự join node, tự lo storage phân tán (Longhorn) và HA control plane (3 server). Nhiều việc vận hành. Dự phòng |
  | **AKS + Cluster Autoscaler** | Control plane managed, node pool là VM Scale Set tự co giãn theo pod Pending, Azure Load Balancer, Azure Disk. **Chọn** |
  | PaaS hoàn toàn (Container Apps, Event Hubs, PostgreSQL managed) | Phải viết lại phần triển khai, mất trọng tâm Kubernetes của đề tài. Hướng sau này cho tầng dữ liệu |

- **Hệ quả:** co giãn hai tầng (HPA cho pod, Cluster Autoscaler cho máy) và chịu được mất một máy, đo ở S5/S6. Chart chỉ
  thêm file `values-aks.yaml`, chứng minh cách đóng gói bằng Helm mang được sang nền tảng khác. Đánh đổi: chi phí 2–3 VM
  thay vì 1, ít quyền kiểm soát control plane, gắn với Azure ở tầng lưu trữ và cổng vào. Về mô hình dịch vụ: VM tự dựng
  k3s là IaaS (nhóm tự xây nền tảng), AKS là Kubernetes managed (CaaS).

### QĐ-13. Azure Disk cho PVC trên AKS

- **Lựa chọn:** `storageClass: managed-csi` thay `local-path`.
- **Hệ quả:** ổ đĩa là tài nguyên mạng, đi theo pod khi pod chuyển node (S6: Kafka, Mosquitto mang theo dữ liệu sang VM
  mới). Cluster không bật availability zone vì Azure Disk gắn với một zone. Đánh đổi: tháo/gắn ổ mất 1–2 phút, ổ
  `ReadWriteOnce` chỉ gắn được vào một node nên StatefulSet vẫn một bản.

## 9.2. Hạn chế hiện tại

| Hạn chế | Ảnh hưởng | Hướng phát triển |
|---|---|---|
| **Một node** trên cloud (VM k3s) | VM chết thì cả hệ thống dừng; chỉ co giãn trong một máy | **Đã có môi trường AKS** 2–3 node + Cluster Autoscaler (QĐ-12, S5/S6). Còn lại: chuyển demo chính sang AKS |
| Kafka 1 broker, replication factor 1 | Mất broker = mất dữ liệu chưa xử lý; S6: VM chứa Kafka chết thì cả pipeline dừng tới khi Kafka chạy lại ở node khác (354 s) | 3 broker, RF 3, `min.insync.replicas` 2 |
| TimescaleDB, Mosquitto, MinIO 1 instance | Điểm lỗi đơn; trên AKS phục hồi được nhờ Azure Disk nhưng mất vài phút | Replica / chế độ cluster, hoặc dịch vụ managed (Azure Database for PostgreSQL) |
| PVC `local-path` gắn vào node (local, VM) | Pod hạ tầng không chuyển node được | **AKS dùng Azure Disk** (QĐ-13) |
| StatefulSet không tự chuyển khi VM chết đột ngột | S6 stop: cần taint `out-of-service` (người vận hành xác nhận) | Kafka nhiều broker để không phụ thuộc một pod; quy trình vận hành / tự động hóa xác nhận node chết |
| processor kẹt ~10 phút sau khi Kafka vắng lâu | S6 stop: dữ liệu chỉ chảy lại ở 976 s dù Kafka đã chạy lại ở 354 s | Tái hiện, đọc log kafkajs; cho `/readyz` phản ánh consumer chết để Kubernetes restart |
| Liveness probe giết pod khi quá tải CPU | S5, S2: pod bị CPU throttle khởi động lại liên tục, HPA mất số liệu | Probe khoan dung hơn, health check tách khỏi vòng xử lý; limit theo số đo thật |
| Quota Azure for Students | 6 vCPU mỗi vùng, chỉ một số vùng được phép: AKS tối đa 3 node B2s_v2 | Subscription trả phí hoặc xin tăng quota |
| Số đo MQTT QoS 0 | Có thể mất bản tin khi broker hoặc processor gián đoạn | QoS 1 + phiên bền (persistent session) nếu cần không mất |
| **twin-service 1 replica, không theo kịp từ ~400 msg/s** (đo ở [tài liệu 8](08-danh-gia-thuc-nghiem.md)) | Tải cao thì twin tụt hậu ngày càng xa; SSE chỉ đẩy cập nhật mà pod đó nhận nên chưa scale ngang được; S6 drain: node chứa twin bị rút là API mất 164 s | Ghi `twin_state` theo lô; scale theo partition và phát SSE qua pub/sub để chạy ≥ 2 replica |
| Ingress twin mở `path: /` | `/metrics` của twin-service công khai trên Internet | Chỉ mở `/zones`, `/stream`, `/stats`, hoặc chặn `/metrics` bằng Middleware Traefik |
| twin-service, controller, analytics không xử lý SIGTERM | `node` là PID 1 bỏ qua SIGTERM: mỗi lần tắt pod phải chờ 30 s; twin không rời Kafka group nên dữ liệu gián đoạn ~60 s khi twin khởi động lại | Bắt SIGTERM, ngắt consumer/kết nối rồi thoát (processor, simulator đã làm) |
| simulator, controller 1 replica | Cập nhật có gián đoạn ngắn (Recreate) | Controller: bầu leader (lease) để chạy nhiều bản dự phòng |
| Chưa NetworkPolicy, chưa mTLS cho thiết bị | Xem [tài liệu 6](06-bao-mat.md) | |
| Chưa log tập trung | Phải `kubectl logs` từng pod | Loki + Promtail trong stack giám sát |
| Dữ liệu là mô phỏng | Mô hình chưa kiểm chứng với ruộng thật | Thay simulator bằng gateway thiết bị thật, giữ nguyên hợp đồng MQTT |
