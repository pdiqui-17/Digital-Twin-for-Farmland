# Kiến trúc hệ thống Digital Twin for Farmland

Bộ tài liệu mô tả kiến trúc của dự án: từ mô hình nghiệp vụ, các service, luồng dữ liệu, tới hạ tầng Kubernetes,
bảo mật, quan sát và đánh giá thực nghiệm. Nội dung bám theo mã nguồn ở nhánh `main` và môi trường AKS ở nhánh `c/aks` (tháng 12/2026).

| # | Tài liệu | Nội dung chính |
|---|---|---|
| 1 | [Tổng quan](01-tong-quan.md) | Bài toán, phạm vi, sơ đồ tổng thể, công nghệ, phân vai |
| 2 | [Thành phần ứng dụng](02-thanh-phan-ung-dung.md) | 6 service, hợp đồng MQTT/Kafka, cơ sở dữ liệu |
| 3 | [Luồng dữ liệu và điều khiển](03-luong-du-lieu-va-dieu-khien.md) | Đường đi của một số đo, vòng điều khiển khép kín, cảnh báo |
| 4 | [Mô hình twin, mô phỏng và phân tích](04-mo-hinh-twin-va-phan-tich.md) | Mô hình vật lý của simulator, trạng thái twin, mô hình dự báo |
| 5 | [Hạ tầng Kubernetes](05-ha-tang-kubernetes.md) | 3 môi trường (k3d, k3s VM, AKS), Helm chart, workload, mạng, lưu trữ, co giãn pod và máy |
| 6 | [Bảo mật](06-bao-mat.md) | TLS, xác thực, ACL, quản lý secret, bề mặt tấn công |
| 7 | [Quan sát và CI/CD](07-quan-sat-va-cicd.md) | Metrics, Prometheus/Grafana, pipeline build và deploy |
| 8 | [Đánh giá thực nghiệm](08-danh-gia-thuc-nghiem.md) | 6 kịch bản (S1–S4 mức pod, S5–S6 mức máy) và kết quả đo |
| 9 | [Quyết định kiến trúc và hạn chế](09-quyet-dinh-va-han-che.md) | Vì sao chọn từng công nghệ, giới hạn hiện tại, hướng phát triển |
| 10 | [Hướng dẫn viết báo cáo](10-huong-dan-viet-bao-cao.md) | Dàn ý, nguồn từng chương, con số đã chốt, cách phát biểu, danh sách hình |

## Đọc nhanh

```mermaid
flowchart LR
    subgraph Field["Ruộng (mô phỏng)"]
        SIM[simulator<br/>cảm biến + van]
    end
    subgraph Cluster["Kubernetes cluster (namespace farm)"]
        MQ[(Mosquitto<br/>MQTT/TLS 8883)]
        PROC[processor]
        K[(Kafka)]
        DB[(TimescaleDB)]
        S3[(MinIO)]
        TWIN[twin-service]
        CTRL[controller]
        AN[analytics]
        CON[console<br/>nginx]
    end
    USER((Người vận hành))
    SIM -- số đo --> MQ --> PROC --> K
    K --> PROC
    PROC --> DB
    PROC --> S3
    K -- telemetry.clean --> TWIN
    MQ -- trạng thái van --> TWIN
    TWIN --> DB
    CTRL -- GET /zones --> TWIN
    CTRL -- /forecast --> AN
    CTRL -- lệnh van --> MQ --> SIM
    CTRL --> DB
    USER -- HTTPS + đăng nhập --> CON
    CON -. /api/twin .-> TWIN
    CON -. /api/analytics .-> AN
    CON -. /api/controller .-> CTRL
    CON -. /api/sim .-> SIM
```

- **Dữ liệu là mô phỏng.** Simulator thay cho cảm biến thật, có mô hình vật lý đất và thời tiết thật từ Open-Meteo.
- **Twin** (twin-service) giữ trạng thái hiện tại của từng khu và đẩy realtime qua SSE.
- **Vòng khép kín:** controller đọc twin, tự mở/đóng van, nhận xác nhận từ thiết bị, phát cảnh báo.
- **Hạ tầng:** toàn bộ chạy trên Kubernetes (k3d trên máy, k3s trên VM Azure, AKS nhiều node có Cluster Autoscaler),
  dựng bằng một lệnh `deploy.sh local|cloud|aks` với cùng Helm chart.

## Tài liệu liên quan

- API chi tiết: [docs/api.md](../api.md)
- Triển khai và vận hành: [deploy/README.md](../../deploy/README.md)
- Kịch bản thực nghiệm: [load-test/README.md](../../load-test/README.md)
- Phân công và kế hoạch: [docs/project_assigning.md](../project_assigning.md)
