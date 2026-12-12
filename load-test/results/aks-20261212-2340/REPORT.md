# Kết quả thực nghiệm: farm-aks

| Mục | Giá trị |
|---|---|
| Cluster (context) | `farm-aks` |
| Node | 2: aks-nodepool1-13799903-vmss000000 (2 CPU), aks-nodepool1-13799903-vmss000003 (2 CPU) |
| Chu kỳ simulator | 5.0 s |
| Thời gian | 2026-12-12 23:40:55 → 2026-12-13 00:54:16 |
| Máy chạy script | Windows-10-10.0.26300-SP0 |

Sinh bởi `load-test/run.py`. Ý nghĩa từng kịch bản: [load-test/README.md](../../README.md).

## S5. Co giãn máy: Cluster Autoscaler

Tải 2000.0 msg/s. Pod processor đặt request = limit = 600m CPU để 4 pod không vừa các node sẵn có: HPA tăng số pod theo CPU, pod không xếp được chỗ thì `Pending`, Cluster Autoscaler thấy pod Pending thì thêm VM vào VM Scale Set. Hết tải thì HPA giảm pod, node thừa bị thu hồi.

Node: 2 → tối đa 3; pod processor tối đa 4.

| Mốc | Thời điểm (s) |
|---|---|
| Pod processor đầu tiên Pending (hết chỗ trên node cũ) | 416.0 |
| Node mới xuất hiện trong cluster | 480.0 |
| Node mới Ready | 597.0 |
| Mọi pod processor HPA yêu cầu đều chạy | 597.0 |
| Ghi DB đạt ≥ 95 % tải | 597.0 |
| Hết tải, bắt đầu thu hẹp | 597.0 |
| Node thừa bị thu hồi | 1119.0 |

Mốc tính từ lúc bật tải. Script lấy mẫu mỗi 10 s trong pha tải và 30 s trong pha thu hẹp; lúc khôi phục tải không lấy mẫu, nên mốc rơi vào khoảng đó là "muộn nhất tại".

```mermaid
xychart-beta
  title "S5: số node và pod processor"
  x-axis ["7", "20", "32", "44", "56", "69", "81", "93", "106", "118", "130", "143", "156", "168", "180", "192", "205", "217", "229", "241", "253", "266", "279", "291", "304", "316", "328", "342", "354", "367", "379", "391", "404", "416", "429", "442", "454", "467", "480"]
  y-axis "số lượng" 0 --> 2.3
  bar [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]
  line [1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]
  line [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]
```

*cột 1: node Ready · đường 2: pod processor Ready · đường 3: pod Pending*

```mermaid
xychart-beta
  title "S5: ghi DB so với tải"
  x-axis ["7", "20", "32", "44", "56", "69", "81", "93", "106", "118", "130", "143", "156", "168", "180", "192", "205", "217", "229", "241", "253", "266", "279", "291", "304", "316", "328", "342", "354", "367", "379", "391", "404", "416", "429", "442", "454", "467", "480"]
  y-axis "msg/s" 0 --> 2.3e+03
  line [2.2, 1.5, 0.2, 58.6, 110, 119.2, 120.9, 80.6, 0, 0, 34.4, 105.1, 170.3, 180.1, 163.2, 113, 0, 0, 0, 0, 64.9, 152.6, 191.4, 202.6, 236.8, 219.3, 514.8, 781.6, 1023, 1197, 1211, 1199, 1227, 1228, 1292, 1251, 1257, 1249, 1162]
  line [2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000]
```

*đường 1: ghi DB dòng/s · đường 2: tải msg/s*


## S6. Một node rời cluster

Node chạy `kafka-0` bị đưa ra khi hệ thống đang chạy. **drain**: pod được đuổi gọn (như bảo trì hoặc Cluster Autoscaler thu hồi node). **stop**: VM tắt đột ngột, không báo trước (như máy hỏng). Đo thời gian từng thành phần chạy lại trên node khác, API twin và dữ liệu.

Với **stop**, Kubernetes đợi node mất liên lạc 5 phút rồi mới đuổi pod của Deployment; pod của StatefulSet không được tạo lại khi chưa chắc node cũ đã tắt (tránh hai bản cùng ghi một ổ), nên script mô phỏng người vận hành gắn taint `node.kubernetes.io/out-of-service` (mốc "out-of-service").

| Mode | Thành phần trên node | Đã chạy lại | Node NotReady (s) | out-of-service (s) | Thêm node (s) | Tất cả chạy lại (s) | API twin (%) | API gián đoạn (s) | Dữ liệu phục hồi (s) |
|---|---|---|---|---|---|---|---|---|---|
| drain | 5 | 5 | — | — | 73 | 171 | 20.5 | 164.1 | 168.2 |
| stop | 2 | 2 | 67 | 187 | — | 354 | 99.6 | 9.3 | 976.2 |

### drain: bảo trì có kế hoạch

| Thành phần | Loại | Chạy lại sau (s) | Node mới |
|---|---|---|---|
| console | Deployment | 21 | aks-nodepool1-13799903-vmss000000 |
| controller | Deployment | 14 | aks-nodepool1-13799903-vmss000000 |
| kafka | StatefulSet | 144 | aks-nodepool1-13799903-vmss000002 |
| mosquitto | StatefulSet | 131 | aks-nodepool1-13799903-vmss000002 |
| twin-service | Deployment | 171 | aks-nodepool1-13799903-vmss000000 |

### stop: VM tắt đột ngột

| Thành phần | Loại | Chạy lại sau (s) | Node mới |
|---|---|---|---|
| kafka | StatefulSet | 354 | aks-nodepool1-13799903-vmss000003 |
| mosquitto | StatefulSet | 334 | aks-nodepool1-13799903-vmss000003 |
