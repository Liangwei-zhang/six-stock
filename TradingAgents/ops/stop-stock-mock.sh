#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_ROOT}"
docker compose -f docker-compose.yml -f docker-compose.stock-mock.yml down --remove-orphans

echo "TradingAgents stock mock integration has been stopped."