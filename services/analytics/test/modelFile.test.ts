import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadModel, saveModel } from "../src/modelFile";
import { DEFAULT_PARAMS } from "../src/domain/waterBalance";
import type { ModelState } from "../src/app";

describe("modelFile", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "analytics-model-"));
  const file = path.join(dir, "sub", "model.json");

  it("chưa có file -> undefined (dùng hệ số mặc định)", () => {
    expect(loadModel(file)).toBeUndefined();
  });
  it("ghi rồi đọc lại đúng hệ số theo zone", () => {
    const fit = { params: { ...DEFAULT_PARAMS, irrigGain: 5 }, rmseDelta: 0.3, nRows: 60, unidentified: [] };
    const m: ModelState = { params: DEFAULT_PARAMS, fit: null, zones: { "zone-A": { params: fit.params, fit } } };
    saveModel(file, m);
    expect(loadModel(file)).toEqual(m);
  });
  it("file ghi trước khi có VPD (thiếu evapPerVpd) -> evapPerVpd = 0", () => {
    const { evapPerVpd: _, evapPerVpdLight: __, ...old } = { ...DEFAULT_PARAMS, irrigGain: 5 };
    fs.writeFileSync(file, JSON.stringify({ params: old, fit: null, zones: { "zone-A": { params: old, fit: { params: old, rmseDelta: 1, nRows: 9, unidentified: [] } } } }));
    const m = loadModel(file)!;
    expect(m.params.evapPerVpd).toBe(0);
    expect(m.zones["zone-A"]!.params).toEqual({ ...old, evapPerVpd: 0, evapPerVpdLight: 0 });
    expect(m.zones["zone-A"]!.fit.params.evapPerVpd).toBe(0);
  });
  it("file hỏng -> undefined, không làm sập service", () => {
    fs.writeFileSync(file, "{hỏng");
    expect(loadModel(file)).toBeUndefined();
  });
});
