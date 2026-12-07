import { describe, it, expect } from "vitest";
import { closeReason, irrigationRuns, openReason, percentile, secondsBelow, ackLatencySec, alertDurationSec } from "../src/lib/stats";
import type { AlertRow, CommandRow } from "../src/types";

const T0 = Date.parse("2026-01-01T08:00:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const cmd = (id: string, zoneId: string, s: number, action: "open" | "close", reason: string, ack?: number, durationSec: number | null = null): CommandRow => ({
  commandId: id, zoneId, action, durationSec, reason, status: ack === undefined ? "sent" : "acknowledged",
  ts: iso(s), acknowledgedAt: ack === undefined ? null : iso(ack),
});

describe("phân loại lý do (câu do controller ghi)", () => {
  it("mở", () => {
    expect(openReason("độ ẩm 40.0% < 45%")).toBe("threshold");
    expect(openReason("dự đoán 1h: 44.0% < 45% (hiện 47.0%)")).toBe("prediction");
    expect(openReason(null)).toBe("other");
  });
  it("đóng", () => {
    expect(closeReason("đạt 58.0% >= 57.5%")).toBe("target");
    expect(closeReason("quá 120s")).toBe("max_run");
    expect(closeReason("mất dữ liệu cảm biến, đóng van an toàn")).toBe("data_lost");
    expect(closeReason("van không xác nhận lệnh mở, đóng để an toàn")).toBe("ack_timeout");
  });
});

describe("irrigationRuns", () => {
  it("ghép mở với đóng kế tiếp cùng zone, lượt chưa đóng tính tới now", () => {
    const runs = irrigationRuns([
      cmd("2", "zone-A", 30, "close", "đạt 58% >= 57%"),
      cmd("1", "zone-A", 0, "open", "độ ẩm 40% < 45%"),
      cmd("3", "zone-B", 10, "open", "dự đoán 1h: 44% < 55%"),
    ], T0 + 100_000);
    const a = runs.find((r) => r.zoneId === "zone-A")!;
    expect(a).toMatchObject({ durationSec: 30, openReason: "threshold", closeReason: "target" });
    const b = runs.find((r) => r.zoneId === "zone-B")!;
    expect(b).toMatchObject({ durationSec: 90, openReason: "prediction", close: null, running: true });
  });

  it("lệnh mở không có lệnh đóng: van tự đóng sau durationSec, hoặc dừng ở lệnh mở kế tiếp", () => {
    const runs = irrigationRuns([
      cmd("1", "zone-B", 0, "open", "độ ẩm 54% < 55%", undefined, 6),
      cmd("2", "zone-B", 100, "open", "độ ẩm 54% < 55%", undefined, 6),
      cmd("3", "zone-C", 0, "open", "độ ẩm 40% < 45%"),
      cmd("4", "zone-C", 20, "open", "độ ẩm 40% < 45%"),
    ], T0 + 103_000);
    const byId = Object.fromEntries(runs.map((r) => [r.open.commandId, r]));
    expect(byId["1"]).toMatchObject({ durationSec: 6, closeReason: "auto", running: false });
    expect(byId["2"]).toMatchObject({ durationSec: 3, closeReason: null, running: true });
    expect(byId["3"]).toMatchObject({ durationSec: 20, closeReason: "other", running: false });
  });
});

describe("thời gian", () => {
  it("secondsBelow giữ giá trị tới điểm kế, giới hạn khoảng mất dữ liệu", () => {
    const p = (s: number, value: number) => ({ ts: iso(s), sensorId: "x", value, quality: "ok" });
    // 0-10 s: 40 (<45), 10-20 s: 50, 20-500 s: 30 nhưng cắt ở 120 s
    expect(secondsBelow([p(0, 40), p(10, 50), p(20, 30)], 45, T0 + 500_000)).toBe(130);
  });
  it("ackLatency, alertDuration, percentile", () => {
    expect(ackLatencySec(cmd("1", "zone-A", 0, "open", "", 2.5))).toBe(2.5);
    expect(ackLatencySec(cmd("1", "zone-A", 0, "open", ""))).toBeNull();
    const a = { ts: iso(0), closedAt: null } as AlertRow;
    expect(alertDurationSec(a, T0 + 60_000)).toBe(60);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([], 0.5)).toBeNull();
  });
});
