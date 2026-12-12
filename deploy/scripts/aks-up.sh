#!/usr/bin/env bash
# Tạo cluster AKS nhiều node có Cluster Autoscaler (idempotent: cluster đã có thì chỉ lấy kubeconfig).
#   az login
#   deploy/scripts/aks-up.sh
#   deploy/scripts/deploy.sh aks <sha>
#
# Co giãn 2 tầng:
#   - HPA (trong chart farm-twin): thêm pod processor khi CPU > 70 %
#   - Cluster Autoscaler: pod Pending vì hết tài nguyên -> VMSS thêm node; node rảnh -> bớt node
#
# Biến (mặc định trong ngoặc):
#   AKS_RG (farm-rg)  AKS_NAME (farm-aks)  AKS_LOCATION (japaneast; subscription Azure for Students chỉ cho phép một số vùng: az policy assignment list --disable-scope-strict-match)
#   AKS_NODE_SIZE (Standard_B2s_v2: 2 vCPU / 8 GB, dòng Bsv2)  AKS_MIN_NODES (2)  AKS_MAX_NODES (3)
#   AKS_PIP_NAME (farm-aks-ingress-ip): tên IP public tĩnh, khớp annotation trong deploy/traefik/values-aks.yaml
#
# Hạn mức vCPU theo vùng: tổng vCPU của MAX node cộng các VM khác trong vùng phải nằm trong quota.
#   az vm list-usage --location japaneast -o table
# Tạm dừng để tiết kiệm credit: az aks stop -g farm-rg -n farm-aks  (bật lại: az aks start ...)
set -euo pipefail

RG="${AKS_RG:-farm-rg}"
NAME="${AKS_NAME:-farm-aks}"
LOCATION="${AKS_LOCATION:-japaneast}"
NODE_SIZE="${AKS_NODE_SIZE:-Standard_B2s_v2}"
MIN_NODES="${AKS_MIN_NODES:-2}"
MAX_NODES="${AKS_MAX_NODES:-3}"
PIP_NAME="${AKS_PIP_NAME:-farm-aks-ingress-ip}"

command -v az >/dev/null || { echo "Thiếu Azure CLI (https://learn.microsoft.com/cli/azure/install-azure-cli)" >&2; exit 1; }
az account show -o none 2>/dev/null || { echo "Chưa đăng nhập: chạy az login" >&2; exit 1; }
echo ">> Subscription: $(az account show --query name -o tsv)"

echo ">> Đăng ký resource provider (một lần cho mỗi subscription)"
for p in Microsoft.ContainerService Microsoft.Compute Microsoft.Network; do
  az provider register --namespace "$p" --wait -o none
done

echo ">> Resource group $RG ($LOCATION)"
az group create -n "$RG" -l "$LOCATION" -o none

if az aks show -g "$RG" -n "$NAME" -o none 2>/dev/null; then
  echo ">> Cluster $NAME đã có"
else
  echo ">> Tạo AKS $NAME: $MIN_NODES-$MAX_NODES node $NODE_SIZE (mất khoảng 5-10 phút)"
  # --tier free: control plane miễn phí, chỉ trả tiền VM node
  # Không bật zone: Azure Disk là ổ theo zone, cluster 1 zone để pod có PVC luôn gắn lại được trên node khác
  az aks create -g "$RG" -n "$NAME" -l "$LOCATION" \
    --tier free \
    --node-count "$MIN_NODES" \
    --node-vm-size "$NODE_SIZE" \
    --enable-cluster-autoscaler --min-count "$MIN_NODES" --max-count "$MAX_NODES" \
    --load-balancer-sku standard \
    --generate-ssh-keys \
    -o none
fi

# Scale-down nhanh hơn mặc định (10 phút) để thấy rõ khi thực nghiệm; vẫn đủ dài để không bớt node khi tải dao động
az aks update -g "$RG" -n "$NAME" \
  --cluster-autoscaler-profile scale-down-unneeded-time=5m scale-down-delay-after-add=5m \
  -o none

# IP public tĩnh trong resource group của node (MC_*): identity của cluster đã có quyền ở đó.
# Traefik nhận IP này qua annotation azure-pip-name, nên cài lại Traefik / stop-start cluster vẫn giữ IP
# và tên miền *.<ip>.sslip.io không đổi.
NODE_RG="$(az aks show -g "$RG" -n "$NAME" --query nodeResourceGroup -o tsv)"
if ! az network public-ip show -g "$NODE_RG" -n "$PIP_NAME" -o none 2>/dev/null; then
  echo ">> Tạo IP public tĩnh $PIP_NAME trong $NODE_RG"
  az network public-ip create -g "$NODE_RG" -n "$PIP_NAME" -l "$LOCATION" \
    --sku Standard --allocation-method Static -o none
fi
IP="$(az network public-ip show -g "$NODE_RG" -n "$PIP_NAME" --query ipAddress -o tsv)"

echo ">> kubeconfig (context: $NAME)"
az aks get-credentials -g "$RG" -n "$NAME" --overwrite-existing
kubectl config use-context "$NAME"
kubectl get nodes -o wide

cat <<EOF

Xong. IP Ingress: $IP
  Twin API : https://$IP.sslip.io/zones
  Console  : https://console.$IP.sslip.io
  Grafana  : https://grafana.$IP.sslip.io
Bước tiếp: deploy/scripts/deploy.sh aks <sha>
EOF
