import { useEffect, useState } from "react";
import { api } from "../api";
import { useData } from "../data";
import { ZONES, isUsable, sinceIso } from "./format";
import type { HistoryPoint } from "../types";

/** Lịch sử độ ẩm đất (chỉ bản ghi dùng được) của cả 4 khu trong khoảng đã chọn, tải lại mỗi 15 s. */
export function useMoistureHistory() {
  const { rangeMin } = useData();
  const [data, setData] = useState<Record<string, HistoryPoint[]>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const since = sinceIso(rangeMin);
      try {
        const entries = await Promise.all(ZONES.map(async (z) => [z, (await api.history(z, "soil_moisture", since, 5000)).filter((p) => isUsable(p.quality))] as const));
        if (alive) { setData(Object.fromEntries(entries)); setError(null); }
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : String(e)); }
    };
    void load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, [rangeMin]);
  return { data, error };
}
