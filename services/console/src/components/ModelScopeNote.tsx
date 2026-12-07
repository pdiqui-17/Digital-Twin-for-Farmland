import { useData } from "../data";
import { Note } from "./ui";

/**
 * Mô hình nước được hiệu chỉnh trên dữ liệu hạn hán (không có số đo mưa; simulator tăng bay hơi ×3.2 khi hạn hán).
 * Lúc thời tiết thường, dự đoán có thể khô nhanh hơn thực tế và không tính mưa: báo để người xem không tin quá mức.
 */
export function ModelScopeNote() {
  const { sim } = useData();
  if (!sim || sim.droughtMode) return null;
  return (
    <Note>
      Simulator đang ở thời tiết thường. Mô hình được hiệu chỉnh trên dữ liệu hạn hán và không tính mưa,
      nên lúc này dự đoán thường khô nhanh hơn thực tế: chỉ để tham khảo.
    </Note>
  );
}
