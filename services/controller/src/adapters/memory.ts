import type { TwinAlertEvent, ValveCommandMessage } from "@digital-twin/shared";
import type { OpenAlertRow } from "../domain/alerts";
import type { CommandRecord, CommandStatus } from "../domain/valve";
import type { AlertPublisher, AlertRow, AlertStore, CommandPublisher, CommandRow, CommandStore, ListQuery, Notifier, ReportStore } from "./ports";

export class MemoryCommandStore implements CommandStore, CommandPublisher {
  commands: ValveCommandMessage[] = [];
  published: ValveCommandMessage[] = [];
  status = new Map<string, CommandStatus>();
  ackAt = new Map<string, string>();
  async record(c: ValveCommandMessage) { this.commands.push(c); this.status.set(c.commandId, "sent"); }
  async publish(c: ValveCommandMessage) { this.published.push(c); }
  async setStatus(commandId: string, s: CommandStatus, at?: Date) {
    if (!this.status.has(commandId)) return;
    this.status.set(commandId, s);
    if (s === "acknowledged" && at) this.ackAt.set(commandId, at.toISOString());
  }
  async latestPerZone(): Promise<CommandRecord[]> {
    const last = new Map<string, ValveCommandMessage>();
    for (const c of this.commands) {
      const prev = last.get(c.zoneId);
      if (!prev || Date.parse(c.ts) >= Date.parse(prev.ts)) last.set(c.zoneId, c);
    }
    return [...last.values()].map((cmd) => ({ cmd, status: this.status.get(cmd.commandId) ?? "sent" }));
  }
}

export class MemoryAlertStore implements AlertStore, AlertPublisher, Notifier {
  rows = new Map<string, TwinAlertEvent>();
  closedAt = new Map<string, string>();
  history: TwinAlertEvent[] = [];
  async upsert(e: TwinAlertEvent) {
    const prev = this.rows.get(e.alertId);
    if (prev && e.state === "closed" && prev.state === "open") this.closedAt.set(e.alertId, e.ts);
    // Giống bảng alerts: dòng giữ nội dung lúc mở, sự kiện closed chỉ đánh dấu đã đóng.
    this.rows.set(e.alertId, prev && e.state === "closed" ? { ...prev, state: "closed" } : e);
    this.history.push(e);
  }
  async loadOpen(): Promise<OpenAlertRow[]> {
    return [...this.rows.values()].filter((e) => e.state === "open").map((e) => ({ alertId: e.alertId, zoneId: e.zoneId, rule: e.rule, ts: e.ts }));
  }
  async publish() {}
  async notify() {}
}

const pick = <T extends { ts: string; zoneId: string }>(rows: T[], q: ListQuery, keep: (r: T) => boolean = () => false) =>
  rows
    .filter((r) => (!q.since || Date.parse(r.ts) >= Date.parse(q.since) || keep(r)) && (!q.zoneId || r.zoneId === q.zoneId))
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
    .slice(0, q.limit);

/** ReportStore đọc từ hai store bộ nhớ (STORE=memory và test). */
export class MemoryReportStore implements ReportStore {
  constructor(private cmds: MemoryCommandStore, private alerts: MemoryAlertStore) {}
  async listCommands(q: ListQuery): Promise<CommandRow[]> {
    return pick(this.cmds.commands.map((c) => ({
      commandId: c.commandId, zoneId: c.zoneId, action: c.action, durationSec: c.durationSec ?? null, reason: c.reason ?? null,
      status: this.cmds.status.get(c.commandId) ?? "sent", ts: c.ts, acknowledgedAt: this.cmds.ackAt.get(c.commandId) ?? null,
    })), q);
  }
  async listAlerts(q: ListQuery): Promise<AlertRow[]> {
    return pick([...this.alerts.rows.values()].map((e) => ({
      alertId: e.alertId, zoneId: e.zoneId, severity: e.severity, category: e.category, rule: e.rule, message: e.message,
      value: e.value, ts: e.ts, closedAt: this.alerts.closedAt.get(e.alertId) ?? null,
    })).filter((r) => !q.status || (q.status === "open") === (r.closedAt === null)), q, (r) => r.closedAt === null || (!!q.since && Date.parse(r.closedAt) >= Date.parse(q.since)));
  }
}
