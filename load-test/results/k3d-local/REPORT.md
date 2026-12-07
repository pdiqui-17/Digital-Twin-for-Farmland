# Kết quả thực nghiệm: k3d-farm

| Mục | Giá trị |
|---|---|
| Cluster (context) | `k3d-farm` |
| Node | 3: k3d-farm-agent-0 (20 CPU), k3d-farm-agent-1 (20 CPU), k3d-farm-server-0 (20 CPU) |
| Chu kỳ simulator | 1.0 s |
| Thời gian | 2026-12-07 23:08:01 → 2026-12-08 01:03:01 |
| Máy chạy script | Windows-10-10.0.26300-SP0 |

Sinh bởi `load-test/run.py`. Ý nghĩa từng kịch bản: [load-test/README.md](../../README.md).

## S1. Tăng tải theo bậc (1 pod processor)

Simulator sinh thêm cảm biến ảo ở mỗi bậc. Processor giữ **cố định 1 pod** để đo năng lực của một pod.

| Cảm biến | Kỳ vọng msg/s | Nhận msg/s | Ghi DB dòng/s | p50 (s) | p95 (s) | p99 (s) | CPU processor (core) | RAM processor (MiB) | Độ trễ twin (s) |
|---|---|---|---|---|---|---|---|---|---|
| 16 | 16.0 | 16.0 | 16.0 | 0.75 | 0.975 | 0.995 | 0.039 | 60.0 | 0.08 |
| 116 | 116.0 | 115.7 | 115.7 | 0.074 | 0.815 | 0.963 | 0.086 | 61.0 | 0.35 |
| 416 | 416.0 | 414.9 | 414.9 | 0.186 | 0.479 | 0.86 | 0.264 | 72.0 | 53.27 |
| 1016 | 1016.0 | 1013.6 | 1013.6 | 0.476 | 0.983 | 2.076 | 0.654 | 86.0 | 129.22 |

```mermaid
xychart-beta
  title "Throughput theo số cảm biến"
  x-axis ["16", "116", "416", "1016"]
  y-axis "msg/s" 0 --> 1.17e+03
  bar [16, 116, 416, 1016]
  line [16, 115.7, 414.9, 1014]
```

*cột 1: kỳ vọng msg/s · đường 2: ghi DB dòng/s*

```mermaid
xychart-beta
  title "Độ trễ p95 end-to-end (cảm biến → DB)"
  x-axis ["16", "116", "416", "1016"]
  y-axis "giây" 0 --> 1.13
  line [0.975, 0.815, 0.479, 0.983]
```

*đường 1: p95 (s)*

```mermaid
xychart-beta
  title "CPU của 1 pod processor"
  x-axis ["16", "116", "416", "1016"]
  y-axis "core" 0 --> 0.752
  line [0.039, 0.086, 0.264, 0.654]
```

*đường 1: CPU (core)*

**Nhận xét tự động:** một pod processor theo kịp tải tới **1016 cảm biến (~1013.6 dòng/s)** với p95 = 0.983 s, CPU 0.654 core. Độ trễ nền khoảng 1 s chủ yếu do processor gom lô ghi DB mỗi `PROCESSOR_FLUSH_INTERVAL_MS` = 1000 ms.


## S2. Autoscaling: HPA tắt và HPA bật ở cùng mức tải

Pha 1 giới hạn HPA ở tối đa 1 pod (tương đương không có autoscaling). Pha 2 cho phép tối đa 4 pod (bằng số partition Kafka). Ngưỡng CPU 70% của request.

### HPA tắt (1 pod)

```mermaid
xychart-beta
  title "HPA tắt (1 pod): số pod và độ trễ p95"
  x-axis ["15", "31", "48", "64", "82", "99", "115", "132", "148", "164", "181", "197", "213", "230", "246", "263", "279", "295", "312"]
  y-axis "pod / giây" 0 --> 11.5
  bar [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
  line [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]
```

*cột 1: số pod Ready · đường 2: p95 (s)*

```mermaid
xychart-beta
  title "HPA tắt (1 pod): tốc độ nhận và ghi"
  x-axis ["15", "31", "48", "64", "82", "99", "115", "132", "148", "164", "181", "197", "213", "230", "246", "263", "279", "295", "312"]
  y-axis "msg/s" 0 --> 1.19e+03
  line [609.4, 579.8, 855.3, 1013, 1013, 968.2, 1036, 968.4, 946.1, 1013, 1014, 1013, 1014, 1013, 1013, 1013, 1013, 1013, 1014]
  line [356.7, 179.4, 333.8, 450.6, 409.7, 302.5, 317, 346.2, 420.6, 430.9, 386.1, 390.7, 406.1, 448, 481.1, 497.8, 499.3, 488.6, 444.6]
```

*đường 1: nhận msg/s · đường 2: ghi DB dòng/s*

### HPA bật (tối đa 4 pod)

```mermaid
xychart-beta
  title "HPA bật (tối đa 4 pod): số pod và độ trễ p95"
  x-axis ["15", "32", "48", "64", "81", "97", "113", "130", "146", "162", "179", "195", "211", "228", "244", "260", "277", "293", "310"]
  y-axis "pod / giây" 0 --> 11.5
  bar [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]
  line [10, 10, 10, 10, 10, 2.398, 1.704, 1.609, 0.968, 0.969, 1.021, 1.52, 1.579, 1.243, 0.943, 0.954, 0.957, 0.96, 0.972]
```

*cột 1: số pod Ready · đường 2: p95 (s)*

```mermaid
xychart-beta
  title "HPA bật (tối đa 4 pod): tốc độ nhận và ghi"
  x-axis ["15", "32", "48", "64", "81", "97", "113", "130", "146", "162", "179", "195", "211", "228", "244", "260", "277", "293", "310"]
  y-axis "msg/s" 0 --> 1.27e+03
  line [221, 388.8, 847, 963.7, 1014, 1013, 1013, 1013, 1014, 1014, 1014, 1014, 1014, 1012, 1009, 1009, 1012, 1012, 1013]
  line [126.1, 355.9, 874.6, 1083, 1108, 1016, 1017, 1016, 1006, 1011, 1019, 1012, 1013, 1014, 1016, 1009, 1013, 1014, 1011]
```

*đường 1: nhận msg/s · đường 2: ghi DB dòng/s*

### So sánh (trung bình nửa sau mỗi pha)

Histogram độ trễ có bucket lớn nhất 10 s, nên "≥ 10" nghĩa là hàng đợi tồn đọng ngày càng dài.

| Pha | Pod tối đa | Kỳ vọng msg/s | Ghi DB dòng/s | p95 (s) | p99 (s) | CPU tổng (core) | Độ trễ twin cuối pha (s) |
|---|---|---|---|---|---|---|---|
| HPA tắt (1 pod) | 1 | 1016.0 | 447.3 | ≥ 10 | ≥ 10 | 0.384 | 402.2 |
| HPA bật (tối đa 4 pod) | 4 | 1016.0 | 1013.2 | 1.112 | 2.057 | 0.803 | 859.3 |


## S3. Tự phục hồi khi pod bị xóa

Mỗi thành phần bị `kubectl delete pod` trong lúc hệ thống đang chạy. Không ai can thiệp thủ công: Deployment/StatefulSet tự tạo pod mới, probe quyết định khi nào pod nhận traffic.

- **Pod Ready**: từ lúc xóa tới khi pod thay thế qua readiness probe.
- **Dữ liệu gián đoạn**: có khoảng nào twin không nhận số đo mới lâu hơn 3 chu kỳ tick (đọc `lastDataAt` qua `GET /zones` mỗi giây).
- **Dữ liệu phục hồi sau**: từ lúc xóa tới khi kết thúc khoảng gián đoạn cuối cùng (0 = không gián đoạn).
- **Khoảng trống dài nhất**: thời gian dài nhất `lastDataAt` không tăng. Bình thường ≈ chu kỳ tick.
- **API twin khả dụng**: tỉ lệ `GET /zones` qua Ingress thành công, quan sát tới 75 s sau khi pod mới Ready.

| Thành phần | Pod Ready (s) | Dữ liệu gián đoạn | Dữ liệu phục hồi sau (s) | Khoảng trống dài nhất (s) | API twin khả dụng (%) |
|---|---|---|---|---|---|
| processor | 6.0 | có | 6.0 | 6.0 | 100.0 |
| twin-service | 6.1 | có | 63.1 | 33.5 | 93.8 |
| controller | 7.2 | không | 0.0 | 1.7 | 100.0 |
| simulator | 7.3 | có | 5.1 | 5.1 | 100.0 |
| mosquitto | 5.8 | có | 7.9 | 7.8 | 100.0 |
| kafka | 13.9 | có | 36.1 | 36.1 | 100.0 |

```mermaid
xychart-beta
  title "Thời gian phục hồi"
  x-axis ["processor", "twin-service", "controller", "simulator", "mosquitto", "kafka"]
  y-axis "giây" 0 --> 72.6
  bar [6, 6.1, 7.2, 7.3, 5.8, 13.9]
  line [6, 63.1, 0, 5.1, 7.9, 36.1]
```

*cột 1: pod Ready (s) · đường 2: dữ liệu phục hồi sau (s)*


## S4. Cập nhật phiên bản khi đang có traffic

4 luồng gọi `GET /zones` của twin-service qua Ingress liên tục, trong lúc `kubectl rollout restart` (giống deploy image mới). So sánh chiến lược **RollingUpdate** (maxSurge 1, maxUnavailable 0: pod mới Ready rồi mới tắt pod cũ) với **Recreate** (tắt pod cũ trước).

| Chiến lược | Thời gian rollout (s) | Request | Lỗi | Thành công (%) | Gián đoạn (s) | p50 (ms) | p99 (ms) |
|---|---|---|---|---|---|---|---|
| RollingUpdate | 7.0 | 1565 | 0 | 100.0 | 0.0 | 11.9 | 42.5 |
| Recreate | 61.0 | 5432 | 4150 | 23.6 | 59.4 | 10.0 | 37.7 |

```mermaid
xychart-beta
  title "RollingUpdate: request lỗi mỗi giây (0 = lúc bắt đầu rollout)"
  x-axis ["-9", "-8", "-7", "-6", "-5", "-4", "-3", "-2", "-1", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17"]
  y-axis "request" 0 --> 71.3
  bar [62, 54, 57, 61, 58, 60, 60, 57, 60, 59, 57, 54, 56, 57, 57, 60, 57, 61, 59, 57, 60, 55, 54, 60, 58, 56, 59]
  line [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
```

*cột 1: request/giây · đường 2: lỗi/giây*

```mermaid
xychart-beta
  title "Recreate: request lỗi mỗi giây (0 = lúc bắt đầu rollout)"
  x-axis ["-9", "-8", "-7", "-6", "-5", "-4", "-3", "-2", "-1", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32", "33", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46", "47", "48", "49", "50", "51", "52", "53", "54", "55", "56", "57", "58", "59", "60", "61", "62", "63", "64", "65", "66", "67", "68", "69", "70", "71"]
  y-axis "request" 0 --> 85.1
  bar [62, 58, 57, 57, 62, 57, 58, 60, 58, 56, 58, 63, 70, 66, 71, 69, 70, 72, 72, 68, 66, 69, 67, 69, 72, 68, 69, 69, 70, 71, 70, 70, 71, 70, 69, 71, 69, 66, 66, 73, 70, 69, 71, 70, 70, 70, 70, 72, 72, 68, 70, 69, 74, 69, 68, 72, 68, 74, 69, 72, 73, 70, 73, 68, 65, 72, 73, 69, 69, 67, 72, 62, 61, 59, 59, 60, 62, 64, 61, 61, 56]
  line [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 28, 70, 66, 71, 69, 70, 72, 72, 68, 66, 69, 67, 69, 72, 68, 69, 69, 70, 71, 70, 70, 71, 70, 69, 71, 69, 66, 66, 73, 70, 69, 71, 70, 70, 70, 70, 72, 72, 68, 70, 69, 74, 69, 68, 72, 68, 74, 69, 72, 73, 70, 73, 68, 65, 72, 73, 69, 69, 67, 72, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]
```

*cột 1: request/giây · đường 2: lỗi/giây*
