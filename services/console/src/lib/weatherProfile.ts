import { api } from "../api";
import type { HistoryPoint, ZoneState } from "../types";
import { isUsable } from "./format";

/** Thời tiết một giờ ruộng, đúng phần tử `weather[]` của POST /forecast và /whatif (analytics). */
export interface HourWeather { temp: number; humidity?: number; light?: number; }

interface Series { temp: HistoryPoint[]; humidity: HistoryPoint[]; light: HistoryPoint[]; }
interface Now { temp: number | null; humidity: number | null; light: number | null; }

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Thời tiết theo giờ ruộng cho `hours` giờ tới, giả định "ngày mai giống hôm nay": giờ h lấy trung bình số đo dùng được
 * trong giờ ruộng thứ (h mod 24) của 24 giờ ruộng vừa qua (giờ thật: now − 24·3600/scale + k·3600/scale giây).
 * Simulator phát lại thời tiết thật theo ngày nên đây là dự báo hợp lý; quan trọng nhất là giữ chu kỳ ngày/đêm của ánh sáng.
 * Giờ không có số đo dùng số đo hiện tại. Không có nhiệt độ nào -> null (để analytics tự lấy nguồn thời tiết).
 */
export function weatherProfile(series: Series, now: Now, nowMs: number, timeScale: number, hours: number): HourWeather[] | null {
  const scale = timeScale > 0 ? timeScale : 1;
  const hourMs = 3_600_000 / scale;
  const start = nowMs - 24 * hourMs;
  const bucket = (pts: HistoryPoint[]) => {
    const b: number[][] = Array.from({ length: 24 }, () => []);
    for (const p of pts) {
      if (!isUsable(p.quality)) continue;
      const k = Math.floor((Date.parse(p.ts) - start) / hourMs);
      if (k >= 0 && k < 24) b[k]!.push(p.value);
    }
    return b.map(avg);
  };
  const t = bucket(series.temp), h = bucket(series.humidity), l = bucket(series.light);
  const out: HourWeather[] = [];
  for (let i = 0; i < Math.min(72, hours); i++) {
    const k = i % 24;
    const temp = t[k] ?? now.temp;
    if (temp === null) return null;
    const humidity = h[k] ?? now.humidity, light = l[k] ?? now.light;
    out.push({ temp, ...(humidity === null ? {} : { humidity }), ...(light === null ? {} : { light }) });
  }
  return out;
}

/** Đọc lịch sử 24 giờ ruộng vừa qua của khu rồi dựng thời tiết theo giờ. Lỗi đọc lịch sử -> chỉ dùng số đo hiện tại. */
export async function loadWeatherProfile(zone: ZoneState, timeScale: number, hours: number): Promise<HourWeather[] | null> {
  const nowMs = Date.now();
  const from = new Date(nowMs - (24 * 3_600_000) / (timeScale > 0 ? timeScale : 1)).toISOString();
  const get = (m: "air_temperature" | "air_humidity" | "light_intensity") => api.history(zone.zoneId, m, from, 20_000).catch(() => []);
  const [temp, humidity, light] = await Promise.all([get("air_temperature"), get("air_humidity"), get("light_intensity")]);
  const m = zone.metrics;
  return weatherProfile({ temp, humidity, light }, { temp: m.airTemperature, humidity: m.airHumidity, light: m.lightIntensity }, nowMs, timeScale, hours);
}
