#!/usr/bin/env bash
# Dựng toàn bộ hệ thống bằng 1 lệnh (idempotent, chạy lại để cập nhật).
#   deploy/scripts/deploy.sh local            # k3d trên máy, image đã import (build-images.sh --k3d farm)
#   deploy/scripts/deploy.sh cloud [tag]      # k3s trên VM, image từ registry trong values-cloud.yaml
# Biến:
#   SKIP_MONITORING=1      bỏ Prometheus/Grafana (tiết kiệm ~1 GB RAM)
#   ENV_FILE=.env.cloud    file chứa mật khẩu (mặc định .env ở gốc repo)
#   FORCE_CONTEXT=1        bỏ qua kiểm tra context (local phải là k3d-*, cloud thì không được là k3d-*)
#
# Thứ tự: Secret -> monitoring -> cert-manager (nếu chưa có) -> farm-infra (đợi Ready) -> farm-twin (Job migrate chạy trước).
set -euo pipefail

ENVIRONMENT="${1:-local}"
TAG="${2:-}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HELM_DIR="$ROOT/deploy/helm"
NS="${FARM_NAMESPACE:-farm}"
MON_NS="${MONITORING_NAMESPACE:-monitoring}"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"

case "$ENVIRONMENT" in local|cloud) ;; *) echo "Dùng: deploy.sh local|cloud [tag]" >&2; exit 1 ;; esac

command -v helm >/dev/null || { echo "Thiếu helm (https://helm.sh/docs/intro/install/)" >&2; exit 1; }
CONTEXT="$(kubectl config current-context)"
echo ">> kubectl context: $CONTEXT, env file: $ENV_FILE"

# Chặn deploy nhầm cluster (vd. values cloud lên k3d, hoặc values local lên VM)
if [ "${FORCE_CONTEXT:-0}" != 1 ]; then
  if [ "$ENVIRONMENT" = local ] && [[ "$CONTEXT" != k3d-* ]]; then
    echo "deploy.sh local nhưng context là $CONTEXT (không phải k3d-*). Chọn đúng: kubectl config use-context k3d-farm" >&2; exit 1
  fi
  if [ "$ENVIRONMENT" = cloud ] && [[ "$CONTEXT" == k3d-* ]]; then
    echo "deploy.sh cloud nhưng context là $CONTEXT (cluster local). Chọn đúng: kubectl config use-context farm-cloud" >&2; exit 1
  fi
fi

echo ">> 1/5 Secret"
"$ROOT/deploy/scripts/create-secrets.sh" "$ENV_FILE"

MONITORING=1
[ "${SKIP_MONITORING:-0}" = 1 ] && MONITORING=0

# Cài monitoring trước farm-twin để CRD ServiceMonitor có sẵn khi values-cloud bật serviceMonitor
if [ "$MONITORING" = 1 ]; then
  echo ">> 2/5 Prometheus + Grafana"
  helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
  helm repo update prometheus-community >/dev/null
  mon_args=(-f "$ROOT/deploy/monitoring/kube-prometheus-stack-values.yaml")
  mon_env_values="$ROOT/deploy/monitoring/kube-prometheus-stack-values-$ENVIRONMENT.yaml"
  [ -f "$mon_env_values" ] && mon_args+=(-f "$mon_env_values")
  helm upgrade --install kube-prometheus-stack prometheus-community/kube-prometheus-stack \
    -n "$MON_NS" "${mon_args[@]}" --wait --timeout 10m

  # Dashboard nghiệp vụ: thay biến ${DS_POSTGRES} của file export bằng uid datasource cố định
  sed 's/\${DS_POSTGRES}/farm-timescaledb/g' "$ROOT/monitoring/grafana/farm-twin.json" > "${TMPDIR:-/tmp}/farm-twin.json"
  kubectl -n "$MON_NS" create configmap grafana-dashboard-farm-twin \
    --from-file=farm-twin.json="${TMPDIR:-/tmp}/farm-twin.json" --dry-run=client -o yaml \
    | kubectl label --local -f - grafana_dashboard=1 -o yaml \
    | kubectl apply -f -
else
  echo ">> 2/5 Bỏ qua monitoring"
fi

# cert-manager: cấp chứng chỉ TLS cho Mosquitto (CA nội bộ) và HTTPS của Ingress (Let's Encrypt, cloud).
# Chỉ cài khi cluster chưa có, để không nâng cấp ngoài ý muốn bản đã cài tay trên VM.
if kubectl get crd certificates.cert-manager.io >/dev/null 2>&1; then
  echo ">> 3/5 cert-manager đã có"
else
  echo ">> 3/5 Cài cert-manager"
  helm repo add jetstack https://charts.jetstack.io >/dev/null 2>&1 || true
  helm repo update jetstack >/dev/null
  helm upgrade --install cert-manager jetstack/cert-manager -n cert-manager --create-namespace     --set crds.enabled=true --wait --timeout 10m
fi

echo ">> 4/5 Hạ tầng (TimescaleDB, Kafka, Mosquitto, MinIO)"
helm upgrade --install farm-infra "$HELM_DIR/farm-infra" -n "$NS" --wait --timeout 10m

echo ">> 5/5 Ứng dụng (Job migrate + 5 service)"
twin_args=(-f "$HELM_DIR/farm-twin/values.yaml" -f "$HELM_DIR/farm-twin/values-$ENVIRONMENT.yaml")
[ -n "$TAG" ] && twin_args+=(--set "image.tag=$TAG")
[ "$MONITORING" = 0 ] && twin_args+=(--set serviceMonitor.enabled=false)
helm upgrade --install farm-twin "$HELM_DIR/farm-twin" -n "$NS" "${twin_args[@]}" --wait --timeout 10m

kubectl -n "$NS" get pods
echo "Xong. Xem hướng dẫn: deploy/README.md"
