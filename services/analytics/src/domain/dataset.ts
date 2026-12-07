import type { Sample } from "./calibrate";

/**
 * Đưa dữ liệu không đều về lưới đều `stepMin` phút bằng last-observation-carried-forward
 * (mỗi bước lấy quan sát gần nhất không muộn hơn mốc lưới).
 */
export function resample(rows: Sample[], stepMin: number): Sample[] {
  if (!rows.length) return [];
  const sorted = [...rows].sort((a, b) => a.tsMs - b.tsMs);
  const step = stepMin * 60_000;
  const out: Sample[] = [];
  let j = 0;
  for (let t = Math.ceil(sorted[0]!.tsMs / step) * step; t <= sorted[sorted.length - 1]!.tsMs; t += step) {
    while (j + 1 < sorted.length && sorted[j + 1]!.tsMs <= t) j++;
    out.push({ ...sorted[j]!, tsMs: t });
  }
  return out;
}

/**
 * CSV: ts,moisture,temp,rain,open[,rh[,lux]]  (dòng đầu là header; open 0..1; rh = độ ẩm không khí %, lux = ánh sáng,
 * tùy chọn: CSV 5/6 cột cũ vẫn đọc được, ô rỗng/không phải số coi là thiếu). Bỏ qua dòng hỏng.
 */
export function parseCsv(text: string): Sample[] {
  const out: Sample[] = [];
  for (const line of text.trim().split(/\r?\n/).slice(1)) {
    const [ts, m, t, r, o, h, l] = line.split(",");
    const open = Number(o);
    const opt = (x: string | undefined) => (x === undefined || x.trim() === "" ? NaN : Number(x));
    const rh = opt(h), lux = opt(l);
    const s: Sample = {
      tsMs: Date.parse(ts ?? ""), moisture: Number(m), temp: Number(t), rain: Number(r),
      open: Number.isFinite(open) ? Math.min(1, Math.max(0, open)) : 0,
      ...(Number.isFinite(rh) ? { rh: Math.min(100, Math.max(0, rh)) } : {}),
      ...(Number.isFinite(lux) ? { lux: Math.max(0, lux) } : {}),
    };
    if ([s.tsMs, s.moisture, s.temp, s.rain].every(Number.isFinite)) out.push(s);
  }
  return out;
}

/** Chia theo thời gian (không xáo trộn) để tránh rò rỉ thông tin tương lai. */
export function splitByTime<T>(rows: T[], trainFrac = 0.7): { train: T[]; test: T[] } {
  const k = Math.floor(rows.length * trainFrac);
  return { train: rows.slice(0, k), test: rows.slice(k) };
}
