import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app";
import { ConstantWeather, type WeatherProvider } from "../src/domain/weather";
import { generateSynthetic } from "../src/domain/synthetic";

let server: Server, base: string;
const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeAll(() => { server = createApp({ weather: new ConstantWeather({ temp: 30, rain: 0 }) }).listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("Analytics API", () => {
  it("POST /forecast trả quỹ đạo theo giờ", async () => {
    const res = await post("/forecast", { moisture: 30, horizonHours: 6 });
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(j.points).toHaveLength(6);
    expect(j.points[5].moisture).toBeLessThan(30);
  });
  it("POST /whatif so sánh hai lịch tưới", async () => {
    const res = await post("/whatif", { moisture: 24, horizonHours: 12, schedules: [
      { name: "không tưới", windows: [] }, { name: "tưới 2h", windows: [{ startHour: 0, durationHours: 2 }] },
    ] });
    const j = await res.json();
    expect(j.scenarios).toHaveLength(2);
    expect(j.best).toBe("tưới 2h");
  });
  it("whatif dùng ngưỡng của zone khi truyền optimalMin/optimalMax", async () => {
    const body = (lo: number, hi: number) => ({ moisture: 50, horizonHours: 6, optimalMin: lo, optimalMax: hi, schedules: [{ name: "không tưới", windows: [] }] });
    const loose = await (await post("/whatif", body(30, 60))).json();
    const strict = await (await post("/whatif", body(55, 80))).json();
    expect(loose.scenarios[0].hoursBelowOptimal).toBe(0);
    expect(strict.scenarios[0].hoursBelowOptimal).toBe(6);
    expect((await post("/whatif", body(70, 40))).status).toBe(400);
  });
  it("humidity: thiếu thì như cũ, ngoài 0..100 thì 400", async () => {
    const a = await (await post("/forecast", { moisture: 30, horizonHours: 3, temp: 30 })).json();
    const b = await (await post("/forecast", { moisture: 30, horizonHours: 3, temp: 30, humidity: 20 })).json();
    expect(b.points).toEqual(a.points); // hệ số mặc định evapPerVpd = 0: độ ẩm không khí không đổi kết quả
    expect((await post("/forecast", { moisture: 30, temp: 30, humidity: 120 })).status).toBe(400);
    expect((await post("/whatif", { moisture: 30, temp: 30, humidity: "x", schedules: [{ name: "a", windows: [] }] })).status).toBe(400);
  });
  it("weather[] theo giờ: giờ h dùng phần tử h, thiếu thì lặp phần tử cuối; sai thì 400", async () => {
    const s = createApp({ weather: new ConstantWeather(), model: { params: { evapBase: 0, evapPerC: 0, irrigGain: 3, rainGain: 0, evapPerVpd: 0, evapPerVpdLight: 0.05 }, fit: null, zones: {} } }).listen(0);
    const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const fc = async (body: object) => fetch(b + "/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ moisture: 50, horizonHours: 4, ...body }) });
    try {
      const night = { temp: 20, humidity: 80, light: 0 }, noon = { temp: 30, humidity: 40, light: 80_000 };
      const j = await (await fc({ weather: [night, noon] })).json();
      const ms = j.points.map((p: { moisture: number }) => p.moisture);
      expect(ms[0]).toBe(50);                       // đêm: 0 lux -> không mất nước
      expect(ms[1]).toBeLessThan(50);               // trưa nắng
      expect(ms[2] - ms[3]).toBeCloseTo(ms[1] - ms[2], 6); // giờ 3, 4 lặp phần tử cuối
      const light = await (await fc({ temp: 30, humidity: 40, light: 0 })).json();
      expect(light.points[3].moisture).toBe(50);    // light đi cùng temp
      for (const bad of [{ weather: [] }, { weather: [{ temp: "x" }] }, { weather: [{ temp: 20, light: -1 }] }, { weather: [{ temp: 20, humidity: 101 }] }, { temp: 20, light: -5 }, { weather: Array(73).fill(night) }])
        expect((await fc(bad)).status).toBe(400);
    } finally { await new Promise<void>((r) => s.close(() => r())); }
  });
  it("/metrics đếm request", async () => {
    const text = await (await fetch(base + "/metrics")).text();
    expect(text).toContain("analytics_requests_total");
  });
  it("body sai trả 400", async () => {
    expect((await post("/forecast", { moisture: "x" })).status).toBe(400);
    expect((await post("/forecast", { moisture: 30, horizonHours: 999 })).status).toBe(400);
    expect((await post("/whatif", { moisture: 30, schedules: [] })).status).toBe(400);
    expect((await post("/whatif", { moisture: 30, schedules: [{ name: "a", windows: [{ startHour: "0" }] }] })).status).toBe(400);
  });
  it("POST /model/calibrate cập nhật GET /model", async () => {
    const before = await (await fetch(base + "/model")).json();
    const res = await post("/model/calibrate", { samples: generateSynthetic(400) });
    expect(res.status).toBe(200);
    const after = await (await fetch(base + "/model")).json();
    expect(after.fit).not.toBeNull();
    expect(after.params).not.toEqual(before.params);
    expect((await post("/model/calibrate", { samples: [] })).status).toBe(400);
  });
  it("calibrate theo zoneId: forecast của zone đó dùng hệ số riêng và báo calibrated", async () => {
    const saved: unknown[] = [];
    const s = createApp({ weather: new ConstantWeather({ temp: 30, rain: 0 }), persist: (m) => saved.push(structuredClone(m)) }).listen(0);
    const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const p = (path: string, body: unknown) => fetch(b + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      expect((await (await p("/forecast", { moisture: 50, zoneId: "zone-A" })).json()).calibrated).toBe(false);
      expect((await p("/model/calibrate", { zoneId: "zone-A", samples: generateSynthetic(400) })).status).toBe(200);
      expect(saved).toHaveLength(1);
      const model = await (await fetch(b + "/model")).json();
      expect(Object.keys(model.zones)).toEqual(["zone-A"]);
      expect(model.fit).toBeNull(); // hệ số chung không bị đè
      expect((await (await p("/forecast", { moisture: 50, zoneId: "zone-A" })).json()).calibrated).toBe(true);
      expect((await (await p("/forecast", { moisture: 50, zoneId: "zone-B" })).json()).calibrated).toBe(false);
      expect((await p("/model/calibrate", { zoneId: 5, samples: generateSynthetic(400) })).status).toBe(400);
      const csv = "ts,moisture,temp,rain,open\n" + generateSynthetic(100)
        .map((x) => `${new Date(x.tsMs).toISOString()},${x.moisture},${x.temp},${x.rain},${x.open}`).join("\n");
      expect((await p("/model/calibrate", { zoneId: "zone-B", csv })).status).toBe(200);
      expect(Object.keys((await (await fetch(b + "/model")).json()).zones)).toEqual(["zone-A", "zone-B"]);
    } finally { await new Promise<void>((r) => s.close(() => r())); }
  });
  it("forecast có temp: không gọi provider, nhiệt độ cao bay hơi nhanh hơn", async () => {
    const bad: WeatherProvider = { hourly: async () => { throw new Error("không được gọi"); } };
    const s = createApp({ weather: bad }).listen(0);
    const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const f = async (temp: unknown) => fetch(b + "/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ moisture: 50, horizonHours: 2, temp }) });
    try {
      const cool = await (await f(15)).json(), hot = await (await f(35)).json();
      expect(cool.points).toHaveLength(2);
      expect(hot.points[1].moisture).toBeLessThan(cool.points[1].moisture);
      expect((await f("30")).status).toBe(400);
    } finally { await new Promise<void>((r) => s.close(() => r())); }
  });
  it("nguồn thời tiết lỗi trả 502", async () => {
    const bad: WeatherProvider = { hourly: async () => { throw new Error("down"); } };
    const s = createApp({ weather: bad }).listen(0);
    const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const res = await fetch(b + "/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ moisture: 30 }) });
    expect(res.status).toBe(502);
    await new Promise<void>((r) => s.close(() => r()));
  });
});
