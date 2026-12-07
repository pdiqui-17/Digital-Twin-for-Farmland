import type { Pool } from "pg";
import type { TwinAlertEvent, ValveCommandMessage } from "@digital-twin/shared";
import type { OpenAlertRow } from "../domain/alerts";
import type { CommandRecord, CommandStatus } from "../domain/valve";
import type { AlertRow, AlertStore, CommandRow, CommandStore, ListQuery, ReportStore } from "./ports";

/** Bảng commands (db/migrations/003). */
export class PgCommandStore implements CommandStore {
  constructor(private pool: Pool) {}

  async record(c: ValveCommandMessage) {
    await this.pool.query(
      `INSERT INTO commands (command_id, farm_id, zone_id, actuator_id, action, duration_sec, reason, issued_by, status, ts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'sent', $9)
       ON CONFLICT (command_id) DO NOTHING`,
      [c.commandId, c.farmId, c.zoneId, c.actuatorId ?? null, c.action, c.durationSec ?? null, c.reason ?? null, c.issuedBy, c.ts],
    );
  }

  async setStatus(commandId: string, status: CommandStatus, at: Date) {
    await this.pool.query(
      `UPDATE commands SET status = $2,
         acknowledged_at = CASE WHEN $2 = 'acknowledged' THEN $3::timestamptz ELSE acknowledged_at END
       WHERE command_id = $1`,
      [commandId, status, at.toISOString()],
    );
  }

  async latestPerZone(): Promise<CommandRecord[]> {
    const r = await this.pool.query(
      `SELECT DISTINCT ON (zone_id) command_id, farm_id, zone_id, actuator_id, action, duration_sec, reason, issued_by, status, ts
       FROM commands ORDER BY zone_id, ts DESC`,
    );
    return r.rows.map((x) => ({
      cmd: {
        commandId: x.command_id, farmId: x.farm_id, zoneId: x.zone_id, actuatorId: x.actuator_id ?? undefined,
        action: x.action, durationSec: x.duration_sec ?? undefined, reason: x.reason ?? undefined,
        issuedBy: x.issued_by, ts: new Date(x.ts).toISOString(),
      },
      status: x.status as CommandStatus,
    }));
  }
}

/**
 * Bảng alerts (db/migrations/003 + 005): một dòng cho mỗi vòng đời cảnh báo.
 * Sự kiện open chèn dòng (ts = lúc mở); sự kiện closed đặt closed_at.
 */
export class PgAlertStore implements AlertStore {
  constructor(private pool: Pool) {}

  async upsert(e: TwinAlertEvent) {
    if (e.state === "open") {
      await this.pool.query(
        `INSERT INTO alerts (alert_id, farm_id, zone_id, severity, category, message, metadata, ts, rule)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (alert_id) DO NOTHING`,
        [e.alertId, e.farmId, e.zoneId, e.severity, e.category, e.message, JSON.stringify({ value: e.value, ...e.metadata }), e.ts, e.rule],
      );
    } else {
      await this.pool.query(`UPDATE alerts SET closed_at = $2 WHERE alert_id = $1 AND closed_at IS NULL`, [e.alertId, e.ts]);
    }
  }

  async loadOpen(): Promise<OpenAlertRow[]> {
    const r = await this.pool.query(`SELECT alert_id, zone_id, rule, ts FROM alerts WHERE closed_at IS NULL AND rule IS NOT NULL`);
    return r.rows.map((x) => ({ alertId: x.alert_id, zoneId: x.zone_id, rule: x.rule, ts: new Date(x.ts).toISOString() }));
  }
}

const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

/** Đọc commands/alerts cho console (GET /commands, GET /alerts). */
export class PgReportStore implements ReportStore {
  constructor(private pool: Pool) {}

  async listCommands(q: ListQuery): Promise<CommandRow[]> {
    const r = await this.pool.query(
      `SELECT command_id, zone_id, action, duration_sec, reason, status, ts, acknowledged_at FROM commands
       WHERE ts >= COALESCE($1::timestamptz, '-infinity') AND ($2::text IS NULL OR zone_id = $2)
       ORDER BY ts DESC LIMIT $3`,
      [q.since ?? null, q.zoneId ?? null, q.limit],
    );
    return r.rows.map((x) => ({
      commandId: x.command_id, zoneId: x.zone_id, action: x.action, durationSec: x.duration_sec ?? null,
      reason: x.reason ?? null, status: x.status, ts: iso(x.ts)!, acknowledgedAt: iso(x.acknowledged_at),
    }));
  }

  async listAlerts(q: ListQuery): Promise<AlertRow[]> {
    // Cảnh báo có hoạt động trong khoảng: mở từ `since`, còn mở, hoặc đóng từ `since` (dù mở trước đó).
    const r = await this.pool.query(
      `SELECT alert_id, zone_id, severity, category, rule, message, metadata, ts, closed_at FROM alerts
       WHERE (ts >= COALESCE($1::timestamptz, '-infinity') OR closed_at IS NULL OR closed_at >= $1::timestamptz)
         AND ($2::text IS NULL OR zone_id = $2)
         AND ($4::text IS NULL OR ($4 = 'open') = (closed_at IS NULL))
       ORDER BY ts DESC LIMIT $3`,
      [q.since ?? null, q.zoneId ?? null, q.limit, q.status ?? null],
    );
    return r.rows.map((x) => {
      const v = x.metadata?.value;
      return {
        alertId: x.alert_id, zoneId: x.zone_id, severity: x.severity, category: x.category, rule: x.rule ?? null,
        message: x.message, value: typeof v === "number" ? v : null, ts: iso(x.ts)!, closedAt: iso(x.closed_at),
      };
    });
  }
}
