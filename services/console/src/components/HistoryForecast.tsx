import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import { useData } from "../data";
import { LineChart } from "./charts";
import { Card, Chip, Empty, ErrorNote, Segmented } from "./ui";
import { SENSOR_TYPE_LABEL, ZONES, isUsable, sinceIso, zoneShort } from "../lib/format";
import type { ForecastResult, HistoryPoint, SensorType } from "../types";
import { loadWeatherProfile } from "../lib/weatherProfile";
import { ModelScopeNote } from "./ModelScopeNote";

const METRICS: SensorType[] = ["soil_moisture", "air_temperature", "air_humidity", "light_intensity"];
const UNIT: Record<SensorType, string> = { soil_moisture: "%", air_temperature: "°C", air_humidity: "%", light_intensity: "lx" };

/** Lịch sử 1 chỉ số của 1 khu trong khoảng đã chọn + dự báo độ ẩm đất (POST /forecast). */
export function HistoryForecast() {
  const { zones, rangeMin, ctrlStatus } = useData();
  const [zoneId, setZoneId] = useState("zone-A");
  const [metric, setMetric] = useState<SensorType>("soil_moisture");
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [horizon, setHorizon] = useState(6);
  const [fc, setFc] = useState<(ForecastResult & { at: number; m0: number }) | null>(null);
  const [fcError, setFcError] = useState<string | null>(null);
  const z = zones[zoneId];

  useEffect(() => {
    let alive = true;
    const load = () => api.history(zoneId, metric, sinceIso(rangeMin), 5000)
      .then((p) => { if (alive) { setPoints(p); setError(null); } })
      .catch((e) => alive && setError(errorText(e)));
    void load();
    const t = setInterval(load, 10_000);
    return () => { alive = false; clearInterval(t); };
  }, [zoneId, metric, rangeMin]);

  const runForecast = async () => {
    if (!z || z.metrics.soilMoisture === null) return setFcError("Khu này chưa có độ ẩm hiện tại.");
    setFcError(null);
    const m0 = z.metrics.soilMoisture, at = Date.now();
    try {
      const weather = await loadWeatherProfile(z, ctrlStatus?.timeScale ?? 1, horizon);
      const r = await api.forecast({
        zoneId, moisture: m0, horizonHours: horizon, ...(weather ? { weather } : {}),
        temp: z.metrics.airTemperature ?? undefined, humidity: z.metrics.airHumidity ?? undefined, light: z.metrics.lightIntensity ?? undefined, optimalMin: z.thresholds.optimalLow, optimalMax: z.thresholds.optimalHigh,
      });
      setFc({ ...r, at, m0 });
      setMetric("soil_moisture");
    } catch (e) { setFcError(errorText(e)); setFc(null); }
  };
  useEffect(() => { setFc(null); }, [zoneId]);

  const th = z?.thresholds;
  // Chỉ vẽ bản ghi dùng được (giống twin); bản ghi lỗi chỉ đếm để báo.
  const usable = points.filter((p) => isUsable(p.quality));
  const bad = points.length - usable.length;
  const percent = metric === "soil_moisture" || metric === "air_humidity";
  // Giờ dự báo là giờ ruộng: đổi ra thời gian thật theo tốc độ mô phỏng để nối tiếp trục lịch sử.
  const scale = ctrlStatus?.timeScale ?? 1;
  const fcSeries = fc && metric === "soil_moisture" ? [{
    label: `Dự báo ${horizon} giờ ruộng (không tưới)`, color: "#2a78b8", dashed: true,
    points: [{ x: fc.at, y: fc.m0 }, ...fc.points.map((p) => ({ x: fc.at + (p.hour * 3_600_000) / scale, y: p.moisture }))],
  }] : [];
  return (
    <Card title="Lịch sử & dự báo" extra={
      <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} aria-label="Khu">
        {ZONES.map((x) => <option key={x} value={x}>Khu {zoneShort(x)}</option>)}
      </select>
    }>
      <Segmented value={metric} onChange={setMetric} options={METRICS.map((m) => ({ value: m, label: SENSOR_TYPE_LABEL[m] }))} />
      {error ? <ErrorNote>{error}</ErrorNote> : points.length === 0 ? <Empty>Không có dữ liệu trong khoảng này.</Empty> : (
        <LineChart
          yLabel={`${SENSOR_TYPE_LABEL[metric]} (${UNIT[metric]})`}
          yMin={percent ? 0 : undefined} yMax={percent ? 100 : undefined}
          series={[{ label: SENSOR_TYPE_LABEL[metric], color: "#15803d", points: usable.map((p) => ({ x: Date.parse(p.ts), y: p.value })), fill: metric === "soil_moisture" }, ...fcSeries]}
          hlines={metric === "soil_moisture" && th ? [
            { label: `Khô (${th.dryBelow}%)`, y: th.dryBelow, color: "#d97706" },
            { label: `Nguy cấp (${th.criticalBelow}%)`, y: th.criticalBelow, color: "#dc2626" },
          ] : []}
        />
      )}

      {bad > 0 && <div className="muted small">Đã ẩn {bad} bản ghi lỗi (ngoài ngưỡng, kẹt, mất tín hiệu) trong khoảng này.</div>}
      <div className="divider" />
      <div className="row-between">
        <h4>Dự báo độ ẩm đất nếu không tưới</h4>
        <div className="btn-row tight">
          <label className="small">Số giờ ruộng <input type="number" min={1} max={48} value={horizon} onChange={(e) => setHorizon(Math.min(48, Math.max(1, Number(e.target.value) || 1)))} /></label>
          <button className="btn primary" onClick={runForecast}>Dự báo</button>
          {fc && <button className="link" onClick={() => setFc(null)}>Ẩn</button>}
        </div>
      </div>
      {fcError && <ErrorNote>{fcError}</ErrorNote>}
      {fc && <ModelScopeNote />}
      {fc && (
        <div className="small">
          {!fc.calibrated && <><Chip tone="warn">Mô hình chưa hiệu chỉnh cho khu này</Chip>{" "}</>}
          <span className="muted">
            Đường nét đứt nối tiếp lịch sử từ lúc bấm dự báo ({fc.m0.toFixed(1)}% → {fc.points.at(-1)?.moisture.toFixed(1)}%).
            {scale > 1 && ` Simulator chạy ×${scale}: ${horizon} giờ ruộng ≈ ${Math.round((horizon * 3600) / scale)} giây thật.`}
            {" Thời tiết lặp lại 24 giờ ruộng vừa qua, không mưa."}
            {!fc.calibrated && " Hệ số mặc định, chỉ mang tính minh họa."}
          </span>
        </div>
      )}
    </Card>
  );
}
