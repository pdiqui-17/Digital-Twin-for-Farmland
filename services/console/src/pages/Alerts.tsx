import { useState } from "react";
import { inFilter, useData } from "../data";
import { BarChart } from "../components/charts";
import { Card, Chip, Empty, ErrorNote, Kpi, PageHead, RangePicker, Segmented, ZoneFilter } from "../components/ui";
import { RULE_LABEL, SEVERITY_LABEL, ZONES, fmtDur, fmtTime, zoneShort } from "../lib/format";
import { alertDurationSec, countBy, mean } from "../lib/stats";

type SevFilter = "all" | "critical" | "warning" | "info";

export function Alerts() {
  const { alerts, zoneFilter, now, ctrlError } = useData();
  const [sev, setSev] = useState<SevFilter>("all");
  const [onlyOpen, setOnlyOpen] = useState(false);
  const rows = alerts
    .filter((a) => inFilter(zoneFilter, a.zoneId) && (sev === "all" || a.severity === sev))
    .sort((a, b) => Number(!!a.closedAt) - Number(!!b.closedAt) || Date.parse(b.ts) - Date.parse(a.ts));
  const open = rows.filter((a) => !a.closedAt);
  const closed = rows.filter((a) => a.closedAt);
  const byRule = countBy(rows, (a) => a.rule ?? "khác");
  const rules = Object.keys(byRule).sort((a, b) => byRule[b] - byRule[a]);
  const top = rules[0];
  const zonesShown = ZONES.filter((z) => inFilter(zoneFilter, z));
  const shown = onlyOpen ? open : rows;

  return (
    <>
      <PageHead title="Cảnh báo" sub="Vòng đời cảnh báo do controller phát: mở khi vượt ngưỡng, đóng khi hết sự cố.">
        <ZoneFilter />
        <RangePicker />
      </PageHead>
      {ctrlError && <ErrorNote>Không đọc được controller: {ctrlError}</ErrorNote>}

      <div className="kpis">
        <Kpi label="Đang mở" value={open.length} tone={open.some((a) => a.severity === "critical") ? "crit" : open.length ? "warn" : "ok"} />
        <Kpi label="Đã đóng trong khoảng" value={closed.length} />
        <Kpi label="Thời gian mở TB" value={fmtDur(mean(closed.map((a) => alertDurationSec(a, now))))} sub="các cảnh báo đã đóng" />
        <Kpi label="Luật kích hoạt nhiều nhất" value={top ? RULE_LABEL[top] ?? top : "—"} sub={top ? `${byRule[top]} lần` : undefined} />
      </div>

      <div className="grid-2">
        <Card title="Số cảnh báo theo luật">
          {rules.length === 0 ? <Empty>Không có cảnh báo trong khoảng này.</Empty> : (
            <BarChart horizontal labels={rules.map((r) => RULE_LABEL[r] ?? r)} datasets={[{ label: "Số lần", data: rules.map((r) => byRule[r]), color: "#d97706" }]} />
          )}
        </Card>
        <Card title="Cảnh báo theo khu và mức độ">
          <BarChart
            stacked labels={zonesShown.map((z) => `Khu ${zoneShort(z)}`)}
            datasets={[
              { label: "Nguy cấp", data: zonesShown.map((z) => rows.filter((a) => a.zoneId === z && a.severity === "critical").length), color: "#dc2626" },
              { label: "Cảnh báo", data: zonesShown.map((z) => rows.filter((a) => a.zoneId === z && a.severity === "warning").length), color: "#d97706" },
              { label: "Thông tin", data: zonesShown.map((z) => rows.filter((a) => a.zoneId === z && a.severity === "info").length), color: "#64748b" },
            ]}
          />
        </Card>
      </div>

      <Card title="Danh sách cảnh báo" extra={
        <div className="btn-row tight">
          <Segmented<SevFilter> value={sev} onChange={setSev} options={[
            { value: "all", label: "Mọi mức" }, { value: "critical", label: "Nguy cấp" }, { value: "warning", label: "Cảnh báo" }, { value: "info", label: "Thông tin" },
          ]} />
          <label className="small check"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Chỉ đang mở</label>
        </div>
      }>
        {shown.length === 0 ? <Empty>Không có cảnh báo phù hợp.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Mở lúc</th><th>Khu</th><th>Mức độ</th><th>Luật</th><th>Nội dung</th><th>Đóng lúc</th><th className="r">Thời lượng</th><th>Trạng thái</th></tr></thead>
              <tbody>
                {shown.slice(0, 200).map((a) => (
                  <tr key={a.alertId} className={a.closedAt ? "" : `open sev-${a.severity}`}>
                    <td className="num">{fmtTime(a.ts, true)}</td>
                    <td>Khu {zoneShort(a.zoneId)}</td>
                    <td><Chip tone={a.severity === "critical" ? "crit" : a.severity === "warning" ? "warn" : "muted"}>{SEVERITY_LABEL[a.severity] ?? a.severity}</Chip></td>
                    <td>{RULE_LABEL[a.rule ?? ""] ?? a.rule ?? "—"}</td>
                    <td className="msg">{a.message}</td>
                    <td className="num">{a.closedAt ? fmtTime(a.closedAt, true) : "—"}</td>
                    <td className="r num">{fmtDur(alertDurationSec(a, now))}</td>
                    <td>{a.closedAt ? <Chip tone="muted">Đã đóng</Chip> : <Chip tone="crit">Đang mở</Chip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
