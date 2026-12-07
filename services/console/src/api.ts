import type { HourWeather } from "./lib/weatherProfile";
import type {
  AlertRow, CommandRow, ControllerStatus, DataStats, FaultMode, ForecastResult, HistoryPoint, ModelInfo,
  Schedule, SensorType, SimState, WhatIfResult, ZoneState,
} from "./types";

// Chỉ dùng đường dẫn tương đối /api/<svc>: dev do Vite proxy, cluster do nginx (Role C) proxy.
export type Svc = "twin" | "sim" | "analytics" | "controller";

export class ApiError extends Error {
  constructor(public svc: Svc, public status: number, public code: string) { super(`${svc} ${status} ${code}`); }
}

export async function call<T>(svc: Svc, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${svc}${path}`, body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(svc, 0, "network");
  }
  if (!res.ok) {
    let code = res.statusText || "error";
    try { const j = await res.json(); code = j.error ?? code; } catch { /* không phải JSON */ }
    throw new ApiError(svc, res.status, String(code));
  }
  return (await res.json()) as T;
}

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const api = {
  zones: () => call<ZoneState[]>("twin", "/zones"),
  history: (zoneId: string, metric: SensorType, from?: string, limit = 2000) =>
    call<{ points: HistoryPoint[] }>("twin", `/zones/${zoneId}/history${qs({ metric, from, limit })}`).then((r) => r.points),
  dataStats: (minutes: number) => call<DataStats>("twin", `/stats/data${qs({ minutes })}`),

  simState: () => call<SimState>("sim", "/simulation/state"),
  setDrought: (droughtMode: boolean) => call<unknown>("sim", "/simulation/scenario", { droughtMode }),
  injectFault: (sensorId: string, mode: FaultMode) => call<unknown>("sim", "/simulation/faults", { sensorId, mode }),
  clearFaults: () => call<unknown>("sim", "/simulation/faults", { clearAll: true }),
  valve: (zoneId: string, action: "open" | "close", durationSec?: number) =>
    call<unknown>("sim", "/simulation/valve", { zoneId, action, durationSec }),

  model: () => call<ModelInfo>("analytics", "/model"),
  forecast: (b: { zoneId: string; moisture: number; horizonHours: number; temp?: number; humidity?: number; light?: number; weather?: HourWeather[]; optimalMin?: number; optimalMax?: number }) =>
    call<ForecastResult>("analytics", "/forecast", b),
  whatIf: (b: { zoneId: string; moisture: number; horizonHours: number; schedules: Schedule[]; temp?: number; humidity?: number; light?: number; weather?: HourWeather[]; optimalMin?: number; optimalMax?: number }) =>
    call<WhatIfResult>("analytics", "/whatif", b),

  commands: (since?: string, limit = 500) => call<CommandRow[]>("controller", `/commands${qs({ since, limit })}`),
  alerts: (since?: string, limit = 500) => call<AlertRow[]>("controller", `/alerts${qs({ since, limit })}`),
  controllerStatus: () => call<ControllerStatus>("controller", "/status"),

  health: (svc: Svc) => fetch(`/api/${svc}/healthz`).then((r) => r.ok).catch(() => false),
};

/** SSE của twin: event "zone" mang ZoneState; heartbeat 15 s. EventSource tự kết nối lại. */
export const openStream = () => new EventSource("/api/twin/stream");

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "weather_unavailable") return "Không lấy được dữ liệu thời tiết, thử lại sau.";
    if (e.status === 0) return `Không kết nối được ${e.svc}.`;
    if (e.status === 404) return `${e.svc}: không tìm thấy (${e.code}).`;
    if (e.status === 400) return `${e.svc}: dữ liệu gửi lên không hợp lệ (${e.code}).`;
    return `${e.svc} lỗi ${e.status}: ${e.code}`;
  }
  return e instanceof Error ? e.message : String(e);
}
