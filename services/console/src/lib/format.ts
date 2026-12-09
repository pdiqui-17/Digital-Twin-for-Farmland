import type { ZoneStatus } from "../types";

export const ZONES = ["zone-A", "zone-B", "zone-C", "zone-D"] as const;
export const zoneShort = (id: string) => id.replace(/^zone-/, "");
export const ZONE_COLORS: Record<string, string> = {
  "zone-A": "#2a78b8", "zone-B": "#d9862b", "zone-C": "#8a5cc2", "zone-D": "#2f9e7a",
};
export const zoneColor = (id: string) => ZONE_COLORS[id] ?? "#64748b";

export const STATUS_LABEL: Record<ZoneStatus, string> = {
  ok: "Bình thường", dry: "Khô", critical: "Nguy cấp", unknown: "Không rõ",
};

export const RULE_LABEL: Record<string, string> = {
  soil_dry: "Đất khô", soil_critical: "Đất khô nguy cấp", zone_unknown: "Mất dữ liệu zone",
  sensor_fault: "Cảm biến lỗi", fungal_risk: "Nguy cơ nấm", valve_ack_timeout: "Van không phản hồi",
};
export const SEVERITY_LABEL: Record<string, string> = { critical: "Nguy cấp", warning: "Cảnh báo", info: "Thông tin" };
export const COMMAND_STATUS_LABEL: Record<string, string> = {
  sent: "Đã gửi", acknowledged: "Đã xác nhận", completed: "Hoàn tất", failed: "Thất bại",
};
/** Chất lượng dùng được cho số liệu nghiệp vụ (khớp USABLE_QUALITIES của packages/shared). */
export const USABLE_QUALITIES = ["ok", "noisy_smoothed"];
export const isUsable = (q: string) => USABLE_QUALITIES.includes(q);

export const QUALITY_LABEL: Record<string, string> = {
  ok: "Tốt", noisy_smoothed: "Đã làm mượt", out_of_range: "Ngoài ngưỡng", stuck: "Bị kẹt",
  missing_signal: "Mất tín hiệu",
};
export const FAULT_LABEL: Record<string, string> = {
  none: "Không", dropout: "Mất tín hiệu", stuck: "Kẹt giá trị", out_of_range: "Ngoài ngưỡng", drift: "Trôi số",
};
export const SENSOR_TYPE_LABEL: Record<string, string> = {
  soil_moisture: "Độ ẩm đất", air_temperature: "Nhiệt độ KK", air_humidity: "Độ ẩm KK", light_intensity: "Ánh sáng",
};

export function fmt(v: number | null | undefined, digits = 1, unit = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}${unit}`;
}

/** 0..1 -> "37%". */
export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? "—" : fmt(v * 100, digits, "%"));

export function fmtDur(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} ph ${Math.round(sec % 60)} s`;
  return `${Math.floor(sec / 3600)} g ${Math.round((sec % 3600) / 60)} ph`;
}

export function fmtTime(iso: string | null | undefined, withDate = false): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const t = d.toLocaleTimeString("vi-VN", { hour12: false });
  return withDate ? `${d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" })} ${t}` : t;
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "chưa có";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 5) return "vừa xong";
  if (s < 60) return `${Math.round(s)} s trước`;
  if (s < 3600) return `${Math.round(s / 60)} ph trước`;
  return `${Math.round(s / 3600)} g trước`;
}

/** Mốc bắt đầu của khoảng `minutes` phút gần nhất. */
export const sinceIso = (minutes: number, now = Date.now()) => new Date(now - minutes * 60_000).toISOString();

/** Giờ ruộng HH:mm theo giờ Việt Nam, không phụ thuộc múi giờ máy người xem. */
export const fieldClockLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
