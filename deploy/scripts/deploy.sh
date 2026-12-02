#!/usr/bin/env bash
# Dựng toàn bộ hệ thống bằng 1 lệnh (idempotent, chạy lại để cập nhật).
#   deploy/scripts/deploy.sh local            # k3d trên máy, image đã import (build-images.sh --k3d farm)
#   deploy/scripts/deploy.sh cloud [tag]      # k3s trên VM, image từ registry trong values-cloud.yaml
# Biến: SKIP_MONITORING=1 để bỏ Prometheus/Grafana (tiết kiệm ~1 GB RAM).
#
# Thứ tự: Secret -> farm-infra (đợi Ready) -> farm-twin (Job migrate chạy trước) -> monitoring.
set -euo pipefail

ENVIRONMENT="${1:-local}"
TAG="${2:-}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HELM_DIR="$ROOT/deploy/helm"
NS="${FARM_NAMESPACE:-farm}"
MON_NS="${MONITORING_NAMESPACE:-monitoring}"

case "$ENVIRONMENT" in local|cloud) ;; *) echo "Dùng: deploy.sh local|cloud [tag]" >&2; exit 1 ;; esac

command -v helm >/dev/null || { echo "Thiếu helm (https://helm.sh/docs/intro/install/)" >&2; exit 1; }
echo ">> kubectl context: $(kubectl config current-context)"

echo ">> 1/4 Secret"
"$ROOT/deploy/scripts/create-secrets.sh"

MONITORING=1
[ "${SKIP_MONITORING:-0}" = 1 ] && MONITORING=0

# Cài monitoring trước farm-twin để CRD ServiceMonitor có sẵn khi values-cloud bật serviceMonitor
if [ "$MONITORING" = 1 ]; then
  echo ">> 2/4 Prometheus + Grafana"
  helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
  helm repo update prometheus-community >/dev/null
  helm upgrade --install kube-prometheus-stack prometheus-community/kube-prometheus-stack \
    -n "$MON_NS" -f "$ROOT/deploy/monitoring/kube-prometheus-stack-values.yaml" --wait --timeout 10m

  # Dashboard nghiệp vụ: thay biến ${DS_POSTGRES} của file export bằng uid datasource cố định
  sed 's/\${DS_POSTGRES}/farm-timescaledb/g' "$ROOT/monitoring/grafana/farm-twin.json" > "${TMPDIR:-/tmp}/farm-twin.json"
  kubectl -n "$MON_NS" create configmap grafana-dashboard-farm-twin \
    --from-file=farm-twin.json="${TMPDIR:-/tmp}/farm-twin.json" --dry-run=client -o yaml \
    | kubectl label --local -f - grafana_dashboard=1 -o yaml \
    | kubectl apply -f -
else
  echo ">> 2/4 Bỏ qua monitoring"
fi

echo ">> 3/4 Hạ tầng (TimescaleDB, Kafka, Mosquitto, MinIO)"
helm upgrade --install farm-infra "$HELM_DIR/farm-infra" -n "$NS" --wait --timeout 10m

echo ">> 4/4 Ứng dụng (Job migrate + 5 service)"
twin_args=(-f "$HELM_DIR/farm-twin/values.yaml" -f "$HELM_DIR/farm-twin/values-$ENVIRONMENT.yaml")
[ -n "$TAG" ] && twin_args+=(--set "image.tag=$TAG")
[ "$MONITORING" = 0 ] && twin_args+=(--set serviceMonitor.enabled=false)
helm upgrade --install farm-twin "$HELM_DIR/farm-twin" -n "$NS" "${twin_args[@]}" --wait --timeout 10m

kubectl -n "$NS" get pods
echo "Xong. Xem hướng dẫn: deploy/README.md"
