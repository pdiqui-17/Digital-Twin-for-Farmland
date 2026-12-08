// Dạng dữ liệu các service trả về (khớp packages/shared/src/twin.ts và route của từng service).

export type ZoneStatus = "ok" | "dry" | "critical" | "unknown";
export type SensorType = "soil_moisture" | "air_temperature" | "air_humidity" | "light_intensity";

export interface SensorReading { type: SensorType; value: number; unit: string; ts: string; quality: string; }

export interface ZoneState {
  zoneId: string;
  farmId: string;
  updatedAt: string;
  lastDataAt: string | null;
  sensors: Record<string, SensorReading>;
  metrics: { soilMoisture: number | null; airTemperature: number | null; airHumidity: number | null; lightIntensity: number | null };
  derived: { waterStress: number | null; fungalRisk: number | null; fungalAccumMin: number };
  valve: { state: "open" | "closed" | "unknown"; ts: string | null; lastCommandId?: string };
  status: ZoneStatus;
  thresholds: {
    optimalLow: number; optimalHigh: number; dryBelow: number; criticalBelow: number;
    wiltingPoint: number; fieldCapacity: number; staleAfterSec: number;
  };
  faultySensors: string[];
}

export type FaultMode = "none" | "dropout" | "stuck" | "out_of_range" | "drift";

export interface SimState {
  farmId: string;
  /** Giờ ruộng (đồng hồ ảo, ISO UTC); vắng với simulator bản cũ */
  virtualClock?: string;
  /** Giờ ruộng là ban ngày (6h–18h giờ VN), do simulator tính */
  isDaytime?: boolean;
  droughtMode: boolean;
  mqttConnected: boolean;
  totalSensors: number;
  activeFaults: { sensorId: string; zoneId: string; faultMode: FaultMode }[];
  weather: { temperatureCelsius: number; humidityPercent: number; lightLux: number; precipitationMmPerHour: number; source: string } | null;
  zones: {
    zoneId: string; name: string; cropType: string; soilType: string;
    rootSoilMoisture: number; surfaceMoisture: number; airTemperature: number; airHumidity: number; lightIntensityLux: number;
    valve: { actuatorId: string; state: "open" | "closed"; flowRateLpm: number };
  }[];
}

export interface HistoryPoint { ts: string; sensorId: string; value: number; quality: string; }

export interface CommandRow {
  commandId: string; zoneId: string; action: "open" | "close"; durationSec: number | null; reason: string | null;
  status: "sent" | "acknowledged" | "completed" | "failed"; ts: string; acknowledgedAt: string | null;
}

export interface AlertRow {
  alertId: string; zoneId: string; severity: "info" | "warning" | "critical"; category: string; rule: string | null;
  message: string; value: number | null; ts: string; closedAt: string | null;
}

export interface ControllerStatus {
  store?: string; timeScale?: number; tickSec?: number; autoIrrigation?: boolean; predict?: boolean; predictHours?: number;
  lastTickOk?: boolean; predictions?: { ok: number; none: number; error: number };
}

export interface DataStats {
  since: string;
  counts: { zoneId: string; sensorType: SensorType; quality: string; count: number }[];
  latency: { p50: number; p95: number; max: number; n: number } | null;
}

export interface Window { startHour: number; durationHours: number; }
export interface Schedule { name: string; windows: Window[]; }
export interface Scenario {
  name: string; trajectory: { hour: number; moisture: number }[];
  minMoisture: number; finalMoisture: number; hoursBelowOptimal: number; hoursBelowWiltingPoint: number;
  stressHours: number; irrigationHours: number;
}
export interface WhatIfResult { scenarios: Scenario[]; best: string | null; }
export interface ForecastResult { calibrated: boolean; points: { hour: number; moisture: number }[]; }
export interface ModelInfo { params: Record<string, number>; fit: unknown; zones: Record<string, unknown>; }
