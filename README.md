# Digital Twin cho Farmland

Monorepo npm workspaces. Phân công: `docs/project_assigning.md`.

| Role | Service | Tài liệu |
|---|---|---|
| A: Data & Pipeline | `services/simulator` (3001), `services/processor` (3002), `db/` | `docs/role-a-technical-guide.md`, `docs/role-a-handover-and-contracts.md` |
| B: Twin Core | `services/twin-service` (3010), `services/controller` (3011), `services/analytics` (3012), `services/console` (trang web) | `docs/api.md`, `docs/role-b-plan.md`, `docs/console-page-guide.md` |
| Chung | `packages/shared` (`@digital-twin/shared`) | |

```bash
npm install
cp .env.example .env     # rồi đặt mật khẩu Postgres/MinIO
npm test                 # toàn bộ test
npm run typecheck
npm run eval             # MAE/RMSE mô hình dự đoán của Analytics
```

Chạy toàn hệ thống và kiểm thử vòng tưới: `docs/api.md`, mục 5; image container của Role B: mục 4.

Triển khai Kubernetes (k3d local / k3s cloud, Helm): `deploy/README.md`.

Kiến trúc hệ thống (tổng quan, luồng dữ liệu, hạ tầng, bảo mật, đánh giá): [`docs/architecture/`](docs/architecture/README.md).
Thực nghiệm co giãn, tự phục hồi, cập nhật không gián đoạn: [`load-test/`](load-test/README.md).
