import type { ReactNode } from "react";
import { RANGES, useData } from "../data";
import { STATUS_LABEL, ZONES, zoneShort } from "../lib/format";
import type { ZoneStatus } from "../types";

export function Card({ title, extra, children, className = "" }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || extra) && (
        <header className="card-head">
          {title && <h3>{title}</h3>}
          {extra && <div className="card-extra">{extra}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "ok" | "warn" | "crit" | "muted" }) {
  return (
    <div className={`kpi ${tone ? `tone-${tone}` : ""}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

export type Tone = "ok" | "warn" | "crit" | "muted" | "info";
export const STATUS_TONE: Record<ZoneStatus, Tone> = { ok: "ok", dry: "warn", critical: "crit", unknown: "muted" };

export function Chip({ tone = "muted", children, dot = true }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return <span className={`chip chip-${tone}`}>{dot && <i />}{children}</span>;
}

export const StatusChip = ({ status }: { status: ZoneStatus }) => <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group">
      {options.map((o) => (
        <button key={String(o.value)} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function RangePicker() {
  const { rangeMin, setRangeMin } = useData();
  return <Segmented value={rangeMin} onChange={setRangeMin} options={RANGES.map((r) => ({ value: r.minutes, label: r.label }))} />;
}

export function ZoneFilter() {
  const { zoneFilter, setZoneFilter } = useData();
  const toggle = (z: string) => setZoneFilter(zoneFilter.includes(z) ? zoneFilter.filter((x) => x !== z) : [...zoneFilter, z]);
  return (
    <div className="seg" role="group" aria-label="Lọc khu">
      <button className={zoneFilter.length === 0 ? "on" : ""} onClick={() => setZoneFilter([])}>Tất cả</button>
      {ZONES.map((z) => (
        <button key={z} className={zoneFilter.includes(z) ? "on" : ""} onClick={() => toggle(z)}>Khu {zoneShort(z)}</button>
      ))}
    </div>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {children && <div className="page-tools">{children}</div>}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export const ErrorNote = ({ children }: { children: ReactNode }) => <div className="note note-error">{children}</div>;
export const Note = ({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warn" }) => <div className={`note note-${tone}`}>{children}</div>;

/** Thanh ngang nhỏ: tỉ lệ value/max. */
export function Bar({ value, max, tone = "ok" }: { value: number; max: number; tone?: Tone }) {
  const w = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return <div className="bar"><div className={`bar-fill bg-${tone}`} style={{ width: `${w}%` }} /></div>;
}
