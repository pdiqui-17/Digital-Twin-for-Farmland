# Hướng dẫn làm Console Page (giao cho Role B)

Console là trang web để **xem trạng thái twin trực tiếp** và **điều khiển kịch bản demo** bằng nút bấm thay cho `curl`.
Phân công:

| Ai | Làm gì |
|---|---|
| **B** | Giao diện trong `services/console/` (tài liệu này) |
| **C** | Dockerfile (nginx), proxy `/api/*`, Helm, Ingress, đăng nhập, CI. B **không** cần đụng tới |
| **A** | Không phải sửa gì; trang gọi API của simulator (mục 4.2) |

Nguyên tắc quan trọng nhất: **trang chỉ gọi API bằng đường dẫn tương đối `/api/...`**. Không hard-code `localhost:3010`, không thêm CORS vào service nào. Lý do ở mục 2.

---

## 1. Trang cần có gì

Ưu tiên theo thứ tự; làm xong mức **Bắt buộc** là đủ cho video demo.

### Bắt buộc
1. **Lưới 4 zone** (nhận trực tiếp qua SSE, mục 4.1):
   - Độ ẩm đất (`metrics.soilMoisture`), nhiệt độ, độ ẩm không khí, ánh sáng
   - `status` đổi màu thẻ: `ok` xanh, `dry` vàng, `critical` đỏ, `unknown` xám
   - `derived.waterStress`, `derived.fungalRisk` (0..1, hiển thị dạng thanh hoặc %)
   - Trạng thái van (`valve.state`: open/closed/unknown) và thời điểm đổi
   - Cảm biến lỗi (`faultySensors`) hiện dạng nhãn cảnh báo
   - Thời điểm dữ liệu mới nhất (`lastDataAt`); chỉ báo kết nối SSE còn sống hay đã mất
2. **Bảng điều khiển kịch bản** (simulator, mục 4.2):
   - Công tắc **Hạn hán** bật/tắt; trạng thái ban đầu đọc từ `GET /simulation/state`
   - **Tiêm lỗi cảm biến**: chọn sensor + chế độ (`dropout`, `stuck`, `out_of_range`, `drift`), nút **Xóa mọi lỗi**
   - **Van thủ công** từng zone: Mở (kèm số giây) / Đóng
   - Hiện thời tiết hiện tại (`weather`) và danh sách lỗi đang tiêm (`activeFaults`)
3. **What-if** (analytics, mục 4.3): chọn zone, nhập 2 lịch tưới, vẽ 2 đường độ ẩm trên một biểu đồ, hiện bảng chỉ số và lịch tốt nhất (`best`).

### Nên có
4. **Biểu đồ lịch sử** một zone (`/zones/:id/history`), chọn `metric`.
5. **Dự báo** độ ẩm của zone đang chọn (`/forecast`), vẽ nối tiếp lịch sử.
6. Thông báo lỗi rõ ràng khi API trả 4xx/5xx (không im lặng).

### Tùy chọn (cần B thêm API vào controller, mục 4.4)
7. Danh sách cảnh báo đang mở/gần đây và lịch sử lệnh van.

---

## 2. Cách trang gọi API (hợp đồng với C)

Khi chạy trên cluster, trình duyệt chỉ thấy **một origin** (vd. `https://console.<ip>.sslip.io`). C cấu hình nginx chuyển tiếp:

| Trang gọi | nginx chuyển tới | Ví dụ |
|---|---|---|
| `/api/twin/*` | `twin-service:3010/*` | `/api/twin/zones` → `/zones` |
| `/api/sim/*` | `simulator:3001/*` | `/api/sim/simulation/state` → `/simulation/state` |
| `/api/analytics/*` | `analytics:3012/*` | `/api/analytics/whatif` → `/whatif` |
| `/api/controller/*` | `controller:3011/*` | chỉ khi làm mục 4.4 |

Tiền tố `/api/<tên>` bị bỏ trước khi tới service. Vì cùng origin nên **không cần CORS**, simulator/analytics vẫn không lộ ra Internet,
và chỉ một chỗ đặt đăng nhập (basicAuth của Traefik; trình duyệt tự gửi lại thông tin đăng nhập, kể cả cho SSE).

Gợi ý gom vào một file:

```ts
// src/api.ts
const BASE = { twin: "/api/twin", sim: "/api/sim", analytics: "/api/analytics" } as const;

async function call<T>(svc: keyof typeof BASE, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE[svc] + path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${svc} ${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export const api = {
  zones: () => call<ZoneState[]>("twin", "/zones"),
  history: (zoneId: string, metric = "soil_moisture", limit = 500) =>
    call<{ points: unknown[] }>("twin", `/zones/${zoneId}/history?metric=${metric}&limit=${limit}`),
  simState: () => call<SimState>("sim", "/simulation/state"),
  setDrought: (on: boolean) => call("sim", "/simulation/scenario", { droughtMode: on }),
  injectFault: (sensorId: string, mode: FaultMode) => call("sim", "/simulation/faults", { sensorId, mode }),
  clearFaults: () => call("sim", "/simulation/faults", { clearAll: true }),
  valve: (zoneId: string, action: "open" | "close", durationSec?: number) =>
    call("sim", "/simulation/valve", { zoneId, action, durationSec }),
  whatif: (body: WhatIfBody) => call<WhatIfResult>("analytics", "/whatif", body),
  forecast: (body: ForecastBody) => call<{ calibrated: boolean; points: { hour: number; moisture: number }[] }>("analytics", "/forecast", body),
};

export const openStream = () => new EventSource("/api/twin/stream");
```

Kiểu `ZoneState` lấy thẳng từ `@digital-twin/shared` (đã có trong monorepo) để khớp với twin-service.

---

## 3. Công nghệ và cấu trúc thư mục

Khuyến nghị: **Vite + TypeScript**. React hoặc TS thuần đều được, B chọn. Biểu đồ dùng thư viện nhẹ (Chart.js hoặc uPlot).
Không cần server Node: đầu ra là file tĩnh.

```
services/console/
├── package.json        # name: "@digital-twin/console"
├── tsconfig.json
├── vite.config.ts
├── index.html
└── src/
    ├── main.ts(x)
    ├── api.ts
    └── ...
```

Yêu cầu để C đóng gói được (Dockerfile do C viết, build trong Docker):

- `npm run build` (chạy trong `services/console`) tạo ra **`dist/`** chứa `index.html` + assets. Không commit `dist/` (đã bị `.gitignore`/`.dockerignore`).
- Có script `typecheck` (`tsc --noEmit`). Nếu có test thì script `test`. CI gọi `npm run typecheck` / `npm test` cho mọi workspace.
- `services/*` là npm workspace: thêm dependency bằng `npm install <pkg> -w @digital-twin/console` **ở gốc repo** và **commit `package-lock.json`** (CI chạy `npm ci`, thiếu lock sẽ lỗi).
- Asset dùng đường dẫn tương đối gốc (mặc định của Vite, `base: "/"`), trang phục vụ tại `/`.

---

## 4. API dùng cho trang

Chi tiết đầy đủ: [docs/api.md](api.md). Dưới đây là phần trang cần.

### 4.1. Twin Service → `/api/twin`

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/zones` | Mảng `ZoneState` (cấu trúc ở `docs/api.md` mục 1). Gọi một lần lúc tải trang |
| GET | `/zones/:id/history?metric=soil_moisture&from=ISO&to=ISO&limit=500` | `metric`: `soil_moisture`, `air_temperature`, `air_humidity`, `light_intensity`. `limit` tối đa 5000 |
| GET | `/stream` (hoặc `?zone=zone-A`) | **SSE**. Event tên `zone`, `data` là một `ZoneState`. Heartbeat mỗi 15 s |

```ts
const es = openStream();
es.addEventListener("zone", (e) => {
  const z: ZoneState = JSON.parse((e as MessageEvent).data);
  zones.set(z.zoneId, z);   // thay cả object, render lại thẻ zone đó
});
es.onerror = () => showDisconnected();   // EventSource tự kết nối lại, chỉ cần hiện trạng thái
```

Lưu ý: SSE chỉ đẩy khi zone **thay đổi**, nên lúc tải trang vẫn phải gọi `GET /zones` để có dữ liệu ban đầu.

### 4.2. Simulator → `/api/sim`

| Method | Path | Body | Ghi chú |
|---|---|---|---|
| GET | `/simulation/state` | | `{farmId, droughtMode, mqttConnected, totalSensors, activeFaults, weather, zones[]}`. Đây là trạng thái "thế giới thật" (khác twin) |
| POST | `/simulation/scenario` | `{droughtMode?: boolean, randomFaultRate?: 0..0.5}` | Bật/tắt hạn hán |
| POST | `/simulation/faults` | `{sensorId, mode}` hoặc `{clearAll: true}` | `mode`: `none`, `dropout`, `stuck`, `out_of_range`, `drift`. Sai `sensorId` trả 404 |
| POST | `/simulation/valve` | `{zoneId, action: "open" \| "close", durationSec?}` | Mở/đóng van trực tiếp ở "thiết bị" |

Tên sensor mặc định: `s-<A..D>-moisture`, `s-<A..D>-temp`, `s-<A..D>-humidity`, `s-<A..D>-light` (vd. `s-A-moisture`).
Nên lấy danh sách từ khóa của `ZoneState.sensors` thay vì hard-code.

Van thủ công đi thẳng tới simulator, không qua controller. Khi `AUTO_IRRIGATION=1` controller vẫn có thể đóng/mở van theo luật của nó; ghi chú điều này trên giao diện để người xem demo không bất ngờ.

### 4.3. Analytics → `/api/analytics`

| Method | Path | Body | Trả về |
|---|---|---|---|
| POST | `/whatif` | `{zoneId, moisture, horizonHours?=24 (1..72), schedules: [{name, windows: [{startHour, durationHours}]}]}` (1..10 lịch) | `{scenarios: [{name, trajectory: [{hour, moisture}], minMoisture, finalMoisture, hoursBelowOptimal, hoursBelowWiltingPoint, stressHours, irrigationHours}], best}` |
| POST | `/forecast` | `{zoneId, moisture, horizonHours?=6 (1..48), irrigation?: [{startHour, durationHours}]}` | `{calibrated, points: [{hour, moisture}]}` |
| GET | `/model` | | Hệ số mô hình, kết quả fit theo zone |

- `moisture` lấy từ `ZoneState.metrics.soilMoisture` hiện tại của zone. Có thể gửi thêm `optimalMin`/`optimalMax` từ `thresholds.optimalLow/High`.
- `hour`, `startHour` là **giờ ruộng** (giờ mô phỏng), không phải giờ thật. Ghi rõ trên trục biểu đồ.
- `calibrated: false` nghĩa là chưa calibrate, dự báo không đáng tin: hiện nhãn cảnh báo.
- Analytics gọi Open-Meteo; lỗi nguồn thời tiết trả **502** `weather_unavailable`, cần hiện thông báo.

Ví dụ body what-if:

```json
{
  "zoneId": "zone-A", "moisture": 48, "horizonHours": 24,
  "schedules": [
    { "name": "Không tưới", "windows": [] },
    { "name": "Tưới 6h sáng 1 giờ", "windows": [{ "startHour": 6, "durationHours": 1 }] }
  ]
}
```

### 4.4. (Tùy chọn) Cảnh báo và lệnh → `/api/controller`

Controller hiện **chỉ có** `/healthz`, `/readyz`, `/metrics`; chưa có API đọc cảnh báo. Nếu muốn mục 7, B (chủ controller) thêm:

| Method | Path | Gợi ý |
|---|---|---|
| GET | `/alerts?status=open&limit=50` | Đọc bảng `alerts` (controller là service duy nhất được ghi bảng này) |
| GET | `/commands?zoneId=&limit=50` | Đọc bảng `commands` |

Thêm xong thì báo C để bật đường proxy `/api/controller`. Không làm mục này thì Grafana vẫn hiển thị cảnh báo từ DB.

---

## 5. Chạy khi phát triển

Dùng proxy của Vite để **giữ nguyên đường dẫn `/api/...`** giống khi chạy trên cluster:

```ts
// services/console/vite.config.ts
import { defineConfig } from "vite";

// Cách A: trỏ vào cluster k3d (deploy/scripts/deploy.sh local). Cổng = HTTP_PORT lúc tạo cluster (8080 hoặc 8088).
const K3D = process.env.K3D_PORT ?? "8080";
const target = (host: string) => ({
  target: `http://${host}.localhost:${K3D}`,
  changeOrigin: true,                       // gửi đúng Host để Ingress Traefik định tuyến
  rewrite: (p: string) => p.replace(/^\/api\/[^/]+/, ""),
});

export default defineConfig({
  server: {
    proxy: {
      "/api/twin": target("twin"),
      "/api/sim": target("sim"),
      "/api/analytics": target("analytics"),
    },
  },
});
```

Cách B: không dùng k3d, chạy service trực tiếp (`npm run infra:up`, `npm run dev:simulator`, `dev:twin`, `dev:analytics`...).
Khi đó đổi `target` thành `http://localhost:3010` (twin), `http://localhost:3001` (sim), `http://localhost:3012` (analytics).

```bash
cd services/console
npm run dev            # http://localhost:5173
K3D_PORT=8088 npm run dev   # nếu cluster k3d map cổng 8088
```

Ingress local hiện có `twin.localhost`, `sim.localhost`, `analytics.localhost`. Controller không có Ingress local; khi làm mục 4.4 thì dùng
`kubectl -n farm port-forward deploy/controller 3011` và trỏ proxy tới `http://localhost:3011`.

---

## 6. Kiểm tra trước khi bàn giao (Definition of Done)

- [ ] `npm ci && npm run typecheck && npm test` ở gốc repo vẫn qua
- [ ] `npm run build -w @digital-twin/console` tạo `services/console/dist/index.html`
- [ ] `grep -rn "localhost" services/console/src` không còn kết quả (chỉ được có trong `vite.config.ts`)
- [ ] Kịch bản demo chạy được hoàn toàn bằng giao diện, không cần terminal:
  1. Mở trang, 4 zone hiển thị, số liệu tự cập nhật
  2. Bật **Hạn hán**: độ ẩm giảm, thẻ chuyển `dry` → `critical`
  3. Controller tự mở van: thẻ hiện van `open`, độ ẩm phục hồi
  4. Tiêm `stuck` cho `s-A-moisture`: zone A hiện cảm biến lỗi; **Xóa mọi lỗi** thì hết
  5. What-if 2 lịch tưới: biểu đồ 2 đường, hiện lịch tốt nhất
- [ ] Tắt một service (vd. `kubectl -n farm scale deploy/analytics --replicas=0`): trang hiện lỗi rõ ràng, phần còn lại vẫn chạy
- [ ] Mở PR từ nhánh `b/console`, nhờ C review phần build

Sau khi merge, C nối vào Dockerfile + Helm + CI; trang sẽ có ở `http://console.localhost:<cổng>` (k3d) và `https://console.<ip>.sslip.io` (cloud, có đăng nhập).
