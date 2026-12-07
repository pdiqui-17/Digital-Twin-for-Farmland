import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { inFilter, useData } from "../data";
import { BarChart, DonutChart, LineChart } from "../components/charts";
import { HistoryForecast } from "../components/HistoryForecast";
import { WhatIf } from "../components/WhatIf";
import { Card, Chip, Empty, ErrorNote, Kpi, Note, PageHead, RangePicker, ZoneFilter } from "../components/ui";
import { COMMAND_STATUS_LABEL, ZONES, fmt, fmtDur, fmtTime, pct, zoneColor, zoneShort } from "../lib/format";
import {
  CLOSE_REASON_LABEL, OPEN_REASON_LABEL, ackLatencySec, irrigationRuns, mean, secondsBelow, type CloseReason,
} from "../lib/stats";
import { useMoistureHistory } from "../lib/useMoistureHistory";
import type { ModelInfo } from "../types";

const CLOSE_COLORS: Record<CloseReason, string> = {
  target: "#16a34a", max_run: "#d97706", data_lost: "#dc2626", ack_timeout: "#8a5cc2", auto: "#2a78b8", other: "#94a3b8",
};

export function Irrigation() {
  const { commands, zones, zoneFilter, now, ctrlStatus, ctrlError, truth } = useData();
  const { data: hist, error: histError } = useMoistureHistory();
  const [model, setModel] = useState<ModelInfo | null>(null);
  useEffect(() => { api.model().then(setModel).catch(() => setModel(null)); }, []);

  const zonesShown = ZONES.filter((z) => inFilter(zoneFilter, z));
  const cmds = commands.filter((c) => inFilter(zoneFilter, c.zoneId));
  const runs = useMemo(() => irrigationRuns(cmds, now), [cmds, now]);
  const opens = cmds.filter((c) => c.action === "open");
  const byPrediction = runs.filter((r) => r.openReason === "prediction").length;
  const acks = cmds.map(ackLatencySec).filter((v): v is number => v !== null);
  const scale = ctrlStatus?.timeScale ?? 1;

  const below = zonesShown.map((z) => {
    const th = zones[z]?.thresholds.dryBelow;
    return th === undefined ? 0 : secondsBelow(hist[z] ?? [], th, now);
  });
  const totalBelow = below.reduce((a, b) => a + b, 0);
  const totalWater = runs.reduce((a, r) => a + r.durationSec, 0);

  const closeCounts = runs.reduce<Record<string, number>>((acc, r) => {
    if (r.closeReason) acc[r.closeReason] = (acc[r.closeReason] ?? 0) + 1;
    return acc;
  }, {});
  const closeKeys = (Object.keys(CLOSE_REASON_LABEL) as CloseReason[]).filter((k) => closeCounts[k]);

  // Twin so với ground truth của simulator (rootSoilMoisture), lấy mẫu từ lúc mở trang.
  const [truthZone, setTruthZone] = useState("zone-A");
  const tz = zoneFilter.length === 1 ? zoneFilter[0] : truthZone;
  const tPoints = truth[tz] ?? [];
  const errOf = (z: string) => mean((truth[z] ?? []).filter((p) => p.twin !== null).map((p) => Math.abs((p.twin as number) - p.truth)));

  const preds = ctrlStatus?.predictions;
  const predTotal = preds ? preds.ok + preds.none + preds.error : 0;
  const calibrated = model ? Object.keys(model.zones) : [];

  return (
    <>
      <PageHead title="Tưới & dự đoán" sub="Hiệu quả tưới, độ chính xác twin, dự đoán của controller và mô phỏng lịch tưới.">
        <ZoneFilter />
        <RangePicker />
      </PageHead>
      {ctrlError && <ErrorNote>Không đọc được controller: {ctrlError}</ErrorNote>}

      <div className="kpis">
        <Kpi label="Số lượt tưới" value={runs.length} sub={`${opens.length} lệnh mở`} />
        <Kpi label="Tổng thời gian tưới" value={fmtDur(totalWater)} sub={scale > 1 ? `≈ ${fmtDur(totalWater * scale)} giờ ruộng` : undefined} />
        <Kpi label="Thời gian dưới ngưỡng khô" value={fmtDur(totalBelow)} tone={totalBelow > 0 ? "warn" : "ok"} sub={scale > 1 ? `≈ ${fmtDur(totalBelow * scale)} giờ ruộng` : "cộng các khu"} />
        <Kpi label="Mở van do dự đoán" value={runs.length ? pct(byPrediction / runs.length) : "—"} sub={`${byPrediction}/${runs.length} lượt`} />
        <Kpi label="Trễ xác nhận van TB" value={fmt(mean(acks), 2, " s")} sub={`${acks.length} lệnh đã xác nhận`} />
      </div>

      <div className="grid-2">
        <Card title="Thời gian dưới ngưỡng khô theo khu (phút thật)">
          {histError ? <ErrorNote>{histError}</ErrorNote> : (
            <BarChart labels={zonesShown.map((z) => `Khu ${zoneShort(z)}`)} datasets={[{ label: "Phút", data: below.map((s) => +(s / 60).toFixed(1)), color: zonesShown.map(zoneColor) }]} />
          )}
        </Card>
        <Card title="Lượt tưới theo khu">
          <BarChart
            labels={zonesShown.map((z) => `Khu ${zoneShort(z)}`)}
            datasets={[
              { label: "Dưới ngưỡng", data: zonesShown.map((z) => runs.filter((r) => r.zoneId === z && r.openReason === "threshold").length), color: "#15803d" },
              { label: "Theo dự đoán", data: zonesShown.map((z) => runs.filter((r) => r.zoneId === z && r.openReason === "prediction").length), color: "#2a78b8" },
              { label: "Khác", data: zonesShown.map((z) => runs.filter((r) => r.zoneId === z && r.openReason === "other").length), color: "#94a3b8" },
            ]}
            stacked
          />
        </Card>
      </div>

      <div className="grid-3-1">
        <Card title="Độ ẩm twin so với thực tế (simulator)" extra={zoneFilter.length !== 1 && (
          <select value={truthZone} onChange={(e) => setTruthZone(e.target.value)} aria-label="Khu">
            {ZONES.map((x) => <option key={x} value={x}>Khu {zoneShort(x)}</option>)}
          </select>
        )}>
          {tPoints.length < 2 ? <Empty>Đang lấy mẫu… (mỗi 3 giây, tính từ lúc mở trang)</Empty> : (
            <LineChart
              yLabel="Độ ẩm đất (%)"
              series={[
                { label: "Thực tế (ground truth)", color: "#0f172a", points: tPoints.map((p) => ({ x: p.t, y: p.truth })) },
                { label: "Twin (đo được)", color: zoneColor(tz), dashed: true, points: tPoints.map((p) => ({ x: p.t, y: p.twin })) },
              ]}
            />
          )}
        </Card>
        <Card title="Sai số twin (MAE)">
          <table>
            <thead><tr><th>Khu</th><th className="r">MAE</th><th className="r">Mẫu</th></tr></thead>
            <tbody>
              {ZONES.map((z) => (
                <tr key={z}><td>Khu {zoneShort(z)}</td><td className="r num">{fmt(errOf(z), 2, " %")}</td><td className="r num">{truth[z]?.length ?? 0}</td></tr>
              ))}
            </tbody>
          </table>
          <Note>Trung bình |twin − thực tế| của độ ẩm đất. Tăng khi cảm biến độ ẩm bị tiêm lỗi.</Note>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Lý do đóng van">
          {closeKeys.length === 0 ? <Empty>Chưa có lượt tưới nào kết thúc trong khoảng này.</Empty> : (
            <DonutChart labels={closeKeys.map((k) => CLOSE_REASON_LABEL[k])} data={closeKeys.map((k) => closeCounts[k])} colors={closeKeys.map((k) => CLOSE_COLORS[k])} />
          )}
        </Card>
        <Card title="Dự đoán của controller" extra={calibrated.length ? <Chip tone="ok">Đã hiệu chỉnh {calibrated.length} khu</Chip> : <Chip tone="warn">Mô hình chưa hiệu chỉnh</Chip>}>
          {!ctrlStatus ? <Empty>Không đọc được trạng thái controller.</Empty> : (
            <>
              <dl className="kv">
                <div><dt>Dự đoán</dt><dd>{ctrlStatus.predict ? `Bật (${ctrlStatus.predictHours} giờ ruộng tới)` : "Tắt"}</dd></div>
                <div><dt>Tưới tự động</dt><dd>{ctrlStatus.autoIrrigation ? "Bật" : "Tắt"}</dd></div>
                <div><dt>Có kết quả</dt><dd className="num">{preds?.ok ?? 0}</dd></div>
                <div><dt>Chưa hiệu chỉnh</dt><dd className="num">{preds?.none ?? 0}</dd></div>
                <div><dt>Lỗi gọi analytics</dt><dd className="num">{preds?.error ?? 0}</dd></div>
              </dl>
              {predTotal > 0 && (
                <BarChart horizontal height={110} labels={["Lần hỏi"]} stacked datasets={[
                  { label: "Có kết quả", data: [preds!.ok], color: "#16a34a" },
                  { label: "Chưa hiệu chỉnh", data: [preds!.none], color: "#d97706" },
                  { label: "Lỗi", data: [preds!.error], color: "#dc2626" },
                ]} />
              )}
              <Note>
                Bộ đếm tính từ lúc controller khởi động. Khi mô hình chưa hiệu chỉnh, controller chỉ mở van theo ngưỡng.
                Hiệu chỉnh: <code>npm run export-samples</code> rồi gửi kết quả tới <code>POST /model/calibrate</code> của analytics.
              </Note>
            </>
          )}
        </Card>
      </div>

      <div className="grid-2">
        <HistoryForecast />
        <WhatIf />
      </div>

      <Card title="Lượt tưới" extra={<span className="muted small">{runs.length} lượt</span>}>
        {runs.length === 0 ? <Empty>Chưa có lượt tưới nào trong khoảng này.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Mở lúc</th><th>Khu</th><th>Lý do mở</th><th className="r">Thời lượng</th><th>Lý do đóng</th><th>Trạng thái mở</th><th className="r">Trễ xác nhận</th></tr></thead>
              <tbody>
                {runs.slice(0, 100).map((r) => (
                  <tr key={r.open.commandId}>
                    <td className="num">{fmtTime(r.open.ts, true)}</td>
                    <td>Khu {zoneShort(r.zoneId)}</td>
                    <td><Chip tone={r.openReason === "prediction" ? "info" : "ok"}>{OPEN_REASON_LABEL[r.openReason]}</Chip> <span className="muted small">{r.open.reason}</span></td>
                    <td className="r num">{fmtDur(r.durationSec)}{r.running && <span className="muted"> (đang chạy)</span>}</td>
                    <td>{r.closeReason ? <span title={r.close?.reason ?? (r.closeReason === "auto" ? `hết ${r.open.durationSec}s của lệnh mở` : "")}>{CLOSE_REASON_LABEL[r.closeReason]}</span> : "—"}</td>
                    <td><Chip tone={r.open.status === "failed" ? "crit" : r.open.status === "sent" ? "warn" : "ok"}>{COMMAND_STATUS_LABEL[r.open.status]}</Chip></td>
                    <td className="r num">{fmt(ackLatencySec(r.open), 2, " s")}</td>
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
