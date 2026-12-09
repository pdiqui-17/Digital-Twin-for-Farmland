import { useMemo, useState } from "react";
import { api } from "../api";
import { useData } from "../data";
import { Card, Chip, ErrorNote, Note, PageHead } from "../components/ui";
import { ZoneCard } from "../components/ZoneCard";
import { FAULT_LABEL, SENSOR_TYPE_LABEL, ZONES, fieldClockLabel, fmt, zoneShort } from "../lib/format";
import type { FaultMode } from "../types";

const FAULT_MODES: FaultMode[] = ["stuck", "out_of_range", "dropout", "drift"];
const FALLBACK_SENSORS = ZONES.flatMap((z) => ["moisture", "temp", "humidity", "light"].map((t) => `s-${zoneShort(z)}-${t}`));

export function Demo() {
  const { sim, simError, refreshSim, zoneList, zones, run, ctrlStatus } = useData();
  const [busy, setBusy] = useState(false);
  const sensors = useMemo(() => {
    const ids = zoneList.flatMap((z) => Object.keys(z.sensors));
    return ids.length ? ids.sort() : FALLBACK_SENSORS;
  }, [zoneList]);
  const [sensorId, setSensorId] = useState("s-A-moisture");
  const [mode, setMode] = useState<FaultMode>("stuck");
  const [valveZone, setValveZone] = useState<string>("zone-A");
  const [seconds, setSeconds] = useState(30);

  const act = async (label: string, f: () => Promise<unknown>) => {
    setBusy(true);
    await run(label, f);
    await refreshSim();
    setBusy(false);
  };

  const sensorType = (id: string) => {
    for (const z of zoneList) if (z.sensors[id]) return SENSOR_TYPE_LABEL[z.sensors[id].type];
    return "";
  };
  const simValve = sim?.zones.find((z) => z.zoneId === valveZone)?.valve.state;

  return (
    <>
      <PageHead title="Điều khiển demo" sub="Tác động trực tiếp lên simulator để xem twin, controller và cảnh báo phản ứng." />
      {simError && <ErrorNote>Không đọc được trạng thái simulator: {simError}</ErrorNote>}

      <div className="zone-row">
        {zoneList.map((z) => <ZoneCard key={z.zoneId} z={z} compact />)}
      </div>

      <div className="grid-3">
        <Card title="Kịch bản" extra={sim && <Chip tone={sim.mqttConnected ? "ok" : "crit"}>MQTT {sim.mqttConnected ? "đã kết nối" : "mất kết nối"}</Chip>}>
          <div className="toggle-row">
            <div>
              <strong>Hạn hán</strong>
              <div className="muted small">Tắt mưa, tăng bốc hơi: độ ẩm đất giảm nhanh, controller sẽ mở van và phát cảnh báo khô.</div>
            </div>
            <button
              className={`switch ${sim?.droughtMode ? "on" : ""}`} disabled={!sim || busy} role="switch" aria-checked={!!sim?.droughtMode}
              onClick={() => act(sim?.droughtMode ? "Đã tắt hạn hán" : "Đã bật hạn hán", () => api.setDrought(!sim?.droughtMode))}
            ><i /></button>
          </div>
          {sim?.virtualClock && (
            <div className="muted small">
              Giờ ruộng <strong className="num">{fieldClockLabel(sim.virtualClock)}</strong> · {sim.isDaytime ? "ngày" : "đêm"}
            </div>
          )}
          <h4>Thời tiết hiện tại</h4>
          {sim?.weather ? (
            <dl className="kv">
              <div><dt>Nhiệt độ</dt><dd className="num">{fmt(sim.weather.temperatureCelsius, 1, " °C")}</dd></div>
              <div><dt>Độ ẩm</dt><dd className="num">{fmt(sim.weather.humidityPercent, 0, "%")}</dd></div>
              <div><dt>Ánh sáng</dt><dd className="num">{fmt(sim.weather.lightLux, 0, " lx")}</dd></div>
              <div><dt>Mưa</dt><dd className="num">{fmt(sim.weather.precipitationMmPerHour, 1, " mm/h")}</dd></div>
              <div><dt>Nguồn</dt><dd>{sim.weather.source === "open-meteo" ? "Open-Meteo" : "Tổng hợp (dự phòng)"}</dd></div>
            </dl>
          ) : <div className="muted">Chưa có dữ liệu thời tiết.</div>}
        </Card>

        <Card title="Lỗi cảm biến" extra={<Chip tone={sim?.activeFaults.length ? "crit" : "ok"}>{sim?.activeFaults.length ?? 0} đang tiêm</Chip>}>
          <div className="form">
            <label>Cảm biến
              <select value={sensorId} onChange={(e) => setSensorId(e.target.value)}>
                {sensors.map((s) => <option key={s} value={s}>{s} {sensorType(s) && `(${sensorType(s)})`}</option>)}
              </select>
            </label>
            <label>Kiểu lỗi
              <select value={mode} onChange={(e) => setMode(e.target.value as FaultMode)}>
                {FAULT_MODES.map((m) => <option key={m} value={m}>{FAULT_LABEL[m]}</option>)}
              </select>
            </label>
            <div className="btn-row">
              <button className="btn primary" disabled={busy} onClick={() => act(`Đã tiêm lỗi ${FAULT_LABEL[mode]} vào ${sensorId}`, () => api.injectFault(sensorId, mode))}>Tiêm lỗi</button>
              <button className="btn danger-outline" disabled={busy || !sim?.activeFaults.length} onClick={() => act("Đã xóa mọi lỗi", api.clearFaults)}>Xóa mọi lỗi</button>
            </div>
          </div>
          {sim && sim.activeFaults.length > 0 && (
            <ul className="list compact">
              {sim.activeFaults.map((f) => (
                <li key={f.sensorId} className="row-between">
                  <span>{f.sensorId} <span className="muted">· Khu {zoneShort(f.zoneId)}</span></span>
                  <span>
                    <Chip tone="crit">{FAULT_LABEL[f.faultMode]}</Chip>{" "}
                    <button className="link" disabled={busy} onClick={() => act(`Đã gỡ lỗi ${f.sensorId}`, () => api.injectFault(f.sensorId, "none"))}>Gỡ</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Van thủ công">
          <div className="form">
            <label>Khu
              <select value={valveZone} onChange={(e) => setValveZone(e.target.value)}>
                {ZONES.map((z) => <option key={z} value={z}>Khu {zoneShort(z)}</option>)}
              </select>
            </label>
            <label>Tự đóng sau (giây thật)
              <input type="number" min={1} max={3600} value={seconds} onChange={(e) => setSeconds(Math.max(1, Number(e.target.value) || 1))} />
            </label>
            <div className="muted small">
              Van khu {zoneShort(valveZone)} trên simulator: <strong>{simValve === "open" ? "đang mở" : simValve === "closed" ? "đóng" : "—"}</strong>
              {" · "}twin: <strong>{zones[valveZone]?.valve.state ?? "—"}</strong>
            </div>
            <div className="btn-row">
              <button className="btn primary" disabled={busy} onClick={() => act(`Đã mở van khu ${zoneShort(valveZone)} trong ${seconds}s`, () => api.valve(valveZone, "open", seconds))}>Mở van</button>
              <button className="btn" disabled={busy} onClick={() => act(`Đã đóng van khu ${zoneShort(valveZone)}`, () => api.valve(valveZone, "close"))}>Đóng van</button>
            </div>
          </div>
          <Note tone="warn">
            Lệnh thủ công đi thẳng tới simulator, không qua controller.
            {ctrlStatus?.autoIrrigation !== false && " Tưới tự động đang bật nên controller vẫn có thể tự mở/đóng van theo luật của nó."}
          </Note>
        </Card>
      </div>
    </>
  );
}
