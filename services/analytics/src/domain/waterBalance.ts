import { clamp } from "@digital-twin/shared";

/**
 * Mô hình cân bằng nước (xấp xỉ, hệ số được FIT từ dữ liệu, không lấy từ simulator):
 *   m(t+dt) = m(t) + dt * ( -(evapBase + evapPerC * T + evapPerVpd * VPD + evapPerVpdLight * VPD * L/10000)
 *                          + irrigGain * open + rainGain * rain )
 * Đơn vị: m (%VWC), dt (giờ), T (°C), VPD (kPa, từ T và độ ẩm không khí), L (ánh sáng, lux), rain (mm/h),
 * open (0..1, phần thời gian van mở). VPD là phần bay hơi cả ngày lẫn đêm, VPD × L là phần cần nắng.
 */
export interface Params {
  evapBase: number;   // %/giờ
  evapPerC: number;   // %/giờ/°C
  irrigGain: number;  // %/giờ khi van mở
  rainGain: number;   // % trên mỗi mm mưa
  /** %/giờ trên mỗi kPa thiếu hụt hơi nước: không khí nóng và khô làm đất mất nước nhanh hơn. */
  evapPerVpd: number;
  /** %/giờ trên mỗi kPa × 10 klux: bay hơi cần cả không khí khô lẫn nắng, ban đêm phần này bằng 0. */
  evapPerVpdLight: number;
}
export const PARAM_NAMES = ["evapBase", "evapPerC", "irrigGain", "rainGain", "evapPerVpd", "evapPerVpdLight"] as const;
export type ParamName = (typeof PARAM_NAMES)[number];

/** open: phần thời gian van mở trong bước, 0..1. rh: độ ẩm không khí (%), thiếu thì DEFAULT_RH. lux: ánh sáng, thiếu thì DEFAULT_LUX. */
export interface Input { temp: number; rain: number; open: number; rh?: number; lux?: number; }

/** Độ ẩm không khí giả định khi không có số đo/dự báo (gần trung bình Đà Lạt và simulator lúc thường). */
export const DEFAULT_RH = 70;
/** Ánh sáng giả định khi không có số đo/dự báo: trung bình ngày đêm của simulator (đỉnh ~85 000 lux, 12 giờ sáng). */
export const DEFAULT_LUX = 25_000;

/** evapPerVpd = evapPerVpdLight = 0: mô hình chưa hiệu chỉnh cho kết quả như trước khi có các số hạng này. */
export const DEFAULT_PARAMS: Params = { evapBase: 0.2, evapPerC: 0.01, irrigGain: 3, rainGain: 1.5, evapPerVpd: 0, evapPerVpdLight: 0 };

/** Độ thiếu hụt áp suất hơi nước (kPa), công thức Tetens: es(T)·(1 − RH/100). Không âm. */
export function vpdKpa(temp: number, rh: number): number {
  const es = 0.6108 * Math.exp((17.27 * temp) / (temp + 237.3));
  return es * (1 - clamp(rh, 0, 100) / 100);
}

export function step(m: number, p: Params, u: Input, dtHours: number, fieldCapacity: number): number {
  const vpd = p.evapPerVpd || p.evapPerVpdLight ? vpdKpa(u.temp, u.rh ?? DEFAULT_RH) : 0;
  const evap = p.evapBase + p.evapPerC * u.temp + p.evapPerVpd * vpd + p.evapPerVpdLight * vpd * (Math.max(0, u.lux ?? DEFAULT_LUX) / 10_000);
  const d = -evap + p.irrigGain * u.open + p.rainGain * u.rain;
  return clamp(m + dtHours * d, 0, fieldCapacity);
}

/** Trả về quỹ đạo m1..mN (không gồm m0). */
export function simulate(m0: number, p: Params, inputs: Input[], dtHours: number, fieldCapacity: number): number[] {
  const out: number[] = [];
  let m = m0;
  for (const u of inputs) { m = step(m, p, u, dtHours, fieldCapacity); out.push(m); }
  return out;
}
