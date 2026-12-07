import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: trỏ /api/<svc> vào Ingress của cluster k3d (deploy/scripts/deploy.sh local). Cổng = HTTP_PORT lúc tạo cluster.
// Controller không có Ingress local: `kubectl -n farm port-forward deploy/controller 3011` (CONTROLLER_URL để đổi).
// Trên cluster, nginx của Role C proxy cùng các đường dẫn này nên code không có URL tuyệt đối.
const K3D = process.env.K3D_PORT ?? "8080";
const strip = (p: string) => p.replace(/^\/api\/[^/]+/, "");
// Gọi 127.0.0.1 kèm header Host: Node trên Windows không phân giải *.localhost (ENOTFOUND), Traefik vẫn định tuyến theo Host.
const target = (host: string) => ({
  target: `http://127.0.0.1:${K3D}`, headers: { Host: `${host}.localhost` }, rewrite: strip,
});

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api/twin": target("twin"),
      "/api/sim": target("sim"),
      "/api/analytics": target("analytics"),
      "/api/controller": { target: process.env.CONTROLLER_URL ?? "http://localhost:3011", changeOrigin: true, rewrite: strip },
    },
  },
});
