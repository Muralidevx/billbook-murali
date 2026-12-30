#!/usr/bin/env bash
# Puts BillBook on Azure App Service, free F1 plan. Run it again to publish an update; your data is kept.
#   ./deploy/azure-deploy.sh <app-name> [region]
set -euo pipefail
APP="${1:-}"; REGION="${2:-centralindia}"
[[ "$APP" =~ ^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$ ]] || { echo "Usage: $0 <app-name> [region]   (small letters, digits and -; must be unique in Azure)"; exit 1; }
GROUP="${RESOURCE_GROUP:-billbook-rg}"; PLAN="${PLAN:-billbook-free}"
cd "$(dirname "$0")/.."
command -v az >/dev/null || { echo "Install the Azure CLI first: https://learn.microsoft.com/cli/azure/install-azure-cli"; exit 1; }
az account show >/dev/null 2>&1 || { echo "Sign in first: az login"; exit 1; }
echo "Subscription: $(az account show --query name -o tsv)"
echo "App: $APP   Group: $GROUP   Plan: $PLAN (F1, free)   Region: $REGION"
read -r -p "Continue? [y/N] " yes; [[ "$yes" == [yY]* ]] || exit 0

az group create -n "$GROUP" -l "$REGION" -o none
az appservice plan show -g "$GROUP" -n "$PLAN" -o none 2>/dev/null || az appservice plan create -g "$GROUP" -n "$PLAN" --is-linux --sku F1 -l "$REGION" -o none
KEY=""
if ! az webapp show -g "$GROUP" -n "$APP" -o none 2>/dev/null; then
  az webapp create -g "$GROUP" -p "$PLAN" -n "$APP" --runtime "NODE:24-lts" -o none
  KEY="$(openssl rand -hex 12)"
  az webapp config appsettings set -g "$GROUP" -n "$APP" -o none --settings SETUP_KEY="$KEY"
fi
# Data lives in /home/billbook, outside the app folder, so publishing never touches it.
az webapp config appsettings set -g "$GROUP" -n "$APP" -o none --settings NODE_ENV=production DATA_DIR=/home/billbook DB_VFS=unix-none \
  WEBSITES_ENABLE_APP_SERVICE_STORAGE=true SCM_DO_BUILD_DURING_DEPLOYMENT=false
az webapp config set -g "$GROUP" -n "$APP" -o none --startup-file "node --disable-warning=ExperimentalWarning server.js" --ftps-state Disabled --min-tls-version 1.2
az webapp update -g "$GROUP" -n "$APP" -o none --https-only true

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
zip -qr "$TMP/app.zip" server.js package.json src public -x '*.DS_Store' 'src/demo.js'
az webapp deploy -g "$GROUP" -n "$APP" --src-path "$TMP/app.zip" --type zip -o none
echo; echo "Published: https://$(az webapp show -g "$GROUP" -n "$APP" --query defaultHostName -o tsv)"
[[ -z "$KEY" ]] || echo "Setup key (needed once, on the first screen): $KEY"
