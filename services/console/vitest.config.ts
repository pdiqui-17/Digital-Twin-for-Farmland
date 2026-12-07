import { defineConfig } from "vitest/config";

// Test hàm thuần trong src/lib, không cần plugin React.
export default defineConfig({ test: { environment: "node", include: ["test/**/*.test.ts"] } });
