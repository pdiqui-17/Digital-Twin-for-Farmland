# 4. Mô hình twin, mô phỏng và phân tích

## 4.1. Simulator: mô hình vật lý của ruộng

Simulator thay cho thiết bị thật. Mỗi tick (5 s thật trên cloud) nó tiến mô hình vật lý thêm 5 phút giờ ruộng.

**Đất hai lớp:** lớp mặt và lớp rễ. Cảm biến độ ẩm đo **lớp rễ**. Mỗi khu có một loại đất:

| Đất | Sức chứa ẩm (%) | Ẩm tối thiểu (%) | Thấm xuống/giờ | Hệ số bốc hơi | Thoát nước/giờ |
|---|---|---|---|---|---|
| Cát (zone-B) | 74 | 6 | 0,85 | 1,35 | 0,45 |
| Thịt (zone-A, C) | 82 | 10 | 0,60 | 1,0 | 0,25 |
| Sét (zone-D) | 88 | 14 | 0,38 | 0,78 | 0,12 |

**Cân bằng nước mỗi bước:**

- **Mất nước (bốc thoát hơi)** ∝ nhiệt độ × độ khô không khí ((100 − RH)/60)^1,15 × bức xạ × hệ số cây trồng Kc ×
  hệ số đất × √(tỉ lệ nước còn lại). Chế độ hạn hán nhân thêm 3,2.
- **Thêm nước:** mưa (mm/h × 2,1) và tưới (lưu lượng van / 25 × 16,5 %/h).
- **Trao đổi giữa hai lớp:** thấm từ mặt xuống rễ (nhanh gấp 2,4 lần khi đang tưới), thoát nước khi vượt sức chứa.

**Thời tiết:** dữ liệu lịch sử theo giờ từ Open-Meteo Archive (Lâm Đồng, 11,94°N 108,46°E), lặp lại và nội suy theo phút.
Không lấy được thì dùng đường cong ngày-đêm tổng hợp của Đà Lạt. Hạn hán: +6,5 °C, độ ẩm không khí −25 %, không mưa.

**Lỗi cảm biến có thể tiêm** (để thử khả năng phát hiện):

| Chế độ | Hiệu ứng |
|---|---|
| `dropout` | Không gửi bản tin |
| `stuck` | Giá trị đứng yên |
| `out_of_range` | Giá trị vô lý (ví dụ độ ẩm 132,5 %) |
| `drift` | Lệch dần mỗi tick |

Ngoài ra có nhiễu Gauss, 5 % bản tin dùng đơn vị khác (°F, klux, tỉ lệ) để thử chuẩn hóa đơn vị, và lỗi ngẫu nhiên theo
`SIMULATOR_RANDOM_FAULT_RATE`. **Cảm biến ảo** (`SIMULATOR_VIRTUAL_SENSORS_PER_ZONE`) nhân bản thêm cảm biến để tạo tải.

**Ground truth:** simulator xuất độ ẩm thật của mô hình (`simulator_zone_soil_moisture_percent`, và qua
`/simulation/state`). Console so sánh giá trị này với số đo của twin để tính sai số twin (MAE).

## 4.2. Twin-service: trạng thái của một khu

`ZoneState` (định nghĩa ở `packages/shared/src/twin.ts`) là "bản sao số" của một khu:

| Trường | Nội dung |
|---|---|
| `zoneId`, `farmId` | Định danh |
| `status` | `ok`, `dry`, `critical`, `unknown` |
| `updatedAt`, `lastDataAt` | Lần cập nhật trạng thái, lần nhận số đo gần nhất |
| `sensors` | Số đo mới nhất của từng cảm biến: giá trị, đơn vị, `ts`, `quality` |
| `metrics` | `soilMoisture`, `airTemperature`, `airHumidity`, `lightIntensity` (có thể null) |
| `derived` | `waterStress` (0..1), `fungalRisk` (0..1) |
| `faultySensors` | Danh sách cảm biến đang lỗi |
| `valve` | `state` (`open`, `closed`, `unknown`), `ts`, `lastCommandId` |
| `thresholds` | Ngưỡng của khu, suy ra từ mức tối ưu trong danh mục (bảng dưới) |

| Ngưỡng | Công thức | Khu A (tối ưu 45–70 %) |
|---|---|---|
| `dryBelow` | optimalLow | 45 % |
| `criticalBelow` | optimalLow − 10 | 35 % |
| `wiltingPoint` | optimalLow − 20 | 25 % |
| `fieldCapacity` | min(100, optimalHigh + 10) | 80 % |
| `staleAfterSec` | 300 s thật | 300 s |

**Cách tính:**

- **metrics:** trung bình theo loại của các cảm biến có chất lượng tốt (`ok`, `noisy_smoothed`) và còn "tươi"
  (không cũ quá `staleAfterSec`).
- **status:** không có độ ẩm → `unknown`; dưới `criticalBelow` → `critical`; dưới `dryBelow` → `dry`; còn lại `ok`.
- **waterStress** = (optimalLow − độ ẩm) / (optimalLow − wiltingPoint), kẹp trong [0, 1].
- **fungalRisk:** tích lũy số phút giờ ruộng có điều kiện thuận lợi cho nấm (RH ≥ 85 %, 15–28 °C), giảm gấp đôi khi
  điều kiện không thuận lợi, tối đa 720 phút; nguy cơ = tích lũy / 360.
- **faultySensors:** cảm biến còn tươi nhưng chất lượng mới nhất là `out_of_range`, `stuck` hoặc `missing_signal`.
- **Loại bỏ** số đo đến từ tương lai (> 5 phút), trùng lặp, đến sai thứ tự, hoặc thuộc khu không có trong danh mục.
- Mỗi 30 s quét lại độ "tươi" để phát hiện khu mất dữ liệu ngay cả khi không có bản tin mới.

Mỗi lần trạng thái đổi: ghi `twin_state` và phát sự kiện SSE cho mọi client đang mở `/stream`.

## 4.3. Analytics: dự báo và what-if

**Mô hình cân bằng nước theo giờ:**

```
m(t+1) = m(t) + Δt · ( − [a + b·T + c·VPD + d·VPD·L/10000] + g_tưới·van_mở + g_mưa·mưa )
```

- VPD (độ thiếu hụt áp suất hơi) tính theo công thức Tetens từ nhiệt độ T và độ ẩm không khí; L là ánh sáng.
- Kết quả kẹp trong [0, sức chứa ẩm].

**Hiệu chỉnh** (`POST /model/calibrate`): bình phương tối thiểu trên Δm giữa các mẫu liên tiếp, ràng buộc hệ số không âm,
bỏ khoảng trống > 3 giờ. Dữ liệu huấn luyện xuất từ DB bằng `npm run export-samples`. Hệ số lưu theo khu vào file trên
PVC, nên không mất khi pod khởi động lại.

**Dự báo** (`POST /forecast`): mô phỏng từng giờ với thời tiết dự báo của Open-Meteo (cache 30 phút), hoặc giá trị
được gửi kèm. Trả `calibrated: false` khi chưa hiệu chỉnh để bên gọi biết không nên tin.

**What-if** (`POST /whatif`): chạy cùng mô hình cho tối đa 10 lịch tưới, tính độ ẩm thấp nhất, số giờ dưới mức tối ưu,
số giờ dưới điểm héo, số giờ căng thẳng, tổng giờ tưới. Lịch tốt nhất xếp theo: ít giờ dưới điểm héo → ít căng thẳng →
ít giờ dưới tối ưu → độ ẩm thấp nhất cao hơn → ít nước hơn.

**Đánh giá mô hình:** `npm run eval` chạy backtest train/test, so sánh với hai baseline (giữ nguyên, ngoại suy tuyến tính),
báo MAE/RMSE.

## 4.4. Thời gian mô phỏng

| Biến | Cloud, AKS | Local |
|---|---|---|
| `SIMULATOR_TICK_INTERVAL_MS` | 5000 | 1000 |
| `SIMULATOR_PHYSICS_MINUTES_PER_TICK` | 5 | 5 |
| Hệ số tăng tốc | 60× | 300× |

Cùng số cảm biến, tick 1 s cho tải gấp 5 lần tick 5 s (mỗi cảm biến một bản tin mỗi tick). Kịch bản S5 vì vậy đặt tải theo
msg/s và tự quy ra số cảm biến ảo theo tick của cluster.

Hai biến này nằm trong **ConfigMap dùng chung** (`farm-twin-config`), nên simulator, twin-service và controller luôn
tính cùng một hệ số. `ts` trong bản tin luôn là giờ thật; chỉ mô hình vật lý và các tham số "giờ ruộng" bị tăng tốc.
