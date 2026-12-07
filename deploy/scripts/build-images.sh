#!/usr/bin/env bash
# Build image cho 5 service + console + Job migration (chạy từ bất kỳ đâu, build context = gốc repo).
#   deploy/scripts/build-images.sh                          # dtf-<svc>:latest tại máy
#   deploy/scripts/build-images.sh --k3d farm               # build rồi import vào cluster k3d "farm"
#   deploy/scripts/build-images.sh --registry ghcr.io/<org> --tag <sha> --push
# Biến PLATFORM (vd. linux/amd64,linux/arm64) để build đa kiến trúc bằng buildx (cần --push).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REGISTRY=""; TAG="latest"; PUSH=0; K3D_CLUSTER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --registry) REGISTRY="${2%/}"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --push) PUSH=1; shift ;;
    --k3d) K3D_CLUSTER="$2"; shift 2 ;;
    *) echo "Tham số không hợp lệ: $1" >&2; exit 1 ;;
  esac
done

# tên image:Dockerfile
TARGETS=(
  simulator:services/simulator/Dockerfile
  processor:services/processor/Dockerfile
  twin-service:services/twin-service/Dockerfile
  controller:services/controller/Dockerfile
  analytics:services/analytics/Dockerfile
  console:services/console/Dockerfile
  db-migrate:db/Dockerfile
)

images=()
for t in "${TARGETS[@]}"; do
  name="${t%%:*}"; dockerfile="$ROOT/${t#*:}"
  ref="dtf-$name:$TAG"
  [ -n "$REGISTRY" ] && ref="$REGISTRY/$ref"
  echo ">> build $ref"
  if [ -n "${PLATFORM:-}" ]; then
    [ "$PUSH" = 1 ] || { echo "Build đa kiến trúc cần --push" >&2; exit 1; }
    docker buildx build --platform "$PLATFORM" -f "$dockerfile" -t "$ref" --push "$ROOT"
  else
    docker build -f "$dockerfile" -t "$ref" "$ROOT"
    if [ "$PUSH" = 1 ]; then docker push "$ref"; fi
  fi
  images+=("$ref")
done

if [ -n "$K3D_CLUSTER" ]; then
  echo ">> import vào k3d cluster $K3D_CLUSTER"
  k3d image import -c "$K3D_CLUSTER" "${images[@]}"
fi

printf 'Xong:\n'; printf '  %s\n' "${images[@]}"
