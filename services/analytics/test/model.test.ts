import { describe, it, expect } from "vitest";
import { deriveThresholds } from "@digital-twin/shared";
import { SYNTHETIC_THRESHOLDS as th } from "../src/domain/synthetic";
import { solve, leastSquares } from "../src/domain/linalg";
import { DEFAULT_PARAMS, simulate, step, vpdKpa, type Params, type Input } from "../src/domain/waterBalance";
import { calibrate, type Sample } from "../src/domain/calibrate";
import { forecast, scheduleToOpen } from "../src/domain/forecast";
import { whatIf } from "../src/domain/whatif";
import { mulberry32 } from "../src/domain/synthetic";

describe("linalg", () => {
  it("giải hệ 2x2", () => {
    const x = solve([[2, 1], [1, 3]], [5, 10]);
    expect(x[0]).toBeCloseTo(1); expect(x[1]).toBeCloseTo(3);
  });
  it("ma trận suy biến ném lỗi", () => expect(() => solve([[1, 2], [2, 4]], [1, 2])).toThrow());
  it("leastSquares khôi phục đường thẳng y = 2x + 1", () => {
    const X = [0, 1, 2, 3, 4].map((x) => [1, x]);
    const b = leastSquares(X, [1, 3, 5, 7, 9]);
    expect(b[0]).toBeCloseTo(1, 5); expect(b[1]).toBeCloseTo(2, 5);
  });
});

describe("waterBalance", () => {
  const zero: Params = { evapBase: 0, evapPerC: 0, irrigGain: 0, rainGain: 0, evapPerVpd: 0, evapPerVpdLight: 0 };
  const u: Input = { temp: 30, rain: 0, open: 0 };
  it("hệ số 0 thì độ ẩm giữ nguyên", () => expect(simulate(30, zero, [u, u, u], 1, 40)).toEqual([30, 30, 30]));
  it("bay hơi làm giảm, tưới làm tăng, mưa làm tăng", () => {
    const p: Params = { evapBase: 0.2, evapPerC: 0.01, irrigGain: 3, rainGain: 1.5, evapPerVpd: 0, evapPerVpdLight: 0 };
    expect(step(30, p, u, 1, 40)).toBeCloseTo(30 - 0.5);
    expect(step(30, p, { ...u, open: 1 }, 1, 40)).toBeCloseTo(30 - 0.5 + 3);
    expect(step(30, p, { ...u, rain: 2 }, 1, 40)).toBeCloseTo(30 - 0.5 + 3);
  });
  it("không vượt sức chứa ruộng và không âm", () => {
    const p: Params = { evapBase: 0, evapPerC: 0, irrigGain: 50, rainGain: 0, evapPerVpd: 0, evapPerVpdLight: 0 };
    expect(step(30, p, { ...u, open: 1 }, 1, 40)).toBe(40);
    expect(step(1, { ...zero, evapBase: 5 }, u, 1, 40)).toBe(0);
  });
});

/**
 * Dữ liệu từ đúng cấu trúc tuyến tính + nhiễu. Van có phản hồi (mở khi khô, đóng khi ẩm) để độ ẩm ở trong vùng
 * tuyến tính; khi vẫn ra khỏi vùng thì reset và chèn khoảng trống 10 giờ (calibrate phải bỏ qua cặp đó).
 */
function linearData(truth: Params, n: number, seed: number, irrigate = true): Sample[] {
  const r = mulberry32(seed);
  const out: Sample[] = []; let m = 30, t = 0;
  for (let i = 0; i < n; i++) {
    const temp = 20 + 10 * r();
    const rain = r() < 0.1 ? 1 + 2 * r() : 0;
    const open: 0 | 1 = irrigate && (m < 26 || (m < 32 && r() < 0.4)) ? 1 : 0;
    out.push({ tsMs: t, moisture: m, temp, rain, open });
    m += -(truth.evapBase + truth.evapPerC * temp) + truth.irrigGain * open + truth.rainGain * rain + 0.03 * (r() - 0.5);
    t += 3_600_000;
    if (m > 37 || m < 20) { m = 30; t += 10 * 3_600_000; }
  }
  return out;
}

describe("calibrate", () => {
  const truth: Params = { evapBase: 0.15, evapPerC: 0.012, irrigGain: 2.4, rainGain: 1.1, evapPerVpd: 0, evapPerVpdLight: 0 };
  const evapAt = (p: Params, T: number) => p.evapBase + p.evapPerC * T;

  it("khôi phục các đại lượng xác định được từ dữ liệu có nhiễu", () => {
    const fit = calibrate(linearData(truth, 3000, 7), 40);
    // dữ liệu không có độ ẩm không khí -> hệ số VPD không xác định, các hệ số khác fit bình thường
    expect(fit.unidentified).toEqual(["evapPerVpd", "evapPerVpdLight"]);
    expect(fit.params.evapPerVpd).toBe(0);
    // evapBase và evapPerC gần cộng tuyến khi T chỉ trong 20-30°C: kiểm tra bay hơi tổng hợp tại nhiệt độ điển hình.
    expect(evapAt(fit.params, 25)).toBeCloseTo(evapAt(truth, 25), 1);
    expect(fit.params.irrigGain).toBeCloseTo(truth.irrigGain, 1);
    expect(fit.params.rainGain).toBeCloseTo(truth.rainGain, 1);
    expect(fit.rmseDelta).toBeLessThan(0.05);
  });
  it("chưa từng tưới thì irrigGain không xác định (=0), bay hơi vẫn fit đúng", () => {
    const fit = calibrate(linearData(truth, 2000, 9, false), 40);
    expect(fit.unidentified).toContain("irrigGain");
    expect(fit.params.irrigGain).toBe(0);
    expect(evapAt(fit.params, 25)).toBeCloseTo(evapAt(truth, 25), 1);
  });
  it("hệ số luôn không âm dù dữ liệu ngược chiều", () => {
    // độ ẩm tăng đều không do tưới/mưa -> bay hơi fit ra âm -> phải bị ép về 0
    const data: Sample[] = Array.from({ length: 50 }, (_, i) => ({ tsMs: i * 3_600_000, moisture: 20 + 0.1 * i, temp: 25, rain: 0, open: 0 }));
    const fit = calibrate(data, 40);
    for (const v of Object.values(fit.params)) expect(v).toBeGreaterThanOrEqual(0);
  });
  it("bỏ qua cặp mẫu cách nhau quá xa", () => {
    const data: Sample[] = [
      { tsMs: 0, moisture: 30, temp: 25, rain: 0, open: 0 },
      { tsMs: 10 * 3_600_000, moisture: 5, temp: 25, rain: 0, open: 0 },
    ];
    expect(calibrate(data, 40).nRows).toBe(0);
  });
});

describe("VPD", () => {
  it("vpdKpa: không khí bão hòa thì 0, 25°C/50% ≈ 1.58 kPa, không âm", () => {
    expect(vpdKpa(25, 100)).toBe(0);
    expect(vpdKpa(25, 50)).toBeCloseTo(1.584, 2);
    expect(vpdKpa(25, 130)).toBe(0);
  });
  it("evapPerVpd = 0 thì step giống hệt công thức cũ, bất kể độ ẩm không khí", () => {
    const old = (m: number, u: Input) => Math.min(40, Math.max(0, m - (0.2 + 0.01 * u.temp) + 3 * u.open + 1.5 * u.rain));
    for (const u of [{ temp: 30, rain: 0, open: 0 }, { temp: 22, rain: 1, open: 0.5, rh: 20 }, { temp: 35, rain: 0, open: 1, rh: 95 }])
      expect(step(30, DEFAULT_PARAMS, u, 1, 40)).toBe(old(30, u));
  });
  it("evapPerVpd > 0: không khí khô làm đất mất nước nhanh hơn; thiếu rh thì dùng 70%", () => {
    const p: Params = { ...DEFAULT_PARAMS, evapPerVpd: 1 };
    const u = { temp: 30, rain: 0, open: 0 };
    expect(step(30, p, { ...u, rh: 40 }, 1, 40)).toBeLessThan(step(30, p, { ...u, rh: 90 }, 1, 40));
    expect(step(30, p, u, 1, 40)).toBe(step(30, p, { ...u, rh: 70 }, 1, 40));
  });
  it("calibrate khôi phục bay hơi tổng hợp khi dữ liệu có độ ẩm không khí, hệ số không âm", () => {
    const truth: Params = { evapBase: 0.1, evapPerC: 0.01, irrigGain: 2.4, rainGain: 0, evapPerVpd: 0.9, evapPerVpdLight: 0 };
    const r = mulberry32(11);
    const data: Sample[] = []; let m = 30;
    for (let i = 0; i < 3000; i++) {
      const temp = 18 + 14 * r(), rh = 30 + 65 * r();
      const open = m < 26 || (m < 32 && r() < 0.4) ? 1 : 0;
      data.push({ tsMs: i * 3_600_000, moisture: m, temp, rain: 0, open, rh });
      m += -(truth.evapBase + truth.evapPerC * temp + truth.evapPerVpd * vpdKpa(temp, rh)) + truth.irrigGain * open + 0.03 * (r() - 0.5);
      if (m > 37 || m < 20) m = 30;
    }
    const fit = calibrate(data, 40);
    expect(fit.unidentified).toEqual(["rainGain", "evapPerVpdLight"]);
    for (const v of Object.values(fit.params)) expect(v).toBeGreaterThanOrEqual(0);
    const evap = (p: Params, T: number, rh: number) => p.evapBase + p.evapPerC * T + p.evapPerVpd * vpdKpa(T, rh);
    for (const [T, rh] of [[22, 80], [28, 50], [32, 35]] as const) expect(Math.abs(evap(fit.params, T, rh) - evap(truth, T, rh))).toBeLessThan(0.05);
    expect(fit.params.irrigGain).toBeCloseTo(truth.irrigGain, 1);
  });
  it("VPD × ánh sáng: ban đêm (0 lux) không có phần này, trưa nắng khô nhanh hơn; thiếu lux thì 25 000", () => {
    const p: Params = { ...DEFAULT_PARAMS, evapBase: 0, evapPerC: 0, evapPerVpdLight: 0.5 };
    const u = { temp: 30, rain: 0, open: 0, rh: 40 };
    expect(step(50, p, { ...u, lux: 0 }, 1, 80)).toBe(50);
    expect(step(50, p, { ...u, lux: 80_000 }, 1, 80)).toBeCloseTo(50 - 0.5 * vpdKpa(30, 40) * 8, 6);
    expect(step(50, p, u, 1, 80)).toBe(step(50, p, { ...u, lux: 25_000 }, 1, 80));
  });
  it("calibrate khôi phục bay hơi ngày/đêm khi dữ liệu có ánh sáng", () => {
    const truth: Params = { evapBase: 0.05, evapPerC: 0, irrigGain: 2.4, rainGain: 0, evapPerVpd: 0.3, evapPerVpdLight: 0.25 };
    const r = mulberry32(5);
    const data: Sample[] = []; let m = 50;
    const evapOf = (p: Params, T: number, rh: number, lux: number) => p.evapBase + p.evapPerC * T + p.evapPerVpd * vpdKpa(T, rh) + p.evapPerVpdLight * vpdKpa(T, rh) * lux / 10_000;
    for (let i = 0; i < 3000; i++) {
      const hour = i % 24, sun = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI));
      // mây ngẫu nhiên và nhiễu độc lập để ánh sáng, nhiệt độ, độ ẩm không khí không cộng tuyến hoàn toàn
      const lux = 85_000 * sun ** 1.4 * (0.3 + 0.7 * r()), temp = 18 + 8 * sun + 6 * r(), rh = 85 - 30 * sun - 20 * r();
      const open = m < 45 || (m < 50 && r() < 0.3) ? 1 : 0;
      data.push({ tsMs: i * 3_600_000, moisture: m, temp, rain: 0, open, rh, lux });
      m += -evapOf(truth, temp, rh, lux) + truth.irrigGain * open + 0.03 * (r() - 0.5);
      if (m > 60 || m < 35) m = 50;
    }
    const fit = calibrate(data, 80);
    expect(fit.unidentified).toContain("rainGain");
    expect(fit.unidentified).not.toContain("evapPerVpdLight");
    for (const [T, rh, lux] of [[20, 85, 0], [25, 65, 40_000], [31, 45, 85_000]] as const)
      expect(Math.abs(evapOf(fit.params, T, rh, lux) - evapOf(truth, T, rh, lux))).toBeLessThan(0.05);
  });
  it("forecast: cùng nhiệt độ, độ ẩm không khí thấp hơn thì khô nhanh hơn", () => {
    const p: Params = { ...DEFAULT_PARAMS, evapPerVpd: 1 };
    const dry = forecast(50, p, Array(6).fill({ temp: 30, rain: 0, rh: 40 }), [], 6, 80);
    const wet = forecast(50, p, Array(6).fill({ temp: 30, rain: 0, rh: 90 }), [], 6, 80);
    expect(dry[5]!.moisture).toBeLessThan(wet[5]!.moisture);
  });
});

describe("forecast & what-if", () => {
  const p: Params = { evapBase: 0.2, evapPerC: 0.01, irrigGain: 3, rainGain: 1.5, evapPerVpd: 0, evapPerVpdLight: 0 };
  const w = Array.from({ length: 24 }, () => ({ temp: 30, rain: 0 }));

  it("scheduleToOpen đánh dấu đúng giờ và cắt theo horizon", () => {
    expect(scheduleToOpen([{ startHour: 1, durationHours: 2 }, { startHour: 5, durationHours: 10 }], 7)).toEqual([0, 1, 1, 0, 0, 1, 1]);
  });
  it("scheduleToOpen: khung lẻ giờ chỉ tính phần giao, khung chồng nhau không quá 1", () => {
    expect(scheduleToOpen([{ startHour: 1, durationHours: 0.5 }, { startHour: 2.5, durationHours: 1 }], 4)).toEqual([0, 0.5, 0.5, 0.5]);
    expect(scheduleToOpen([{ startHour: 0, durationHours: 1 }, { startHour: 0.5, durationHours: 1 }], 2)).toEqual([1, 0.5]);
  });
  it("what-if: hai lịch cùng tổng giờ tưới thì cùng lượng nước vào đất", () => {
    const r = whatIf(50, p, w, [
      { name: "1 lần 1 giờ", windows: [{ startHour: 2, durationHours: 1 }] },
      { name: "2 lần 30 phút", windows: [{ startHour: 2, durationHours: 0.5 }, { startHour: 4, durationHours: 0.5 }] },
    ], 8, deriveThresholds(55, 80));
    const [a, b] = r.scenarios;
    expect(a!.irrigationHours).toBe(b!.irrigationHours);
    expect(a!.finalMoisture).toBeCloseTo(b!.finalMoisture, 6);
  });
  it("không tưới thì giảm đều; có tưới thì cao hơn", () => {
    const dry = forecast(30, p, w, [], 6, 40);
    const wet = forecast(30, p, w, [{ startHour: 0, durationHours: 2 }], 6, 40);
    expect(dry[5]!.moisture).toBeCloseTo(30 - 6 * 0.5);
    expect(wet[5]!.moisture).toBeGreaterThan(dry[5]!.moisture);
    expect(dry).toHaveLength(6);
  });
  it("what-if: chọn lịch tránh được điểm héo, hòa thì ít nước hơn", () => {
    const r = whatIf(22, p, w, [
      { name: "không tưới", windows: [] },
      { name: "tưới sớm 2h", windows: [{ startHour: 0, durationHours: 2 }] },
      { name: "tưới sớm 4h", windows: [{ startHour: 0, durationHours: 4 }] },
    ], 24, th);
    const by = Object.fromEntries(r.scenarios.map((s) => [s.name, s]));
    expect(by["không tưới"]!.hoursBelowWiltingPoint).toBeGreaterThan(by["tưới sớm 2h"]!.hoursBelowWiltingPoint);
    expect(by["tưới sớm 4h"]!.finalMoisture).toBeGreaterThan(by["tưới sớm 2h"]!.finalMoisture);
    expect(r.best).not.toBe("không tưới");
    expect(by["tưới sớm 2h"]!.irrigationHours).toBe(2);
  });
  it("what-if: stress và lượng nước hòa thì chọn lịch ít giờ dưới tối ưu hơn (không phụ thuộc thứ tự nhập)", () => {
    const slow: Params = { evapBase: 0.1, evapPerC: 0, irrigGain: 3, rainGain: 1.5, evapPerVpd: 0, evapPerVpdLight: 0 };
    const th55 = deriveThresholds(55, 80);
    const r = whatIf(55.05, slow, w, [
      { name: "tưới muộn", windows: [{ startHour: 3, durationHours: 1 }] },
      { name: "chia hai lần", windows: [{ startHour: 0, durationHours: 0.5 }, { startHour: 3, durationHours: 0.5 }] },
    ], 6, th55);
    const by = Object.fromEntries(r.scenarios.map((s) => [s.name, s]));
    expect(by["tưới muộn"]!.irrigationHours).toBe(by["chia hai lần"]!.irrigationHours);
    expect(Math.abs(by["tưới muộn"]!.stressHours - by["chia hai lần"]!.stressHours)).toBeLessThan(0.05);
    expect(by["tưới muộn"]!.hoursBelowOptimal).toBeGreaterThan(by["chia hai lần"]!.hoursBelowOptimal);
    expect(r.best).toBe("chia hai lần");
  });
  it("hai lịch tưới khác nhau cho kết quả khác nhau (yêu cầu API what-if của tuần 6)", () => {
    const r = whatIf(26, p, w, [
      { name: "A", windows: [{ startHour: 0, durationHours: 1 }] },
      { name: "B", windows: [{ startHour: 6, durationHours: 3 }] },
    ], 12, th);
    expect(r.scenarios[0]!.trajectory).not.toEqual(r.scenarios[1]!.trajectory);
  });
});
