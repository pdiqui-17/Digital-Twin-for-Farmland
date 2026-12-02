#!/usr/bin/env bash
# Tạo cluster k3s chạy trong Docker trên máy cá nhân (cần Docker Desktop + k3d).
#   Cài k3d: winget install k3d   |   brew install k3d   |   https://k3d.io
# Traefik (Ingress) của k3s được map ra cổng HTTP_PORT (mặc định 8080): http://twin.localhost:8080
# Cổng bận thì đổi: HTTP_PORT=8088 HTTPS_PORT=8444 deploy/scripts/k3d-up.sh
set -euo pipefail

CLUSTER="${1:-farm}"
HTTP_PORT="${HTTP_PORT:-8080}"
HTTPS_PORT="${HTTPS_PORT:-8443}"

if k3d cluster list -o json 2>/dev/null | grep -q "\"name\":\"$CLUSTER\""; then
  echo "Cluster $CLUSTER đã tồn tại"
else
  # 1 server + 2 agent: đủ để thử xóa pod/drain node. Máy yếu thì bỏ --agents.
  k3d cluster create "$CLUSTER" \
    --agents 2 \
    -p "${HTTP_PORT}:80@loadbalancer" \
    -p "${HTTPS_PORT}:443@loadbalancer" \
    --wait
fi

kubectl config use-context "k3d-$CLUSTER"
kubectl get nodes
