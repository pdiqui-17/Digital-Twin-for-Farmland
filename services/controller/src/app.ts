import express from "express";
import client from "prom-client";
import type { ListQuery, ReportStore } from "./adapters/ports";

export interface AppDeps {
  reports: ReportStore;
  registry?: client.Registry;
  ready?: () => boolean;
  /** Cấu hình + bộ đếm đang chạy cho GET /status. */
  status?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
}

/** ?since=<ISO>&zone=<id> (hoặc zoneId)&limit=<1..1000, mặc định 200>&status=open|closed. null = tham số sai. */
function listQuery(q: express.Request["query"]): ListQuery | null {
  const since = typeof q.since === "string" && q.since !== "" ? q.since : undefined;
  if (since && Number.isNaN(Date.parse(since))) return null;
  const z = q.zone ?? q.zoneId;
  const zoneId = typeof z === "string" && z !== "" ? z : undefined;
  const limit = Math.min(1000, Math.max(1, Number(q.limit ?? 200) || 200));
  if (q.status !== undefined && q.status !== "open" && q.status !== "closed") return null;
  return { since, zoneId, limit, status: q.status as ListQuery["status"] };
}

export function createApp({ reports, registry = new client.Registry(), ready = () => true, status = () => ({}) }: AppDeps) {
  const app = express();
  app.get("/healthz", (_q, r) => { r.json({ ok: true }); });
  app.get("/readyz", (_q, r) => { ready() ? r.json({ ready: true }) : r.status(503).json({ ready: false }); });
  app.get("/metrics", async (_q, r) => { r.set("Content-Type", registry.contentType); r.send(await registry.metrics()); });
  app.get("/status", async (_q, r) => { r.json(await status()); });

  app.get("/commands", async (req, res) => {
    const q = listQuery(req.query);
    if (!q) return void res.status(400).json({ error: "invalid_query" });
    res.json(await reports.listCommands(q));
  });

  // Cảnh báo có hoạt động trong khoảng: mở từ `since`, còn mở, hoặc đóng từ `since` (kể cả mở trước đó).
  app.get("/alerts", async (req, res) => {
    const q = listQuery(req.query);
    if (!q) return void res.status(400).json({ error: "invalid_query" });
    res.json(await reports.listAlerts(q));
  });

  return app;
}
