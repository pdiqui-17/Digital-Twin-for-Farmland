import { describe, it, expect } from "vitest";
import { weatherProfile } from "../src/lib/weatherProfile";
import type { HistoryPoint } from "../src/types";

// ×300: 1 giờ ruộng = 12 s thật; 24 giờ ruộng = 288 s.
const NOW = Date.parse("2026-12-07T09:00:00Z");
const at = (fieldHour: number, value: number, quality = "ok"): HistoryPoint =>
  ({ ts: new Date(NOW - 288_000 + fieldHour * 12_000 + 1_000).toISOString(), value, quality } as HistoryPoint);
const now = { temp: 25, humidity: 60, light: 50_000 };

describe("weatherProfile", () => {
  it("giờ h lấy trung bình giờ ruộng tương ứng của hôm qua, chỉ bản tin dùng được", () => {
    const w = weatherProfile({
      temp: [at(0, 18), at(0, 20), at(1, 22), at(1, 99, "out_of_range")],
      humidity: [at(0, 90)],
      light: [at(0, 0), at(1, 30_000)],
    }, now, NOW, 300, 2)!;
    expect(w[0]).toEqual({ temp: 19, humidity: 90, light: 0 });
    expect(w[1]).toEqual({ temp: 22, humidity: 60, light: 30_000 }); // thiếu độ ẩm giờ 1 -> số đo hiện tại
  });
  it("quá 24 giờ thì lặp lại ngày; giờ trống dùng số đo hiện tại; tối đa 72", () => {
    const w = weatherProfile({ temp: [at(0, 18)], humidity: [], light: [at(0, 0)] }, now, NOW, 300, 100)!;
    expect(w).toHaveLength(72);
    expect(w[24]).toEqual(w[0]);
    expect(w[5]).toEqual({ temp: 25, humidity: 60, light: 50_000 });
  });
  it("không có nhiệt độ nào -> null", () => {
    expect(weatherProfile({ temp: [], humidity: [], light: [] }, { temp: null, humidity: null, light: null }, NOW, 300, 3)).toBeNull();
  });
});
