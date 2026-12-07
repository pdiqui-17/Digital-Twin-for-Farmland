#!/usr/bin/env bash
# Tạo/cập nhật Secret từ file .env (không bao giờ commit mật khẩu vào Git).
#   deploy/scripts/create-secrets.sh [đường-dẫn-.env]   (mặc định: .env ở gốc repo)
# Tạo:
#   farm/farm-secrets            : dùng chung cho farm-infra, farm-twin và Job migrate
#   farm/console-auth            : đăng nhập console (basicAuth của Traefik)
#   monitoring/grafana-farm-pg   : để Grafana đọc TimescaleDB
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${1:-$ROOT/.env}"
NS="${FARM_NAMESPACE:-farm}"
MON_NS="${MONITORING_NAMESPACE:-monitoring}"

[ -f "$ENV_FILE" ] || { echo "Không thấy $ENV_FILE. Chép .env.example thành .env và đặt mật khẩu." >&2; exit 1; }

# Đọc .env mà không chạy nó như script
# Thiếu khóa thì trả chuỗi rỗng (grep trả 1 sẽ làm set -e/pipefail dừng script, mặc định ${X:-...} không bao giờ được dùng)
get() { { grep -E "^$1=" "$ENV_FILE" || true; } | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" | tr -d '\r'; }

POSTGRES_DB="$(get POSTGRES_DB)";             POSTGRES_DB="${POSTGRES_DB:-digital_twin_farm}"
POSTGRES_USER="$(get POSTGRES_USER)";         POSTGRES_USER="${POSTGRES_USER:-twin_user}"
POSTGRES_PASSWORD="$(get POSTGRES_PASSWORD)"
MINIO_ROOT_USER="$(get MINIO_ROOT_USER)";     MINIO_ROOT_USER="${MINIO_ROOT_USER:-minio_admin}"
MINIO_ROOT_PASSWORD="$(get MINIO_ROOT_PASSWORD)"
# Mật khẩu MQTT theo vai trò (tên tài khoản cố định trong values: farm-device, farm-service)
MQTT_DEVICE_PASSWORD="$(get MQTT_DEVICE_PASSWORD)"
MQTT_SERVICE_PASSWORD="$(get MQTT_SERVICE_PASSWORD)"
# Đăng nhập console (cloud bắt buộc qua Ingress; local chỉ khi bật basicAuth cho host console)
CONSOLE_USER="$(get CONSOLE_USER)";           CONSOLE_USER="${CONSOLE_USER:-admin}"
CONSOLE_PASSWORD="$(get CONSOLE_PASSWORD)"

for v in POSTGRES_PASSWORD MINIO_ROOT_PASSWORD MQTT_DEVICE_PASSWORD MQTT_SERVICE_PASSWORD CONSOLE_PASSWORD; do
  val="${!v}"
  if [ -z "$val" ] || [[ "$val" == CHANGE_ME* ]]; then
    echo "Hãy đặt $v trong $ENV_FILE" >&2; exit 1
  fi
done
# MinIO yêu cầu mật khẩu >= 8 ký tự
[ "${#MINIO_ROOT_PASSWORD}" -ge 8 ] || { echo "MINIO_ROOT_PASSWORD phải >= 8 ký tự" >&2; exit 1; }

args=(
  --from-literal=POSTGRES_DB="$POSTGRES_DB"
  --from-literal=POSTGRES_USER="$POSTGRES_USER"
  --from-literal=POSTGRES_PASSWORD="$POSTGRES_PASSWORD"
  --from-literal=MINIO_ROOT_USER="$MINIO_ROOT_USER"
  --from-literal=MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD"
  --from-literal=MQTT_DEVICE_PASSWORD="$MQTT_DEVICE_PASSWORD"
  --from-literal=MQTT_SERVICE_PASSWORD="$MQTT_SERVICE_PASSWORD"
)
# Chỉ thêm biến tùy chọn khi có giá trị: biến rỗng có thể bị service hiểu là "đã cấu hình"
# (MQTT_USERNAME/MQTT_PASSWORD chung không dùng trên K8s: mỗi service nhận tài khoản theo vai trò)
for v in TELEGRAM_TOKEN TELEGRAM_CHAT_ID; do
  val="$(get "$v")"
  [ -n "$val" ] && args+=(--from-literal="$v=$val")
done

kubectl create namespace "$NS" --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace "$MON_NS" --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$NS" create secret generic farm-secrets "${args[@]}" --dry-run=client -o yaml | kubectl apply -f -

# Traefik đọc trực tiếp Secret kiểu basic-auth (username/password, không cần băm htpasswd)
kubectl -n "$NS" create secret generic console-auth --type=kubernetes.io/basic-auth   --from-literal=username="$CONSOLE_USER"   --from-literal=password="$CONSOLE_PASSWORD"   --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$MON_NS" create secret generic grafana-farm-pg \
  --from-literal=FARM_PG_DB="$POSTGRES_DB" \
  --from-literal=FARM_PG_USER="$POSTGRES_USER" \
  --from-literal=FARM_PG_PASSWORD="$POSTGRES_PASSWORD" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "Đã tạo/cập nhật Secret $NS/farm-secrets, $NS/console-auth và $MON_NS/grafana-farm-pg"
