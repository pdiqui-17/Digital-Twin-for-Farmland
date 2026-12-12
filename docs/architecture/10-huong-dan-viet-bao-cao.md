# 10. Hướng dẫn viết báo cáo

Tài liệu này giúp nhóm viết lại báo cáo môn học từ bộ tài liệu kiến trúc: dàn ý, nguồn của từng chương, các con số đã
chốt, cách phát biểu cho đúng mức độ của số liệu, và danh sách hình. Mọi con số ở đây lấy từ kết quả đo trong repo;
khi đo lại thì cập nhật bảng ở mục 10.2 trước.

## 10.1. Dàn ý đề xuất và nguồn

| Chương báo cáo | Nội dung | Lấy từ |
|---|---|---|
| 1. Giới thiệu | Bài toán nông trại, mục tiêu, phạm vi, dữ liệu mô phỏng | [01](01-tong-quan.md) 1.1–1.2 |
| 2. Kiến trúc tổng thể | Sơ đồ, các lớp, công nghệ, lý do chọn | [01](01-tong-quan.md) 1.3–1.4, [09](09-quyet-dinh-va-han-che.md) QĐ-1 → QĐ-4 |
| 3. Thành phần và luồng | 6 service, MQTT/Kafka, luồng một số đo, vòng điều khiển, cảnh báo | [02](02-thanh-phan-ung-dung.md), [03](03-luong-du-lieu-va-dieu-khien.md) |
| 4. Mô hình twin | Mô phỏng vật lý, ZoneState, dự báo, what-if, thời gian mô phỏng | [04](04-mo-hinh-twin-va-phan-tich.md) |
| 5. Hạ tầng cloud | 3 môi trường, Helm chart, workload, cấu hình, mạng, lưu trữ, HPA, **AKS + Cluster Autoscaler** | [05](05-ha-tang-kubernetes.md), [09](09-quyet-dinh-va-han-che.md) QĐ-7, QĐ-12, QĐ-13 |
| 6. Bảo mật | TLS, MQTT 3 lớp, secret, bề mặt tấn công | [06](06-bao-mat.md) |
| 7. Vận hành | Prometheus/Grafana, CI/CD, deploy theo SHA | [07](07-quan-sat-va-cicd.md) |
| 8. Thực nghiệm | S1–S6: câu hỏi, cách làm, kết quả, kết luận | [08](08-danh-gia-thuc-nghiem.md), `load-test/results/*/REPORT.md` |
| 9. Đánh giá và hướng phát triển | Hạn chế, nút thắt tìm được, đề xuất | [08](08-danh-gia-thuc-nghiem.md) 8.6, [09](09-quyet-dinh-va-han-che.md) 9.2 |

Gợi ý phân công viết theo vai: A chương 3 (phần pipeline) và 4 (simulator); B chương 3 (twin, controller) và 4 (twin,
analytics); C chương 5, 6, 7, 8. Chương 1, 2, 9 viết chung.

## 10.2. Con số đã chốt

**Thực nghiệm mức pod (k3d, laptop, tick 1 s)**, nguồn `load-test/results/k3d-local/`:

| Kịch bản | Con số | Ghi chú khi trích |
|---|---|---|
| S1 | 1 pod processor theo kịp 1016 msg/s, p95 < 1 s; ~0,65 ms CPU/bản tin | Số tuyệt đối phụ thuộc laptop |
| S1 | twin-service không theo kịp từ ~400 msg/s (độ trễ 53 s ở 416 msg/s, 129 s ở 1016 msg/s) | **Không viết "twin xử lý 300 msg/s"** như số đo: đó là ước lượng (8.2) |
| S2 | HPA: 1 → 4 pod trong ~15 s; theo kịp tải 44 % → 100 %; p95 ≥ 10 s → 1,1 s | CPU limit 400m đặt tạm, chọn theo số đo S1 |
| S3 | 6/6 thành phần tự phục hồi, pod Ready 6–14 s; API twin 100 % khi thành phần khác chết | twin: dữ liệu 63 s do thiếu xử lý SIGTERM |
| S4 | RollingUpdate 0/1565 request lỗi; Recreate 76 % lỗi, gián đoạn 59 s | |

**Thực nghiệm mức máy (AKS, 2–3 node B2s_v2, tick 5 s)**, nguồn `load-test/results/aks-20261212-2340/`:

| Kịch bản | Con số | Ghi chú khi trích |
|---|---|---|
| S5 | Pod Pending 416 s → VM mới 480 s (64 s) → 4 pod chạy ≤ 597 s → về 2 node 1119 s | 597 s là "muộn nhất" (khoảng không lấy mẫu) |
| S5 | HPA chậm 291 s do pod quá tải bị liveness restart 4 lần | Phát hiện về cấu hình probe, không phải giới hạn Autoscaler |
| S6 drain | 5/5 thành phần chạy lại trên node khác trong 171 s; Autoscaler thêm node ở 73 s; API twin gián đoạn 164 s | |
| S6 stop | Node NotReady 67 s; Kafka, Mosquitto chạy lại 354 s (sau taint out-of-service 187 s); dữ liệu 976 s | Taint là thao tác mô phỏng người vận hành, phải nói rõ |

## 10.3. Phát biểu cho đúng

| Nên viết | Tránh viết | Vì sao |
|---|---|---|
| "Hệ thống triển khai trên IaaS (VM Azure) với nền tảng k3s tự dựng; môi trường AKS là Kubernetes managed" | "Hệ thống là PaaS" | Nhóm tự quản lý OS, k3s, middleware trên VM |
| "Co giãn hai tầng: HPA cho pod, Cluster Autoscaler cho máy (AKS)" | "Hệ thống có Elastic Load Balancing" | Không dùng dịch vụ ELB; có Azure Load Balancer + Traefik + HPA + Cluster Autoscaler |
| "twin-service không theo kịp từ khoảng 400 msg/s" | "twin-service xử lý 300 msg/s" | 300 là ước lượng từ một bậc tải |
| "So sánh tương đối 1 pod và 4 pod trên cùng cluster" | "Hệ thống chịu được 1016 msg/s trong production" | Đo trên laptop / VM dòng B có credit CPU |
| "Khi VM chết đột ngột, StatefulSet cần xác nhận node đã tắt (taint out-of-service)" | "Mọi thành phần tự phục hồi khi máy chết" | Chỉ Deployment tự động; StatefulSet cố ý chờ để tránh hỏng dữ liệu |
| "API twin khả dụng 100 % (trả trạng thái gần nhất)" | "Dữ liệu không bị gián đoạn" | API khả dụng và dữ liệu mới là hai chỉ số khác nhau (S3, S6) |
| "Mỗi kịch bản chạy một lần; chênh lệch lớn (0 % so với 76 % lỗi) nên kết luận vững" | (bỏ qua chuyện số lần chạy) | Giảng viên hay hỏi về sai số |

## 10.4. Hình nên có

| Hình | Nguồn |
|---|---|
| Sơ đồ kiến trúc tổng thể | [01](01-tong-quan.md) 1.3 (Mermaid) |
| Luồng một số đo (sequence) | [03](03-luong-du-lieu-va-dieu-khien.md) 3.1 |
| Máy trạng thái van | [03](03-luong-du-lieu-va-dieu-khien.md) 3.3 |
| Bố cục cluster, namespace | [05](05-ha-tang-kubernetes.md) 5.2 |
| AKS: Load Balancer, VM Scale Set, Cluster Autoscaler, Azure Disk | [05](05-ha-tang-kubernetes.md) 5.8 |
| Quy trình deploy | [05](05-ha-tang-kubernetes.md) 5.7 |
| CI/CD | [07](07-quan-sat-va-cicd.md) 7.3 |
| Biểu đồ S1, S2, S3 | [08](08-danh-gia-thuc-nghiem.md) 8.2–8.4 |
| Biểu đồ S5 (node và pod theo thời gian) | [08](08-danh-gia-thuc-nghiem.md) 8.8 |
| Ảnh chụp: console, Grafana khi HPA scale, `kubectl get nodes` lúc 3 node | Chụp khi demo |

Mermaid hiển thị trên GitHub và VS Code. Để chèn vào Word/LaTeX: dán mã vào https://mermaid.live rồi xuất PNG/SVG.

## 10.5. Thuật ngữ

| Thuật ngữ | Nghĩa trong dự án |
|---|---|
| Tick | Một nhịp mô phỏng của simulator: tiến vật lý 5 phút giờ ruộng và gửi số đo (1 s local, 5 s cloud/AKS) |
| Giờ ruộng | Thời gian trong mô hình vật lý, nhanh 60× hoặc 300× giờ thật |
| p95 | 95 % bản tin có độ trễ (cảm biến → DB) không vượt giá trị này |
| HPA | Horizontal Pod Autoscaler: thêm/bớt pod theo CPU |
| Cluster Autoscaler | Thêm/bớt VM khi có pod Pending / node rảnh (AKS) |
| Pending | Pod chưa được xếp lên node nào vì không node nào đủ `requests` |
| drain / cordon | Đuổi pod khỏi node / cấm xếp pod mới lên node |
| taint out-of-service | Đánh dấu node đã tắt để Kubernetes xóa pod và tháo ổ đĩa của nó |
| Consumer group | Nhóm consumer Kafka chia nhau các partition; mỗi bản tin chỉ một thành viên xử lý |
