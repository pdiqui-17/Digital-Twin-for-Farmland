import { useState } from "react";
import { api, errorText } from "../api";
import { useData } from "../data";
import { LineChart } from "./charts";
import { Card, Chip, ErrorNote, Note } from "./ui";
import { ZONES, fmt, zoneShort } from "../lib/format";
import { loadWeatherProfile } from "../lib/weatherProfile";
import { ModelScopeNote } from "./ModelScopeNote";
import type { Schedule, WhatIfResult } from "../types";

const COLORS = ["#15803d", "#2a78b8", "#d9862b", "#8a5cc2"];
const DEFAULTS: Schedule[] = [
  { name: "1 lần × 1 giờ", windows: [{ startHour: 6, durationHours: 1 }] },
  { name: "2 lần × 30 phút", windows: [{ startHour: 6, durationHours: 0.5 }, { startHour: 17, durationHours: 0.5 }] },
];

/** So sánh lịch tưới: POST /whatif của analytics. */
export function WhatIf() {
  const { zones, ctrlStatus } = useData();
  const [zoneId, setZoneId] = useState("zone-A");
  const [hours, setHours] = useState(24);
  const [moisture, setMoisture] = useState<number | "">("");
  const [schedules, setSchedules] = useState<Schedule[]>(DEFAULTS);
  const [result, setResult] = useState<WhatIfResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const z = zones[zoneId];
  const current = z?.metrics.soilMoisture ?? null;

  const setSched = (i: number, s: Schedule) => setSchedules(schedules.map((x, j) => (j === i ? s : x)));
  const [start, setStart] = useState<number | null>(null);
  const submit = async () => {
    const m = moisture === "" ? current : moisture;
    if (m === null) return setError("Khu này chưa có độ ẩm hiện tại, hãy nhập độ ẩm ban đầu.");
    setBusy(true); setError(null); setStart(m);
    try {
      // Thời tiết theo giờ ruộng lặp lại 24 giờ ruộng vừa qua của khu (giữ chu kỳ ngày/đêm), không mưa; không lấy
      // thời tiết thật hôm nay vì simulator đang phát lại thời tiết cũ.
      const weather = z ? await loadWeatherProfile(z, ctrlStatus?.timeScale ?? 1, hours) : null;
      setResult(await api.whatIf({
        zoneId, moisture: m, horizonHours: hours, schedules, ...(weather ? { weather } : {}),
        temp: z?.metrics.airTemperature ?? undefined, humidity: z?.metrics.airHumidity ?? undefined, light: z?.metrics.lightIntensity ?? undefined,
        optimalMin: z?.thresholds.optimalLow, optimalMax: z?.thresholds.optimalHigh,
      }));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };

  return (
    <Card title="What-if: so sánh lịch tưới" extra={result?.best && <Chip tone="ok">Tốt nhất: {result.best}</Chip>}>
      <div className="form inline">
        <label>Khu
          <select value={zoneId} onChange={(e) => { setZoneId(e.target.value); setResult(null); setError(null); }}>
            {ZONES.map((x) => <option key={x} value={x}>Khu {zoneShort(x)}</option>)}
          </select>
        </label>
        <label>Độ ẩm ban đầu (%)
          <input type="number" min={0} max={100} placeholder={current === null ? "" : `hiện tại ${current.toFixed(1)}`}
            value={moisture} onChange={(e) => setMoisture(e.target.value === "" ? "" : Number(e.target.value))} />
        </label>
        <label>Số giờ mô phỏng
          <input type="number" min={1} max={72} value={hours} onChange={(e) => setHours(Math.min(72, Math.max(1, Number(e.target.value) || 1)))} />
        </label>
      </div>

      <div className="sched-grid">
        {schedules.map((s, i) => (
          <div key={i} className="sched" style={{ borderTopColor: COLORS[i % COLORS.length] }}>
            <div className="row-between">
              <input className="sched-name" value={s.name} onChange={(e) => setSched(i, { ...s, name: e.target.value })} aria-label="Tên lịch" />
              {schedules.length > 1 && <button className="link" onClick={() => setSchedules(schedules.filter((_, j) => j !== i))}>Xóa</button>}
            </div>
            {s.windows.length === 0 && <div className="muted small">Không tưới</div>}
            {s.windows.map((w, k) => (
              <div key={k} className="window">
                <span>Bắt đầu giờ</span>
                <input type="number" min={0} max={hours} step={0.5} value={w.startHour}
                  onChange={(e) => setSched(i, { ...s, windows: s.windows.map((x, j) => (j === k ? { ...x, startHour: Number(e.target.value) } : x)) })} />
                <span>trong</span>
                <input type="number" min={0} max={24} step={0.25} value={w.durationHours}
                  onChange={(e) => setSched(i, { ...s, windows: s.windows.map((x, j) => (j === k ? { ...x, durationHours: Number(e.target.value) } : x)) })} />
                <span>giờ</span>
                <button className="link" onClick={() => setSched(i, { ...s, windows: s.windows.filter((_, j) => j !== k) })} aria-label="Xóa khung">✕</button>
              </div>
            ))}
            <button className="link" onClick={() => setSched(i, { ...s, windows: [...s.windows, { startHour: 12, durationHours: 0.5 }] })}>+ Thêm khung tưới</button>
          </div>
        ))}
        {schedules.length < 4 && (
          <button className="sched add" onClick={() => setSchedules([...schedules, { name: `Lịch ${schedules.length + 1}`, windows: [] }])}>+ Thêm lịch</button>
        )}
      </div>
      <div className="btn-row">
        <button className="btn primary" disabled={busy} onClick={submit}>{busy ? "Đang tính…" : "Chạy so sánh"}</button>
        <span className="muted small">"Bắt đầu giờ 6" = 6 giờ ruộng tính từ bây giờ (không phải 6 giờ sáng). Thời tiết: lặp lại 24 giờ ruộng vừa qua của khu (ngày mai giống hôm nay), không mưa.</span>
      </div>
      <ModelScopeNote />
      {error && <ErrorNote>{error}</ErrorNote>}

      {result && (
        <>
          <LineChart
            time={false} xLabel="Giờ" yLabel="Độ ẩm đất (%)" height={280}
            series={result.scenarios.map((s, i) => ({ label: s.name, color: COLORS[i % COLORS.length], points: [{ x: 0, y: start }, ...s.trajectory.map((p) => ({ x: p.hour, y: p.moisture }))] }))}
            hlines={z ? [
              { label: `Khô (${z.thresholds.dryBelow}%)`, y: z.thresholds.dryBelow, color: "#d97706" },
              { label: `Héo (${z.thresholds.wiltingPoint}%)`, y: z.thresholds.wiltingPoint, color: "#dc2626" },
            ] : []}
          />
          <div className="table-wrap">
            <table>
              <thead><tr><th>Lịch</th><th className="r">Thấp nhất</th><th className="r">Cuối kỳ</th><th className="r">Giờ dưới tối ưu</th><th className="r">Giờ dưới điểm héo</th><th className="r">Giờ stress</th><th className="r">Giờ tưới</th></tr></thead>
              <tbody>
                {result.scenarios.map((s) => (
                  <tr key={s.name} className={s.name === result.best ? "best" : ""}>
                    <td>{s.name} {s.name === result.best && <Chip tone="ok">Tốt nhất</Chip>}</td>
                    <td className="r num">{fmt(s.minMoisture, 1, "%")}</td>
                    <td className="r num">{fmt(s.finalMoisture, 1, "%")}</td>
                    <td className="r num">{fmt(s.hoursBelowOptimal, 1)}</td>
                    <td className="r num">{fmt(s.hoursBelowWiltingPoint, 1)}</td>
                    <td className="r num">{fmt(s.stressHours, 1)}</td>
                    <td className="r num">{fmt(s.irrigationHours, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Note>Xếp hạng: ít giờ dưới điểm héo nhất → ít stress nhất → ít giờ dưới tối ưu → độ ẩm thấp nhất cao hơn → ít giờ tưới nhất.</Note>
        </>
      )}
    </Card>
  );
}
