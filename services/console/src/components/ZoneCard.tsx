import { useData } from "../data";
import { ago, fmt, pct, zoneShort } from "../lib/format";
import type { ZoneState } from "../types";
import { Chip, StatusChip } from "./ui";

/** Thang độ ẩm 0-100 với vùng tối ưu và vạch khô/nguy cấp. */
function MoistureGauge({ z }: { z: ZoneState }) {
  const m = z.metrics.soilMoisture;
  const th = z.thresholds;
  return (
    <div className="gauge" aria-label="Độ ẩm đất">
      <div className="gauge-opt" style={{ left: `${th.optimalLow}%`, width: `${th.optimalHigh - th.optimalLow}%` }} />
      <div className="gauge-mark crit" style={{ left: `${th.criticalBelow}%` }} title={`Nguy cấp < ${th.criticalBelow}%`} />
      <div className="gauge-mark dry" style={{ left: `${th.dryBelow}%` }} title={`Khô < ${th.dryBelow}%`} />
      {m !== null && <div className={`gauge-pin st-${z.status}`} style={{ left: `${Math.max(0, Math.min(100, m))}%` }} />}
    </div>
  );
}

export function ZoneCard({ z, compact = false }: { z: ZoneState; compact?: boolean }) {
  const { sim, now } = useData();
  const name = sim?.zones.find((s) => s.zoneId === z.zoneId)?.name ?? z.zoneId;
  const stale = !z.lastDataAt || (now - Date.parse(z.lastDataAt)) / 1000 > z.thresholds.staleAfterSec;
  const faults = sim?.activeFaults.filter((f) => f.zoneId === z.zoneId) ?? [];
  return (
    <article className={`zone-card st-border-${z.status}`}>
      <header>
        <div>
          <div className="zone-id">Khu {zoneShort(z.zoneId)}</div>
          <div className="zone-name" title={name}>{name.replace(/^Khu [A-Z] - /, "")}</div>
        </div>
        <StatusChip status={z.status} />
      </header>
      <div className="zone-main">
        <div className="big num">{fmt(z.metrics.soilMoisture, 1)}<small>%</small></div>
        <div className="muted small">Độ ẩm đất · tối ưu {z.thresholds.optimalLow}–{z.thresholds.optimalHigh}%</div>
        <MoistureGauge z={z} />
      </div>
      {!compact && (
        <dl className="zone-metrics">
          <div><dt>Nhiệt độ</dt><dd className="num">{fmt(z.metrics.airTemperature, 1, " °C")}</dd></div>
          <div><dt>Độ ẩm KK</dt><dd className="num">{fmt(z.metrics.airHumidity, 0, "%")}</dd></div>
          <div><dt>Ánh sáng</dt><dd className="num">{fmt(z.metrics.lightIntensity, 0, " lx")}</dd></div>
          <div><dt>Stress nước</dt><dd className="num">{pct(z.derived.waterStress)}</dd></div>
          <div><dt>Nguy cơ nấm</dt><dd className="num">{pct(z.derived.fungalRisk)}</dd></div>
          <div><dt>Van {z.valve.ts && <span title={z.valve.ts}>· {ago(z.valve.ts, now)}</span>}</dt><dd>{z.valve.state === "open" ? <Chip tone="info">Đang tưới</Chip> : z.valve.state === "closed" ? <Chip tone="muted">Đóng</Chip> : <Chip tone="warn">Không rõ</Chip>}</dd></div>
        </dl>
      )}
      {compact && (
        <div className="small">Van: <strong>{z.valve.state === "open" ? "đang tưới" : z.valve.state === "closed" ? "đóng" : "không rõ"}</strong>
          {z.valve.ts && <span className="muted"> · đổi {ago(z.valve.ts, now)}</span>}</div>
      )}
      <footer>
        <span className={stale ? "txt-warn" : "muted"}>{stale ? "⚠ Dữ liệu cũ · " : ""}Cập nhật {ago(z.lastDataAt, now)}</span>
        {(z.faultySensors.length > 0 || faults.length > 0) && (
          <span className="txt-crit">Lỗi: {[...new Set([...z.faultySensors, ...faults.map((f) => f.sensorId)])].join(", ")}</span>
        )}
      </footer>
    </article>
  );
}
