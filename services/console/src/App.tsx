import { useEffect, useState, type ReactNode } from "react";
import { DataProvider, useData } from "./data";
import { Chip } from "./components/ui";
import { fieldClockLabel } from "./lib/format";
import { Overview } from "./pages/Overview";
import { Demo } from "./pages/Demo";
import { Irrigation } from "./pages/Irrigation";
import { Alerts } from "./pages/Alerts";
import { DataSystem } from "./pages/DataSystem";

const ICON: Record<string, ReactNode> = {
  overview: <path d="M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z" />,
  demo: <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M8 10v4M16 16v4" />,
  irrigation: <path d="M12 3c-4 5-6 8-6 11a6 6 0 0 0 12 0c0-3-2-6-6-11z" />,
  alerts: <path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4" />,
  data: <path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />,
};

const PAGES = [
  { id: "overview", label: "Tổng quan", el: <Overview /> },
  { id: "demo", label: "Điều khiển demo", el: <Demo /> },
  { id: "irrigation", label: "Tưới & dự đoán", el: <Irrigation /> },
  { id: "alerts", label: "Cảnh báo", el: <Alerts /> },
  { id: "data", label: "Dữ liệu & hệ thống", el: <DataSystem /> },
] as const;

const fromHash = () => PAGES.find((p) => `#/${p.id}` === window.location.hash)?.id ?? "overview";

function Shell() {
  const [page, setPage] = useState<string>(fromHash());
  const { sse, sim, simError, alerts, toasts, now } = useData();
  useEffect(() => {
    const on = () => { setPage(fromHash()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const openAlerts = alerts.filter((a) => !a.closedAt).length;
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0];

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <span className="logo" aria-hidden>
            <svg viewBox="0 0 24 24"><path d="M12 3c-4 5-6 8-6 11a6 6 0 0 0 12 0c0-3-2-6-6-11z" fill="currentColor" /></svg>
          </span>
          <div><strong>Farm Digital Twin</strong><small>Console vận hành</small></div>
        </div>
        <nav>
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={p.id === page ? "on" : ""}>
              <svg viewBox="0 0 24 24" aria-hidden>{ICON[p.id]}</svg>
              <span>{p.label}</span>
              {p.id === "alerts" && openAlerts > 0 && <em className="badge">{openAlerts}</em>}
            </a>
          ))}
        </nav>
        <div className="side-foot">
          <div><i className={`dot ${sse === "open" ? "ok" : sse === "connecting" ? "warn" : "crit"}`} />Realtime: {sse === "open" ? "đã kết nối" : sse === "connecting" ? "đang kết nối…" : "mất kết nối"}</div>
          <div><i className={`dot ${sim ? (sim.mqttConnected ? "ok" : "crit") : "muted"}`} />Simulator: {sim ? (sim.droughtMode ? "hạn hán" : "bình thường") : "—"}</div>
          {sim?.virtualClock && <div><i className={`dot ${sim.isDaytime ? "warn" : "muted"}`} />Giờ ruộng: {fieldClockLabel(sim.virtualClock)} · {sim.isDaytime ? "ngày" : "đêm"}</div>}
          <div className="muted">{new Date(now).toLocaleTimeString("vi-VN", { hour12: false })}</div>
        </div>
      </aside>
      <main className="main">
        {sse !== "open" && (
          <div className="banner error">
            <Chip tone="crit">Mất kết nối</Chip> Không nhận được cập nhật realtime từ twin-service; số liệu khu có thể đã cũ. Trang tự kết nối lại.
          </div>
        )}
        {simError && page !== "demo" && (
          <div className="banner error"><Chip tone="crit">Simulator</Chip> {simError}</div>
        )}
        {sim?.droughtMode && page !== "demo" && (
          <div className="banner"><Chip tone="warn">Hạn hán</Chip> Kịch bản hạn hán đang bật trên simulator. <a href="#/demo">Điều khiển demo →</a></div>
        )}
        {current.el}
      </main>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </div>
  );
}

export function App() {
  return <DataProvider><Shell /></DataProvider>;
}
