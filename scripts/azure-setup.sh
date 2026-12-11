#!/usr/bin/env bash
# One-time Azure setup for Open WebUI, already applied. Kept as the record of
# what exists; scripts/deploy.mjs creates and updates the apps themselves.
set -euo pipefail

rg=rg-openwebui-production
loc=swedencentral

# Network: apps in snet-aca reach both databases through private endpoints.
az network vnet create -g $rg -n vnet-openwebui -l $loc --address-prefixes 10.60.0.0/16
az network vnet subnet create -g $rg --vnet-name vnet-openwebui -n snet-aca \
    --address-prefixes 10.60.0.0/27 --delegations Microsoft.App/environments
az network vnet subnet create -g $rg --vnet-name vnet-openwebui -n snet-pe \
    --address-prefixes 10.60.1.0/27
az network private-dns zone create -g $rg -n privatelink.postgres.database.azure.com
az network private-dns link vnet create -g $rg -n link-openwebui \
    -z privatelink.postgres.database.azure.com -v vnet-openwebui -e false

for pair in "pollinations-openwebui-prod $rg" "pollinations-openwebui-canary rg-openwebui-staging"; do
    read -r server server_rg <<<"$pair"
    id=$(az postgres flexible-server show -g "$server_rg" --name "$server" --query id -o tsv)
    az network private-endpoint create -g $rg -n "pe-$server" -l $loc \
        --vnet-name vnet-openwebui --subnet snet-pe \
        --private-connection-resource-id "$id" --group-id postgresqlServer \
        --connection-name "pe-$server"
    az network private-endpoint dns-zone-group create -g $rg --endpoint-name "pe-$server" \
        -n default --private-dns-zone privatelink.postgres.database.azure.com --zone-name postgres
done

# Uploads: no shared key, apps use their managed identity.
az storage account create -g $rg -n stopenwebuisweden -l $loc --sku Standard_LRS \
    --min-tls-version TLS1_2 --allow-blob-public-access false --allow-shared-key-access false
for container in openwebui-production openwebui-staging; do
    az storage container create --account-name stopenwebuisweden -n $container --auth-mode login
done

# One Container Apps environment for production and staging.
az containerapp env create -g $rg -n cae-openwebui -l $loc --enable-workload-profiles \
    --infrastructure-subnet-resource-id \
    "$(az network vnet subnet show -g $rg --vnet-name vnet-openwebui -n snet-aca --query id -o tsv)"

# After the cutover: the apps use the private endpoints, so close the public side.
for server in pollinations-openwebui-prod pollinations-openwebui-canary; do
    server_rg=$(az postgres flexible-server list --query "[?name=='$server'].resourceGroup" -o tsv)
    for rule in $(az postgres flexible-server firewall-rule list -g "$server_rg" --server-name "$server" --query "[].name" -o tsv); do
        az postgres flexible-server firewall-rule delete -g "$server_rg" --server-name "$server" --name "$rule" --yes
    done
    az postgres flexible-server update -g "$server_rg" --name "$server" --public-access Disabled
done
