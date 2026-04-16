#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
DEFAULT_STOCK_ROOT="${REPO_ROOT}/../stock"
STOCK_ROOT="${1:-${STOCK_REPO_ROOT:-${DEFAULT_STOCK_ROOT}}}"
STOCK_ENV_FILE="${STOCK_ENV_FILE:-${STOCK_ROOT}/.env}"

read_env_value() {
  local key="$1"
  local file_path="$2"
  local line
  line="$(grep -E "^${key}=" "${file_path}" | tail -n 1 || true)"
  printf '%s' "${line#*=}"
}

if [[ ! -d "${STOCK_ROOT}" ]]; then
  echo "Stock repository not found: ${STOCK_ROOT}" >&2
  exit 1
fi

if [[ ! -f "${STOCK_ENV_FILE}" ]]; then
  echo "Stock env file not found: ${STOCK_ENV_FILE}" >&2
  exit 1
fi

if ! docker network inspect ops_default >/dev/null 2>&1; then
  echo "Docker network ops_default was not found. Start the stock stack first." >&2
  exit 1
fi

stock_enabled="$(read_env_value TRADINGAGENTS_SERVICE_ENABLED "${STOCK_ENV_FILE}")"
stock_base_url="$(read_env_value TRADINGAGENTS_SERVICE_BASE_URL "${STOCK_ENV_FILE}")"
webhook_token="${STOCK_TRADINGAGENTS_WEBHOOK_TOKEN:-$(read_env_value TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN "${STOCK_ENV_FILE}")}"

if [[ -z "${webhook_token}" ]]; then
  echo "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN is missing in ${STOCK_ENV_FILE}" >&2
  exit 1
fi

if [[ "${stock_enabled}" != "true" && "${stock_enabled}" != "1" && "${stock_enabled}" != "yes" && "${stock_enabled}" != "on" ]]; then
  echo "Warning: stock .env has TRADINGAGENTS_SERVICE_ENABLED=${stock_enabled:-<missing>} (expected true)." >&2
fi

if [[ "${stock_base_url}" != "http://tradingagents:8020" ]]; then
  echo "Warning: stock .env has TRADINGAGENTS_SERVICE_BASE_URL=${stock_base_url:-<missing>} (expected http://tradingagents:8020)." >&2
fi

export TRADINGAGENTS_SERVICE_EXECUTION_MODE="${TRADINGAGENTS_SERVICE_EXECUTION_MODE:-mock}"
export TRADINGAGENTS_SERVICE_HOST_PORT="${TRADINGAGENTS_SERVICE_HOST_PORT:-8020}"
export STOCK_TRADINGAGENTS_WEBHOOK_URL="${STOCK_TRADINGAGENTS_WEBHOOK_URL:-http://api:3000/internal/integrations/tradingagents/job-terminal}"
export STOCK_TRADINGAGENTS_WEBHOOK_TOKEN="${webhook_token}"

cd "${REPO_ROOT}"

compose_args=(-f docker-compose.yml -f docker-compose.stock-mock.yml up -d redis tradingagents-service tradingagents-worker)
if [[ "${TRADINGAGENTS_FORCE_BUILD:-0}" == "1" ]]; then
  compose_args=(-f docker-compose.yml -f docker-compose.stock-mock.yml up -d --build redis tradingagents-service tradingagents-worker)
fi

docker compose "${compose_args[@]}"

if command -v curl >/dev/null 2>&1; then
  curl --retry 20 --retry-delay 1 --retry-connrefused -fsS "http://127.0.0.1:${TRADINGAGENTS_SERVICE_HOST_PORT}/health" >/dev/null
fi

cat <<EOF
TradingAgents stock mock integration is ready.
Stock repo: ${STOCK_ROOT}
Health URL: http://127.0.0.1:${TRADINGAGENTS_SERVICE_HOST_PORT}/health
Webhook target: ${STOCK_TRADINGAGENTS_WEBHOOK_URL}

Stop it with:
  ./ops/stop-stock-mock.sh

Force a rebuild when needed:
  TRADINGAGENTS_FORCE_BUILD=1 ./ops/start-stock-mock.sh
EOF