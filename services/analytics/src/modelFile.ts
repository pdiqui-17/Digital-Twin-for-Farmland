import fs from "node:fs";
import path from "node:path";
import type { ModelState } from "./app";
import type { Params } from "./domain/waterBalance";

/** File ghi trước khi có các số hạng VPD thiếu evapPerVpd / evapPerVpdLight: coi là 0 (dự đoán giữ nguyên như trước). */
const withVpd = (p: Params): Params => ({ ...p, evapPerVpd: p.evapPerVpd ?? 0, evapPerVpdLight: p.evapPerVpdLight ?? 0 });

/** Đọc hệ số đã fit từ file JSON. Không có file hoặc file hỏng -> undefined (dùng hệ số mặc định). */
export function loadModel(file: string): ModelState | undefined {
  try {
    const m = JSON.parse(fs.readFileSync(file, "utf8")) as ModelState;
    if (!m?.params) return undefined;
    const zones = Object.fromEntries(Object.entries(m.zones ?? {}).map(([id, z]) =>
      [id, { ...z, params: withVpd(z.params), fit: { ...z.fit, params: withVpd(z.fit?.params ?? z.params) } }]));
    return { params: withVpd(m.params), fit: m.fit ? { ...m.fit, params: withVpd(m.fit.params) } : null, zones };
  } catch {
    return undefined;
  }
}

/** Ghi hệ số ra file (ghi file tạm rồi đổi tên, để không để lại file dở dang). */
export function saveModel(file: string, m: ModelState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2));
  fs.renameSync(tmp, file);
}
