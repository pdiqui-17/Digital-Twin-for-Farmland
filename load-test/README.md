# Thực nghiệm: chứng minh lợi ích của Kubernetes bằng số liệu

Bốn kịch bản chạy trên cluster thật (k3d hoặc cloud), tự đo bằng Prometheus và gọi API qua Ingress, rồi sinh báo cáo
Markdown có bảng và biểu đồ. Phân tích kết quả: [docs/architecture/08-danh-gia-thuc-nghiem.md](../docs/architecture/08-danh-gia-thuc-nghiem.md).

| Kịch bản | Làm gì | Chứng minh |
|---|---|---|
| **S1** Tăng tải theo bậc | Tăng cảm biến ảo của simulator theo bậc (mặc định 16 → 116 → 416 → 1016 cảm biến), giữ **1 pod** processor | Năng lực của một pod: throughput, độ trễ end-to-end p50/p95/p99, CPU theo tải. Làm mốc cho S2 |
| **S2** Autoscaling | Cùng tải cao, pha 1 khóa HPA ở 1 pod, pha 2 cho HPA tối đa 4 pod | **Co giãn tự động**: số pod tăng theo CPU, độ trễ giảm, theo kịp tải mà không ai can thiệp |
| **S3** Tự phục hồi | Xóa pod của processor, twin-service, controller, simulator, mosquitto, kafka khi hệ thống đang chạy | **Tự phục hồi**: thời gian pod mới Ready, thời gian dữ liệu chảy lại, API twin vẫn phục vụ khi thành phần khác chết (cô lập lỗi) |
| **S4** Cập nhật không gián đoạn | Bắn request liên tục vào twin-service trong lúc `rollout restart`; so RollingUpdate với Recreate | **Zero-downtime deploy**: RollingUpdate không mất request, Recreate có khoảng gián đoạn |
| **S5** Co giãn máy *(AKS)* | Pod processor cỡ lớn (request = limit 600m) + tải ~2000 msg/s: HPA đòi 4 pod, node cũ hết chỗ | **Cluster Autoscaler**: pod Pending → thêm VM → pod chạy → hết tải thì thu hồi VM |
| **S6** Node rời cluster *(nhiều node)* | Đưa node chạy `kafka-0` ra: `drain` (bảo trì) rồi `stop` (VM tắt đột ngột qua `az vmss stop --skip-shutdown`) | **Chịu lỗi mức máy**: thành phần chuyển sang node khác, ổ Azure Disk gắn lại, API và dữ liệu gián đoạn bao lâu |

S5, S6 không nằm trong `all`; chạy riêng trên AKS (S6 trước, vì S5 bơm tải làm twin tồn đọng):

```bash
python load-test/run.py --context farm-aks --twin-url https://<ip>.sslip.io --yes --out load-test/results/aks s6
python load-test/run.py --context farm-aks --twin-url https://<ip>.sslip.io --yes --out load-test/results/aks s5
```

S6 `stop` cần `az login` (tắt/bật VM của VM Scale Set). Kubernetes không tự tạo lại pod StatefulSet khi node mất liên lạc
(không chắc node cũ đã tắt, hai bản cùng ghi một ổ sẽ hỏng dữ liệu), nên sau `--s6-oos-after` giây NotReady script gắn
taint `node.kubernetes.io/out-of-service` như người vận hành xác nhận node đã chết. Kết thúc: gỡ taint, bật lại VM.

## Yêu cầu

- Python 3.9+ (chỉ thư viện chuẩn; có `certifi` thì dùng bộ CA của nó cho HTTPS, cần trên Windows với chứng chỉ Let's Encrypt mới), `kubectl` trỏ tới cluster đã deploy bằng `deploy/scripts/deploy.sh`.
- Đã cài monitoring (kube-prometheus-stack). Script tự `port-forward` Prometheus.
- metrics-server (k3s có sẵn) để HPA đọc CPU.

## Chạy

Từ gốc repo, trong Git Bash hoặc Linux:

```bash
# k3d local: --twin-url là cổng HTTP mà k3d map vào Traefik (8080 hoặc 8088)
python load-test/run.py --context k3d-farm --twin-url http://127.0.0.1:8088 all

# Một kịch bản
python load-test/run.py --context k3d-farm --twin-url http://127.0.0.1:8088 s3

# Cloud: phải thêm --yes (kịch bản xóa pod, đổi tải). Không chạy trong giờ demo.
python load-test/run.py --context farm-cloud --twin-url https://20.194.24.143.sslip.io --yes all

# Sinh lại báo cáo từ CSV có sẵn
python load-test/run.py report load-test/results/<thư-mục>
```

`all` mất khoảng 35–45 phút với tham số mặc định. Kết quả nằm ở `load-test/results/<context>-<thời gian>/`:

| File | Nội dung |
|---|---|
| `REPORT.md` | Báo cáo: bảng, biểu đồ Mermaid (hiển thị trên GitHub / VS Code), nhận xét |
| `s1_step_load.csv` | Mỗi bậc tải: kỳ vọng và thực tế msg/s, p50/p95/p99, CPU, RAM |
| `s2_hpa.csv` | Mỗi 15 s của mỗi pha: số pod, throughput, độ trễ, CPU |
| `s3_failover.csv` | Mỗi thành phần: thời gian Ready, thời gian dữ liệu chảy lại, khoảng trống dữ liệu, độ khả dụng API |
| `s4_rolling_update.csv`, `s4_timeline.csv` | Mỗi chiến lược: số request lỗi, thời gian gián đoạn; số request/lỗi từng giây |
| `meta.json` | Cluster, node, tham số, thời gian |

## Tham số

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `--steps` | `0,25,100,250` | S1: cảm biến ảo mỗi zone ở từng bậc (tổng = 4 × (4 + n)) |
| `--warmup`, `--window` | 45, 90 | S1: giây chờ ổn định, giây đo ở mỗi bậc |
| `--hpa-virtual` | 250 | S2: tải (cảm biến ảo mỗi zone) |
| `--hpa-duration` | 300 | S2: giây mỗi pha |
| `--hpa-cpu-limit` | `400m` | S2: CPU limit tạm cho processor (xem bên dưới). `''` để giữ nguyên |
| `--targets` | `processor,twin-service,controller,simulator,mosquitto,kafka` | S3: thứ tự xóa pod |
| `--ca-rate`, `--ca-cpu`, `--ca-load` | 2000, `600m`, 900 | S5: tải msg/s (script quy ra cảm biến ảo theo tick của cluster), request = limit CPU tạm của processor, giây giữ tải |
| `--ca-scaledown-timeout` | 1500 | S5: giây tối đa chờ Cluster Autoscaler thu hồi node |
| `--s6-modes`, `--s6-node` | `drain,stop`, node chạy `kafka-0` | S6: cách đưa node ra, node nào |
| `--s6-timeout`, `--s6-oos-after` | 1500, 120 | S6: giây tối đa chờ phục hồi; giây NotReady trước khi taint out-of-service (`-1` = không) |

**Vì sao S2 đặt CPU limit tạm?** Máy chạy thử có nhiều nhân, một pod Node.js không bị giới hạn CPU có thể xử lý hết tải
mà simulator tạo ra, nên không thấy được lợi ích của việc thêm pod. Limit 400m (khoảng 2/3 lượng CPU mà 1 pod cần ở tải 1016 msg/s, xem S1) mô phỏng pod nhỏ (như trên VM cloud nhiều
service dùng chung) để một pod bão hòa được nhưng vẫn trả lời health check. Limit quá thấp (200m) làm pod không qua được probe và bị loại khỏi dịch vụ. Giữa hai pha, script xả hết bản tin còn tồn trong Kafka và đưa về đúng 1 pod để pha 2 bắt đầu sạch. Limit chỉ áp trong S2 và được gỡ khi xong.

## Script làm gì với cluster

Mọi thay đổi đều được **khôi phục khi kết thúc** (kể cả khi lỗi hay Ctrl+C), trong khối `try/finally`:

| Thay đổi | Khôi phục |
|---|---|
| `kubectl set env deploy/simulator SIMULATOR_VIRTUAL_SENSORS_PER_ZONE=…` | Đặt lại giá trị cũ |
| Tạo/patch HPA `processor` (min/max) | Xóa HPA tạm (k3d) hoặc trả min/max gốc (cloud) |
| CPU limit processor (S2) | Trả giá trị gốc |
| Strategy của twin-service (S4) | Trả giá trị gốc |
| `kubectl delete pod` (S3) | Kubernetes tự tạo lại (đó chính là điều cần đo) |

Các thay đổi bằng `kubectl` lệch khỏi Helm (drift) nhưng đã được trả lại; lần `deploy.sh` kế tiếp cũng đưa mọi thứ về đúng chart.

## Cách đo

- **Throughput, độ trễ:** `processor_mqtt_messages_received_total`, `processor_db_rows_inserted_total`,
  histogram `processor_pipeline_end_to_end_latency_seconds` (từ `ts` của cảm biến tới lúc ghi DB).
- **CPU/RAM:** `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes` (cAdvisor qua Prometheus).
- **Số pod:** `kubectl get deploy` (desired / ready).
- **Dữ liệu chảy lại (S3):** gọi `GET /zones` qua Ingress mỗi giây, xem `lastDataAt` có tăng không. Không so đồng hồ máy
  với đồng hồ cluster nên không bị lệch giờ.
- **Gián đoạn (S4):** 4 luồng gọi `GET /zones` liên tục qua Ingress, ghi mã trả về và độ trễ từng request.

## Giới hạn của phép đo

- k3d chạy trên một laptop: số tuyệt đối phụ thuộc máy; nên so sánh **tương đối** (1 pod vs 4 pod, RollingUpdate vs Recreate).
  Số liệu cho báo cáo nên lấy thêm một lần trên cloud.
- Độ trễ nền ~1 s là do processor gom lô ghi DB mỗi 1 s (`PROCESSOR_FLUSH_INTERVAL_MS`), không phải do mạng.
- Simulator cũng là một tiến trình Node.js: tải quá cao thì chính simulator thành nút thắt (xem cột `ingest_msg_s` so với kỳ vọng).
- **twin-service là nút thắt ở tải cao.** Nó chỉ có 1 replica (SSE) và xử lý được khoảng 300 msg/s, trong khi S1/S2
  bơm tới ~1000 msg/s. Bản tin dồn lại trong topic `telemetry.clean`, nên sau S2 twin có thể tụt hậu hàng chục phút
  (cột "Độ trễ twin", metric `twin_ingest_lag_seconds`). Vì vậy `all` chạy **S3, S4 trước rồi mới S1, S2**, và S3 tự chờ
  độ trễ twin < 5 s trước mỗi lần xóa pod.
- Muốn twin theo kịp ngay sau S2 trên cluster thử nghiệm (bỏ bản tin tồn đọng của cảm biến ảo):

  ```bash
  export MSYS_NO_PATHCONV=1   # Git Bash
  kubectl -n farm scale deploy/twin-service --replicas=0
  # đợi group rỗng (State: Empty), khoảng 30 s
  kubectl -n farm exec kafka-0 -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
    --group twin-service --describe --state
  kubectl -n farm exec kafka-0 -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
    --group twin-service --topic telemetry.clean --reset-offsets --to-latest --execute
  kubectl -n farm scale deploy/twin-service --replicas=1
  ```
