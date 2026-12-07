import type { HourlyWeather } from "./weather";
import { simulate, type Params } from "./waterBalance";

export interface IrrigationWindow {
  /** Giờ bắt đầu, tính từ bây giờ (0 = ngay). */
  startHour: number;
  durationHours: number;
}

/**
 * Phần thời gian van mở trong từng giờ [h, h+1) (0..1), đúng nghĩa `open` của mô hình. Khung lẻ giờ chỉ tính phần
 * giao nhau: khung 0,5 giờ là 0,5 giờ tưới, không làm tròn thành cả giờ (để quỹ đạo khớp irrigationHours).
 */
export function scheduleToOpen(windows: IrrigationWindow[], horizonHours: number): number[] {
  const open = new Array<number>(horizonHours).fill(0);
  for (const w of windows) {
    const start = Math.max(0, w.startHour), end = Math.min(horizonHours, w.startHour + w.durationHours);
    for (let h = Math.floor(start); h < end; h++) open[h] += Math.max(0, Math.min(end, h + 1) - Math.max(start, h));
  }
  return open.map((x) => Math.min(1, x));
}

export interface ForecastPoint { hour: number; moisture: number; }

/** Dự đoán độ ẩm theo giờ cho horizonHours giờ tới với thời tiết và lịch tưới cho trước. */
export function forecast(
  m0: number, params: Params, weather: HourlyWeather[], windows: IrrigationWindow[],
  horizonHours: number, fieldCapacity: number,
): ForecastPoint[] {
  const open = scheduleToOpen(windows, horizonHours);
  const inputs = Array.from({ length: horizonHours }, (_, h) => {
    const w = weather[h] ?? weather[weather.length - 1] ?? { temp: 25, rain: 0 };
    return { temp: w.temp, rain: w.rain, rh: w.rh, lux: w.lux, open: open[h]! };
  });
  return simulate(m0, params, inputs, 1, fieldCapacity).map((moisture, i) => ({ hour: i + 1, moisture }));
}
