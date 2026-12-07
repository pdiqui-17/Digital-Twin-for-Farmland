import type { AlertRow, CommandRow, HistoryPoint } from "../types";

// Lý do lệnh do controller ghi dạng câu tiếng Việt (services/controller/src/domain/valve.ts); phân loại theo đầu câu.
export type OpenReason = "threshold" | "prediction" | "other";
/** auto: không có lệnh đóng, van tự đóng khi hết durationSec của lệnh mở (controller ghi nhận closed_externally). */
export type CloseReason = "target" | "max_run" | "data_lost" | "ack_timeout" | "auto" | "other";

export function openReason(reason: string | null): OpenReason {
  const r = (reason ?? "").toLowerCase();
  if (r.startsWith("dự đoán")) return "prediction";
  if (r.startsWith("độ ẩm")) return "threshold";
  return "other";
}

export function closeReason(reason: string | null): CloseReason {
  const r = (reason ?? "").toLowerCase();
  if (r.startsWith("đạt")) return "target";
  if (r.startsWith("quá")) return "max_run";
  if (r.startsWith("mất dữ liệu")) return "data_lost";
  if (r.startsWith("van không xác nhận")) return "ack_timeout";
  return "other";
}

export const OPEN_REASON_LABEL: Record<OpenReason, string> = {
  threshold: "Dưới ngưỡng", prediction: "Theo dự đoán", other: "Khác",
};
export const CLOSE_REASON_LABEL: Record<CloseReason, string> = {
  target: "Đủ ẩm", max_run: "Hết thời lượng", data_lost: "Mất dữ liệu", ack_timeout: "Van không xác nhận",
  auto: "Van tự đóng", other: "Khác",
};

export interface IrrigationRun {
  zoneId: string;
  open: CommandRow;
  close: CommandRow | null;
  /** Giây thật từ lệnh mở tới lúc kết thúc (lệnh đóng, hết durationSec, lệnh mở kế tiếp hoặc `now`). */
  durationSec: number;
  /** Chưa kết thúc tại `now`. */
  running: boolean;
  openReason: OpenReason;
  closeReason: CloseReason | null;
}

/**
 * Ghép mỗi lệnh mở với lệnh đóng kế tiếp cùng zone. Lệnh mở không có lệnh đóng (van tự đóng khi hết durationSec)
 * kết thúc ở mốc sớm nhất: ts + durationSec, lệnh mở kế tiếp, `now`. Đầu vào thứ tự bất kỳ.
 */
export function irrigationRuns(cmds: CommandRow[], now: number): IrrigationRun[] {
  const sorted = [...cmds].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const openBy = new Map<string, CommandRow>();
  const runs: IrrigationRun[] = [];
  const pushClosed = (open: CommandRow, close: CommandRow) => runs.push({
    zoneId: open.zoneId, open, close, running: false,
    durationSec: Math.max(0, (Date.parse(close.ts) - Date.parse(open.ts)) / 1000),
    openReason: openReason(open.reason), closeReason: closeReason(close.reason),
  });
  const pushUnclosed = (open: CommandRow, nextOpen: number | null) => {
    const t0 = Date.parse(open.ts);
    const auto = open.durationSec ? t0 + open.durationSec * 1000 : Infinity;
    const end = Math.min(auto, nextOpen ?? Infinity, now);
    const running = end === now && nextOpen === null && auto > now;
    runs.push({
      zoneId: open.zoneId, open, close: null, running, durationSec: Math.max(0, (end - t0) / 1000),
      openReason: openReason(open.reason), closeReason: running ? null : end === auto ? "auto" : "other",
    });
  };
  for (const c of sorted) {
    const prev = openBy.get(c.zoneId);
    if (c.action === "open") {
      if (prev) pushUnclosed(prev, Date.parse(c.ts));
      openBy.set(c.zoneId, c);
    } else if (prev) {
      pushClosed(prev, c);
      openBy.delete(c.zoneId);
    }
  }
  for (const o of openBy.values()) pushUnclosed(o, null);
  return runs.sort((a, b) => Date.parse(b.open.ts) - Date.parse(a.open.ts));
}

/** Giây từ lúc gửi lệnh tới lúc van xác nhận; null nếu chưa xác nhận. */
export const ackLatencySec = (c: CommandRow) =>
  c.acknowledgedAt ? Math.max(0, (Date.parse(c.acknowledgedAt) - Date.parse(c.ts)) / 1000) : null;

/** Giây cảnh báo đã mở (tới lúc đóng hoặc `now`). */
export const alertDurationSec = (a: AlertRow, now: number) =>
  Math.max(0, ((a.closedAt ? Date.parse(a.closedAt) : now) - Date.parse(a.ts)) / 1000);

/**
 * Giây (thật) giá trị nằm dưới `threshold`: mỗi điểm giữ giá trị tới điểm kế tiếp, tối đa `maxGapSec`
 * (mất dữ liệu lâu hơn thì không tính). Điểm cuối giữ tới `end`.
 */
export function secondsBelow(points: HistoryPoint[], threshold: number, end: number, maxGapSec = 120): number {
  const pts = [...points].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = Date.parse(pts[i].ts);
    const next = i + 1 < pts.length ? Date.parse(pts[i + 1].ts) : end;
    if (pts[i].value < threshold) total += Math.min(maxGapSec, Math.max(0, (next - t) / 1000));
  }
  return total;
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

export function countBy<T>(rows: T[], key: (r: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) { const k = key(r); out[k] = (out[k] ?? 0) + 1; }
  return out;
}
