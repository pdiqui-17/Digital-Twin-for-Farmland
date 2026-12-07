import { useEffect, useState } from "react";
import { api, errorText, type Svc } from "../api";
import { inFilter, useData } from "../data";
import { BarChart } from "../components/charts";
import { Card, Chip, Empty, ErrorNote, Kpi, Note, PageHead, RangePicker, ZoneFilter } from "../components/ui";
import { FAULT_LABEL, QUALITY_LABEL, USABLE_QUALITIES, SENSOR_TYPE_LABEL, ZONES, ago, fmt, pct, zoneShort } from "../lib/format";
import type { DataStats, ModelInfo } from "../types";

const USABLE = USABLE_QUALITIES;
const UNIT_LABEL: Record<string, string> = { percent: "%", celsius: "°C", lux: "lx" };
const QUALITY_COLORS: Record<string, string> = {
  ok: "#16a34a", noisy_smoothed: "#86efac", out_of_range: "#d97706", stuck: "#8a5cc2", missing_signal: "#dc2626",
};
const SERVICES: { svc: Svc; name: string; role: string }[] = [
  { svc: "twin", name: "twin-service", role: "Trạng thái twin, SSE" },
  { svc: "controller", name: "controller", role: "Tưới tự động, cảnh báo" },
  { svc: "analytics", name: "analytics", role: "Dự báo, what-if" },
  { svc: "sim", name: "simulator", role: "Nông trại mô phỏng" },
];

export function DataSystem() {
  const { zoneList, sim, rangeMin, zoneFilter, now, sse, ctrlStatus } = useData();
  const [stats, setStats] = useState<DataStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [health, setHealth] = useState<Record<string, { ok: boolean; at: number }>>({});
  const [model, setModel] = useState<ModelInfo | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => api.dataStats(rangeMin)
      .then((s) => { if (alive) { setStats(s); setStatsError(null); } })
      .catch((e) => alive && setStatsError(errorText(e)));
    void load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, [rangeMin]);

  useEffect(() => {
    const check = () => {
      for (const s of SERVICES) void api.health(s.svc).then((ok) => setHealth((h) => ({ ...h, [s.svc]: { ok, at: Date.now() } })));
      api.model().then(setModel).catch(() => setModel(null));
    };
    check();
    const t = setInterval(check, 10_000);
    return () => clearInterval(t);
  }, []);

  const counts = (stats?.counts ?? []).filter((c) => inFilter(zoneFilter, c.zoneId));
  const total = counts.reduce((a, c) => a + c.count, 0);
  const good = counts.filter((c) => USABLE.includes(c.quality)).reduce((a, c) => a + c.count, 0);
  const qualities = [...new Set(counts.map((c) => c.quality))].sort((a, b) => (a === "ok" ? -1 : b === "ok" ? 1 : a.localeCompare(b)));
  const zonesShown = ZONES.filter((z) => inFilter(zoneFilter, z));
  const lat = stats?.latency;

  const sensorRows = zoneList.filter((z) => inFilter(zoneFilter, z.zoneId)).flatMap((z) =>
    Object.entries(z.sensors).map(([id, r]) => ({ id, zoneId: z.zoneId, r, faulty: z.faultySensors.includes(id), injected: sim?.activeFaults.find((f) => f.sensorId === id) })),
  ).sort((a, b) => a.id.localeCompare(b.id));

  return (
    <>
      <PageHead title="Dữ liệu & hệ thống" sub="Chất lượng dữ liệu cảm biến, độ trễ pipeline và tình trạng các service.">
        <ZoneFilter />
        <RangePicker />
      </PageHead>
      {statsError && <ErrorNote>Không đọc được thống kê dữ liệu: {statsError}</ErrorNote>}

      <div className="kpis">
        <Kpi label="Độ trễ ingest p50" value={fmt(lat?.p50, 2, " s")} sub="ingested_at − ts" />
        <Kpi label="Độ trễ ingest p95" value={fmt(lat?.p95, 2, " s")} tone={lat && lat.p95 > 5 ? "warn" : undefined} sub={lat ? `tối đa ${fmt(lat.max, 1, " s")}` : undefined} />
        <Kpi label="Tỉ lệ dữ liệu dùng được" value={total ? pct(good / total, 1) : "—"} tone={total && good / total < 0.95 ? "warn" : "ok"} sub={`${total.toLocaleString("vi-VN")} bản ghi`} />
        <Kpi label="Bản ghi không dùng được" value={(total - good).toLocaleString("vi-VN")} tone={total - good > 0 ? "warn" : "ok"} sub="ngoài ngưỡng, kẹt, mất tín hiệu" />
      </div>

      <div className="grid-2">
        <Card title="Chất lượng dữ liệu theo khu">
          {counts.length === 0 ? <Empty>Không có bản ghi trong khoảng này.</Empty> : (
            <BarChart stacked labels={zonesShown.map((z) => `Khu ${zoneShort(z)}`)} yLabel="Bản ghi"
              datasets={qualities.map((q) => ({
                label: QUALITY_LABEL[q] ?? q, color: QUALITY_COLORS[q] ?? "#94a3b8",
                data: zonesShown.map((z) => counts.filter((c) => c.zoneId === z && c.quality === q).reduce((a, c) => a + c.count, 0)),
              }))}
            />
          )}
        </Card>
        <Card title="Chất lượng theo loại cảm biến">
          {counts.length === 0 ? <Empty>Không có bản ghi.</Empty> : (
            <table>
              <thead><tr><th>Loại</th><th className="r">Bản ghi</th><th className="r">Dùng được</th><th className="r">Tỉ lệ</th></tr></thead>
              <tbody>
                {Object.keys(SENSOR_TYPE_LABEL).map((t) => {
                  const rows = counts.filter((c) => c.sensorType === t);
                  const n = rows.reduce((a, c) => a + c.count, 0);
                  const g = rows.filter((c) => USABLE.includes(c.quality)).reduce((a, c) => a + c.count, 0);
                  return (
                    <tr key={t}><td>{SENSOR_TYPE_LABEL[t]}</td><td className="r num">{n.toLocaleString("vi-VN")}</td><td className="r num">{g.toLocaleString("vi-VN")}</td>
                      <td className="r num">{n ? pct(g / n, 1) : "—"}</td></tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <Card title="Cảm biến" extra={<span className="muted small">{sensorRows.length} cảm biến</span>}>
        {sensorRows.length === 0 ? <Empty>Chưa có dữ liệu cảm biến.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Cảm biến</th><th>Khu</th><th>Loại</th><th className="r">Giá trị cuối</th><th>Cập nhật</th><th>Chất lượng</th><th>Trạng thái</th></tr></thead>
              <tbody>
                {sensorRows.map(({ id, zoneId, r, faulty, injected }) => (
                  <tr key={id}>
                    <td className="mono">{id}</td>
                    <td>Khu {zoneShort(zoneId)}</td>
                    <td>{SENSOR_TYPE_LABEL[r.type] ?? r.type}</td>
                    <td className="r num">{fmt(r.value, r.type === "light_intensity" ? 0 : 1)} <span className="muted">{UNIT_LABEL[r.unit] ?? r.unit}</span></td>
                    <td className="muted">{ago(r.ts, now)}</td>
                    <td><Chip tone={USABLE.includes(r.quality) ? "ok" : "warn"}>{QUALITY_LABEL[r.quality] ?? r.quality}</Chip></td>
                    <td>
                      {injected ? <Chip tone="crit">Tiêm lỗi: {FAULT_LABEL[injected.faultMode]}</Chip>
                        : faulty ? <Chip tone="warn">Twin đánh dấu lỗi</Chip> : <Chip tone="ok">Bình thường</Chip>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="svc-grid">
        {SERVICES.map((s) => {
          const h = health[s.svc];
          return (
            <div key={s.svc} className="svc">
              <div className="row-between"><strong className="mono">{s.name}</strong><Chip tone={!h ? "muted" : h.ok ? "ok" : "crit"}>{!h ? "Đang kiểm tra" : h.ok ? "Hoạt động" : "Không phản hồi"}</Chip></div>
              <div className="muted small">{s.role}</div>
              <div className="muted small">Kiểm tra {h ? ago(new Date(h.at).toISOString(), now) : "—"}</div>
              {s.svc === "twin" && <div className="small">SSE: <strong>{sse === "open" ? "đã kết nối" : sse === "connecting" ? "đang kết nối" : "lỗi"}</strong></div>}
              {s.svc === "sim" && sim && <div className="small">MQTT: <strong>{sim.mqttConnected ? "đã kết nối" : "mất kết nối"}</strong> · {sim.totalSensors} cảm biến</div>}
              {s.svc === "controller" && ctrlStatus && <div className="small">Tick: <strong>{ctrlStatus.lastTickOk ? "ổn" : "lỗi"}</strong> · {ctrlStatus.tickSec}s · ×{ctrlStatus.timeScale}</div>}
              {s.svc === "analytics" && <div className="small">Hiệu chỉnh: <strong>{model ? (Object.keys(model.zones).length ? Object.keys(model.zones).map(zoneShort).join(", ") : model.fit ? "chung" : "chưa") : "—"}</strong></div>}
            </div>
          );
        })}
      </div>
      <Note>processor (Role A) không có đường proxy cho trang này; độ trễ ở trên đo từ bảng sensor_readings mà processor ghi.</Note>
    </>
  );
}
