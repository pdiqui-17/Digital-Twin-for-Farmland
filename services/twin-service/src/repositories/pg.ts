import type { Pool } from "pg";
import type { DataQuality, ZoneState } from "@digital-twin/shared";
import type { DataStats, HistoryPoint, HistoryQuery, HistoryRepository, TwinRepository } from "./types";

/** Bảng twin_state (db/migrations/003): chỉ Twin Service ghi. */
export class PgTwinRepository implements TwinRepository {
  constructor(private pool: Pool) {}
  async get(zoneId: string) {
    const r = await this.pool.query("SELECT state FROM twin_state WHERE zone_id = $1", [zoneId]);
    return (r.rows[0]?.state as ZoneState) ?? null;
  }
  async list() {
    const r = await this.pool.query("SELECT state FROM twin_state ORDER BY zone_id");
    return r.rows.map((x) => x.state as ZoneState);
  }
  async upsert(s: ZoneState) {
    await this.pool.query(
      `INSERT INTO twin_state (zone_id, farm_id, state, water_stress_index, fungal_risk_index, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (zone_id) DO UPDATE SET
         state = EXCLUDED.state,
         water_stress_index = EXCLUDED.water_stress_index,
         fungal_risk_index = EXCLUDED.fungal_risk_index,
         updated_at = EXCLUDED.updated_at`,
      [s.zoneId, s.farmId, JSON.stringify(s), s.derived.waterStress, s.derived.fungalRisk, s.updatedAt],
    );
  }
}

/** Đọc sensor_readings (db/migrations/002) do Processor (Role A) ghi. */
export class PgHistory implements HistoryRepository {
  constructor(private pool: Pool) {}
  async query(q: HistoryQuery): Promise<HistoryPoint[]> {
    const r = await this.pool.query(
      `SELECT ts, sensor_id, value, quality FROM sensor_readings
       WHERE zone_id = $1 AND sensor_type = $2
         AND ts >= COALESCE($3::timestamptz, '-infinity') AND ts <= COALESCE($4::timestamptz, 'infinity')
       ORDER BY ts DESC LIMIT $5`,
      [q.zoneId, q.type, q.from ?? null, q.to ?? null, q.limit],
    );
    return r.rows
      .map((x) => ({
        ts: new Date(x.ts).toISOString(),
        sensorId: x.sensor_id as string,
        value: Number(x.value),
        quality: x.quality as DataQuality,
      }))
      .reverse();
  }

  async stats(since: string): Promise<DataStats> {
    const c = await this.pool.query(
      `SELECT zone_id, sensor_type, quality, count(*)::int AS n FROM sensor_readings
       WHERE ts >= $1 GROUP BY zone_id, sensor_type, quality ORDER BY zone_id, sensor_type, quality`,
      [since],
    );
    const l = await this.pool.query(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY d) AS p50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY d) AS p95,
              max(d) AS max, count(*)::int AS n
       FROM (SELECT EXTRACT(EPOCH FROM (ingested_at - ts)) AS d FROM sensor_readings
             WHERE ts >= $1 AND ingested_at IS NOT NULL) t`,
      [since],
    );
    const x = l.rows[0];
    return {
      since,
      counts: c.rows.map((r) => ({ zoneId: r.zone_id, sensorType: r.sensor_type, quality: r.quality, count: r.n })),
      latency: x && x.n > 0 ? { p50: Number(x.p50), p95: Number(x.p95), max: Number(x.max), n: x.n } : null,
    };
  }
}
