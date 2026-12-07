import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorText, openStream } from "./api";
import { sinceIso } from "./lib/format";
import type { AlertRow, CommandRow, ControllerStatus, SimState, ZoneState } from "./types";

export type SseState = "connecting" | "open" | "error";
export interface TruthPoint { t: number; twin: number | null; truth: number; }
export interface Toast { id: number; text: string; kind: "ok" | "error"; }

/** Khoảng thời gian (phút thật). Simulator chạy nhanh hơn thời gian thật (timeScale), nên mặc định ngắn. */
export const RANGES = [
  { minutes: 15, label: "15 phút" },
  { minutes: 60, label: "1 giờ" },
  { minutes: 360, label: "6 giờ" },
  { minutes: 1440, label: "24 giờ" },
] as const;

interface Data {
  zones: Record<string, ZoneState>;
  zoneList: ZoneState[];
  sse: SseState;
  sim: SimState | null;
  simError: string | null;
  refreshSim: () => Promise<void>;
  commands: CommandRow[];
  alerts: AlertRow[];
  ctrlStatus: ControllerStatus | null;
  ctrlError: string | null;
  refreshCtrl: () => Promise<void>;
  truth: Record<string, TruthPoint[]>;
  rangeMin: number;
  setRangeMin: (m: number) => void;
  since: string;
  zoneFilter: string[];
  setZoneFilter: (z: string[]) => void;
  now: number;
  toasts: Toast[];
  toast: (text: string, kind?: Toast["kind"]) => void;
  /** Chạy thao tác, báo toast thành công/lỗi, trả về kết quả hoặc undefined khi lỗi. */
  run: <T>(label: string, f: () => Promise<T>) => Promise<T | undefined>;
}

const Ctx = createContext<Data | null>(null);
export const useData = () => {
  const d = useContext(Ctx);
  if (!d) throw new Error("useData ngoài DataProvider");
  return d;
};

const TRUTH_MAX = 1200;

export function DataProvider({ children }: { children: ReactNode }) {
  const [zones, setZones] = useState<Record<string, ZoneState>>({});
  const [sse, setSse] = useState<SseState>("connecting");
  const [sim, setSim] = useState<SimState | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [commands, setCommands] = useState<CommandRow[]>([]);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [ctrlStatus, setCtrlStatus] = useState<ControllerStatus | null>(null);
  const [ctrlError, setCtrlError] = useState<string | null>(null);
  const [truth, setTruth] = useState<Record<string, TruthPoint[]>>({});
  const [rangeMin, setRangeMin] = useState(15);
  const [zoneFilter, setZoneFilter] = useState<string[]>([]);
  const [now, setNow] = useState(Date.now());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const zonesRef = useRef(zones);
  zonesRef.current = zones;

  // Đồng hồ 1 s cho "x giây trước" và lượt tưới đang chạy.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // Twin: tải danh sách một lần rồi nhận cập nhật qua SSE.
  useEffect(() => {
    api.zones().then((list) => setZones((z) => ({ ...Object.fromEntries(list.map((x) => [x.zoneId, x])), ...z }))).catch(() => {});
    const es = openStream();
    es.onopen = () => setSse("open");
    es.onerror = () => setSse("error"); // EventSource tự kết nối lại; onopen đặt lại "open"
    es.addEventListener("zone", (ev) => {
      const z = JSON.parse((ev as MessageEvent).data) as ZoneState;
      setZones((prev) => ({ ...prev, [z.zoneId]: z }));
    });
    return () => es.close();
  }, []);

  const refreshSim = useCallback(async () => {
    try {
      const s = await api.simState();
      setSim(s);
      setSimError(null);
      const t = Date.now();
      setTruth((prev) => {
        const next = { ...prev };
        for (const z of s.zones) {
          const arr = [...(next[z.zoneId] ?? []), { t, truth: z.rootSoilMoisture, twin: zonesRef.current[z.zoneId]?.metrics.soilMoisture ?? null }];
          next[z.zoneId] = arr.length > TRUTH_MAX ? arr.slice(-TRUTH_MAX) : arr;
        }
        return next;
      });
    } catch (e) { setSimError(errorText(e)); }
  }, []);
  useEffect(() => { void refreshSim(); const t = setInterval(() => void refreshSim(), 3000); return () => clearInterval(t); }, [refreshSim]);

  const since = sinceIso(rangeMin, now);
  const rangeRef = useRef(rangeMin);
  rangeRef.current = rangeMin;

  const refreshCtrl = useCallback(async () => {
    try {
      const [c, a, s] = await Promise.all([api.commands(sinceIso(rangeRef.current), 1000), api.alerts(sinceIso(rangeRef.current), 1000), api.controllerStatus()]);
      setCommands(c); setAlerts(a); setCtrlStatus(s); setCtrlError(null);
    } catch (e) { setCtrlError(errorText(e)); }
  }, []);
  useEffect(() => { void refreshCtrl(); const t = setInterval(() => void refreshCtrl(), 5000); return () => clearInterval(t); }, [refreshCtrl, rangeMin]);

  const toast = useCallback((text: string, kind: Toast["kind"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3000);
  }, []);

  const run = useCallback(async <T,>(label: string, f: () => Promise<T>) => {
    try {
      const r = await f();
      toast(label, "ok");
      return r;
    } catch (e) {
      toast(`${label}: thất bại. ${errorText(e)}`, "error");
      return undefined;
    }
  }, [toast]);

  const zoneList = useMemo(() => Object.values(zones).sort((a, b) => a.zoneId.localeCompare(b.zoneId)), [zones]);

  const value: Data = {
    zones, zoneList, sse, sim, simError, refreshSim, commands, alerts, ctrlStatus, ctrlError, refreshCtrl, truth,
    rangeMin, setRangeMin, since, zoneFilter, setZoneFilter, now, toasts, toast, run,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Áp bộ lọc khu (rỗng = tất cả). */
export const inFilter = (filter: string[], zoneId: string) => filter.length === 0 || filter.includes(zoneId);
