# Console vận hành: build Vite ra file tĩnh rồi phục vụ bằng nginx (chạy từ thư mục gốc monorepo).
# Build: docker build -f services/console/Dockerfile -t dtf-console:latest .
# nginx proxy /api/<svc>/* tới Service trong cluster (services/console/nginx/nginx.conf).

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY services/console/package.json ./services/console/

RUN npm ci --include-workspace-root --workspace=@digital-twin/console

COPY services/console/index.html services/console/tsconfig.json services/console/vite.config.ts ./services/console/
COPY services/console/src ./services/console/src

RUN npm run build --workspace=@digital-twin/console

# Bản unprivileged: không cần root, nghe cổng 8080
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY services/console/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/services/console/dist /usr/share/nginx/html

EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
