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
- **Lựa chọn:** k3s (bản Kubernetes nhẹ, có sẵn Traefik, metrics-server, local-path), k3d cho máy cá nhân.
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

## 9.2. Hạn chế hiện tại

| Hạn chế | Ảnh hưởng | Hướng phát triển |
|---|---|---|
| **Một node** trên cloud | VM chết thì cả hệ thống dừng; K8s chỉ tự phục hồi ở mức pod | Cluster 3 node; hạ tầng có trạng thái chuyển sang dịch vụ quản lý (Azure Database for PostgreSQL, Event Hubs) |
| Kafka 1 broker, replication factor 1 | Mất broker = mất dữ liệu chưa xử lý | 3 broker, RF 3, `min.insync.replicas` 2 |
| TimescaleDB, Mosquitto, MinIO 1 instance | Điểm lỗi đơn | Replica / chế độ cluster |
| PVC `local-path` gắn vào node | Pod hạ tầng không chuyển node được | Storage mạng (Azure Disk/Files, Longhorn) |
| Số đo MQTT QoS 0 | Có thể mất bản tin khi broker hoặc processor gián đoạn | QoS 1 + phiên bền (persistent session) nếu cần không mất |
| **twin-service 1 replica, ~300 msg/s** (đo ở [tài liệu 8](08-danh-gia-thuc-nghiem.md)) | Tải > ~300 msg/s thì twin tụt hậu ngày càng xa; SSE chỉ đẩy cập nhật mà pod đó nhận nên chưa scale ngang được | Ghi `twin_state` theo lô; scale theo partition và phát SSE qua pub/sub |
| twin-service, controller, analytics không xử lý SIGTERM | `node` là PID 1 bỏ qua SIGTERM: mỗi lần tắt pod phải chờ 30 s; twin không rời Kafka group nên dữ liệu gián đoạn ~60 s khi twin khởi động lại | Bắt SIGTERM, ngắt consumer/kết nối rồi thoát (processor, simulator đã làm) |
| simulator, controller 1 replica | Cập nhật có gián đoạn ngắn (Recreate) | Controller: bầu leader (lease) để chạy nhiều bản dự phòng |
| Chưa NetworkPolicy, chưa mTLS cho thiết bị | Xem [tài liệu 6](06-bao-mat.md) | |
| Chưa log tập trung | Phải `kubectl logs` từng pod | Loki + Promtail trong stack giám sát |
| Dữ liệu là mô phỏng | Mô hình chưa kiểm chứng với ruộng thật | Thay simulator bằng gateway thiết bị thật, giữ nguyên hợp đồng MQTT |
