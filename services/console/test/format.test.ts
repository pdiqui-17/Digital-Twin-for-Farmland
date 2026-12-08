import { describe, it, expect } from "vitest";
import { fieldClockLabel } from "../src/lib/format";

describe("fieldClockLabel (giờ ruộng theo giờ VN)", () => {
  it("đổi UTC sang HH:mm giờ Việt Nam", () => {
    expect(fieldClockLabel("2026-12-09T00:35:00.000Z")).toBe("07:35");
    expect(fieldClockLabel("2026-12-09T12:00:00.000Z")).toBe("19:00");
  });
  it("qua nửa đêm giờ VN", () => {
    expect(fieldClockLabel("2026-12-09T17:05:00.000Z")).toBe("00:05");
  });
});
