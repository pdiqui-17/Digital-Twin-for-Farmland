# Image chạy migration + seed (db/migrate.ts) cho Job db-migrate trên Kubernetes.
# Build từ gốc monorepo: docker build -f db/Dockerfile -t dtf-db-migrate:latest .
# Chạy: docker run --rm -e POSTGRES_HOST=... -e POSTGRES_PASSWORD=... dtf-db-migrate [up|seed|setup]

FROM node:22-alpine
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/

# Cần devDependencies của gốc (tsx, pg, dotenv) để chạy migrate.ts
RUN npm ci --include-workspace-root --workspace=@digital-twin/shared

COPY packages/shared/src ./packages/shared/src
RUN npm run build --workspace=@digital-twin/shared

COPY db/migrate.ts db/tsconfig.json ./db/
COPY db/migrations ./db/migrations
COPY db/seed ./db/seed

USER node
ENTRYPOINT ["node_modules/.bin/tsx", "db/migrate.ts"]
CMD ["setup"]
