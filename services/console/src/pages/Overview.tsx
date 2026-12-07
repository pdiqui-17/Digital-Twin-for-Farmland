import { useData } from "../data";
import { Card, Chip, Empty, ErrorNote, Kpi, PageHead, RangePicker } from "../components/ui";
import { ZoneCard } from "../components/ZoneCard";
import { COMMAND_STATUS_LABEL, RULE_LABEL, SEVERITY_LABEL, ago, fmt, fmtTime, zoneShort } from "../lib/format";
import { irrigationRuns, mean } from "../lib/stats";

export function Overview() {
  const { zoneList, alerts, commands, ctrlError, sim, now, rangeMin } = useData();
  const open = alerts.filter((a) => !a.closedAt);
  const valvesOpen = zoneList.filter((z) => z.valve.state === "open").length;
  const okCount = zoneList.filter((z) => z.status === "ok").length;
  const runs = irrigationRuns(commands, now);
  const avg = mean(zoneList.map((z) => z.metrics.soilMoisture).filter((v): v is number => v !== null));

  return (
    <>
      <PageHead title="Tổng quan" sub={`Trạng thái nông trại theo thời gian thực · số liệu thống kê trong ${rangeMin >= 60 ? `${rangeMin / 60} giờ` : `${rangeMin} phút`} gần nhất`}>
        <RangePicker />
      </PageHead>

      <div className="kpis">
        <Kpi label="Khu bình thường" value={`${okCount}/${zoneList.length || 4}`} tone={okCount === zoneList.length ? "ok" : "warn"} />
        <Kpi label="Cảnh báo đang mở" value={open.length} tone={open.some((a) => a.severity === "critical") ? "crit" : open.length ? "warn" : "ok"} />
        <Kpi label="Van đang mở" value={valvesOpen} tone={valvesOpen ? "ok" : "muted"} />
        <Kpi label="Lượt tưới" value={runs.length} sub="trong khoảng đã chọn" />
        <Kpi label="Độ ẩm đất TB" value={fmt(avg, 1, "%")} sub={sim?.droughtMode ? <Chip tone="warn">Đang bật hạn hán</Chip> : "Thời tiết bình thường"} />
      </div>

      <div className="grid-main">
        <div className="zone-grid">
          {zoneList.length === 0 ? <Empty>Đang chờ dữ liệu từ twin-service…</Empty> : zoneList.map((z) => <ZoneCard key={z.zoneId} z={z} />)}
        </div>
        <div className="stack">
          <Card title="Cảnh báo đang mở" extra={<Chip tone={open.length ? "crit" : "ok"}>{open.length}</Chip>}>
            {ctrlError ? <ErrorNote>{ctrlError}</ErrorNote> : open.length === 0 ? <Empty>Không có cảnh báo nào đang mở.</Empty> : (
              <ul className="list">
                {open.slice(0, 8).map((a) => (
                  <li key={a.alertId} className={`sev-${a.severity}`}>
                    <div className="row-between">
                      <strong>Khu {zoneShort(a.zoneId)} · {RULE_LABEL[a.rule ?? ""] ?? a.rule}</strong>
                      <Chip tone={a.severity === "critical" ? "crit" : "warn"}>{SEVERITY_LABEL[a.severity] ?? a.severity}</Chip>
                    </div>
                    <div className="muted small">{a.message} · mở {ago(a.ts, now)}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Lệnh van gần đây">
            {ctrlError ? <ErrorNote>{ctrlError}</ErrorNote> : commands.length === 0 ? <Empty>Chưa có lệnh nào trong khoảng này.</Empty> : (
              <ul className="list">
                {commands.slice(0, 8).map((c) => (
                  <li key={c.commandId}>
                    <div className="row-between">
                      <strong>{fmtTime(c.ts)} · Khu {zoneShort(c.zoneId)}</strong>
                      <span>
                        <Chip tone={c.action === "open" ? "info" : "muted"}>{c.action === "open" ? "Mở" : "Đóng"}</Chip>{" "}
                        <Chip tone={c.status === "failed" ? "crit" : c.status === "sent" ? "warn" : "ok"}>{COMMAND_STATUS_LABEL[c.status]}</Chip>
                      </span>
                    </div>
                    <div className="muted small">{c.reason ?? "—"}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
