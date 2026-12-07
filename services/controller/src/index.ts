import client from "prom-client";
import { config, databaseUrl, irrigation, timeScale } from "./config";
import { Controller } from "./controller";
import { defaultRules } from "./domain/alerts";
import { HttpForecastSource, HttpTwinSource } from "./adapters/http";
import { LogCommandPublisher, MqttCommandPublisher } from "./adapters/mqtt";
import { ConsoleNotifier, TelegramNotifier } from "./adapters/notifier";
import { MemoryAlertStore, MemoryCommandStore, MemoryReportStore } from "./adapters/memory";
import type { AlertPublisher, AlertStore, CommandPublisher, CommandStore, Notifier, ReportStore } from "./adapters/ports";
import { createApp } from "./app";

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });
const cmdCounter = new client.Counter({ name: "controller_commands_total", help: "Lệnh van đã gửi", labelNames: ["action"], registers: [registry] });
const alertCounter = new client.Counter({ name: "controller_alerts_total", help: "Sự kiện cảnh báo", labelNames: ["rule", "state"], registers: [registry] });
const tickErrors = new client.Counter({ name: "controller_tick_errors_total", help: "Tick lỗi", registers: [registry] });
const predictions = new client.Counter({ name: "controller_predictions_total", help: "Lần hỏi dự đoán analytics: ok | none (chưa calibrate) | error", labelNames: ["result"], registers: [registry] });

async function main() {
  const memCommands = new MemoryCommandStore(), memAlerts = new MemoryAlertStore();
  let commandStore: CommandStore = memCommands;
  let alertStore: AlertStore = memAlerts;
  let reports: ReportStore = new MemoryReportStore(memCommands, memAlerts);
  if (config.store === "pg") {
    const { Pool } = await import("pg");
    const { PgCommandStore, PgAlertStore, PgReportStore } = await import("./adapters/pg");
    const pool = new Pool({ connectionString: databaseUrl() });
    commandStore = new PgCommandStore(pool);
    alertStore = new PgAlertStore(pool);
    reports = new PgReportStore(pool);
  }
  const rawPublisher: CommandPublisher = config.mqttUrl
    ? new MqttCommandPublisher(config.mqttUrl, config.mqttUsername, config.mqttPassword)
    : new LogCommandPublisher();
  const commandPublisher: CommandPublisher = { publish: async (c) => { await rawPublisher.publish(c); cmdCounter.inc({ action: c.action }); } };

  let alertPublisher: AlertPublisher = { publish: async () => {} };
  if (config.kafkaBrokers) {
    const { KafkaAlertPublisher } = await import("./adapters/kafka");
    alertPublisher = new KafkaAlertPublisher(config.kafkaBrokers.split(","));
  }
  const baseNotifier: Notifier = config.telegramToken && config.telegramChatId
    ? new TelegramNotifier(config.telegramToken, config.telegramChatId) : new ConsoleNotifier();
  const notifier: Notifier = { notify: async (e) => { alertCounter.inc({ rule: e.rule, state: e.state }); await baseNotifier.notify(e); } };

  const controller = new Controller({
    twin: new HttpTwinSource(config.twinUrl),
    commandPublisher, commandStore, alertStore, alertPublisher, notifier,
    irrigation, alertCooldownSec: config.alertCooldownSec, autoIrrigation: config.autoIrrigation,
    alertRules: defaultRules(config.confirm),
    forecast: config.predict ? new HttpForecastSource(config.analyticsUrl) : undefined,
    predictHours: config.predictHours,
    onPrediction: (result) => predictions.inc({ result }),
  });
  await controller.restore();

  let lastTickOk = false;
  let running = false;
  const tick = async () => {
    if (running) return; // tick trước chưa xong thì bỏ qua, tránh hai tick chồng nhau
    running = true;
    try { await controller.tick(); lastTickOk = true; }
    catch (e) { lastTickOk = false; tickErrors.inc(); console.error("tick error:", (e as Error).message); }
    finally { running = false; }
  };
  setInterval(() => void tick(), config.tickSec * 1000);
  void tick();

  const predictionCount = async () => {
    const m = await predictions.get();
    const out: Record<string, number> = { ok: 0, none: 0, error: 0 };
    for (const v of m.values) out[String(v.labels.result)] = v.value;
    return out;
  };
  const app = createApp({
    reports, registry, ready: () => lastTickOk,
    status: async () => ({
      store: config.store, timeScale, tickSec: config.tickSec, autoIrrigation: config.autoIrrigation,
      predict: config.predict, predictHours: config.predictHours, lastTickOk, predictions: await predictionCount(),
    }),
  });
  app.listen(config.port, () => console.log(`controller listening on :${config.port} (store=${config.store}, twin=${config.twinUrl}, mqtt=${config.mqttUrl ?? "log"})`
    + `\n  timeScale=${timeScale}x -> real seconds: tick=${config.tickSec} maxRun=${irrigation.maxRunSec} minRest=${irrigation.minRestSec}`
    + ` alertCooldown=${config.alertCooldownSec} ackTimeout=${irrigation.ackTimeoutSec}`
    + `\n  predict=${config.predict ? `on (${config.predictHours}h, ${config.analyticsUrl})` : "off"}`));
}
main().catch((e) => { console.error(e); process.exit(1); });
