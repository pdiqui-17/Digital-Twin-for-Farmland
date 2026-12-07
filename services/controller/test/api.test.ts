import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { TwinAlertEvent, ValveCommandMessage } from "@digital-twin/shared";
import { createApp } from "../src/app";
import { MemoryAlertStore, MemoryCommandStore, MemoryReportStore } from "../src/adapters/memory";
import { at } from "./helpers";

const cmd = (id: string, zoneId: string, min: number, action: "open" | "close" = "open"): ValveCommandMessage => ({
  commandId: id, farmId: "farm-01", zoneId, action, durationSec: action === "open" ? 600 : undefined,
  reason: action === "open" ? "soil_dry" : "moisture_target", issuedBy: "controller", ts: at(min).toISOString(),
});
const alert = (id: string, zoneId: string, min: number, state: "open" | "closed"): TwinAlertEvent => ({
  alertId: id, farmId: "farm-01", zoneId, severity: "warning", category: "drought", message: "Đất khô",
  rule: "soil_dry", state, value: 40, ts: at(min).toISOString(),
});

let server: Server, base: string, cmds: MemoryCommandStore, alerts: MemoryAlertStore;
beforeEach(async () => {
  cmds = new MemoryCommandStore();
  alerts = new MemoryAlertStore();
  server = createApp({ reports: new MemoryReportStore(cmds, alerts), status: async () => ({ predict: true }) }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("GET /commands", () => {
  it("mới nhất trước, lọc zone/since, kèm trạng thái và lúc xác nhận", async () => {
    await cmds.record(cmd("c1", "zone-A", 0));
    await cmds.record(cmd("c2", "zone-B", 5));
    await cmds.record(cmd("c3", "zone-A", 10, "close"));
    await cmds.setStatus("c1", "acknowledged", at(1));
    const all = await (await fetch(`${base}/commands`)).json();
    expect(all.map((c: { commandId: string }) => c.commandId)).toEqual(["c3", "c2", "c1"]);
    expect(all[2]).toMatchObject({ status: "acknowledged", acknowledgedAt: at(1).toISOString(), durationSec: 600 });
    const a = await (await fetch(`${base}/commands?zone=zone-A&since=${at(5).toISOString()}`)).json();
    expect(a.map((c: { commandId: string }) => c.commandId)).toEqual(["c3"]);
    expect((await fetch(`${base}/commands?since=abc`)).status).toBe(400);
    expect((await (await fetch(`${base}/commands?zoneId=zone-B`)).json())).toHaveLength(1);
  });
});

describe("GET /alerts", () => {
  it("có closedAt khi đã đóng; cảnh báo còn mở trả về dù mở trước since", async () => {
    await alerts.upsert(alert("a0", "zone-D", 2, "open"));
    await alerts.upsert(alert("a0", "zone-D", 12, "closed")); // mở trước since, đóng trong khoảng -> có
    await alerts.upsert(alert("a1", "zone-A", 0, "open"));
    await alerts.upsert(alert("a2", "zone-B", 1, "open"));
    await alerts.upsert(alert("a2", "zone-B", 4, "closed"));
    await alerts.upsert(alert("a3", "zone-C", 20, "open"));
    const all = await (await fetch(`${base}/alerts`)).json();
    expect(all.find((x: { alertId: string }) => x.alertId === "a2").closedAt).toBe(at(4).toISOString());
    const recent = await (await fetch(`${base}/alerts?since=${at(10).toISOString()}`)).json();
    expect(recent.map((x: { alertId: string }) => x.alertId).sort()).toEqual(["a0", "a1", "a3"]);
    const open = await (await fetch(`${base}/alerts?status=open&zoneId=zone-A`)).json();
    expect(open.map((x: { alertId: string }) => x.alertId)).toEqual(["a1"]);
    expect((await fetch(`${base}/alerts?status=bogus`)).status).toBe(400);
  });
});

describe("GET /status", () => {
  it("trả về cấu hình đang chạy", async () => {
    expect(await (await fetch(`${base}/status`)).json()).toEqual({ predict: true });
  });
});
