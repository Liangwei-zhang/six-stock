# TradingAgents Local stock Mock Quickstart

This guide starts a local TradingAgents mock stack that can talk directly to the sibling `stock` repository on the same machine.

## What it does

- runs TradingAgents in `mock` execution mode
- binds the TradingAgents HTTP API to host port `8020`
- attaches the TradingAgents service and worker to stock's Docker network `ops_default`
- publishes the TradingAgents service under the Docker alias `tradingagents`
- forwards terminal job webhooks back to stock at `http://api:3000/internal/integrations/tradingagents/job-terminal`

## Prerequisites

- the `stock` stack is already running and has created the Docker network `ops_default`
- the stock env file contains `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`
- stock is configured to call `http://tradingagents:8020`

Default stock path resolution:

- first CLI argument
- `STOCK_REPO_ROOT` environment variable
- sibling path `../stock`

## Start

From the TradingAgents repository root:

```bash
./ops/start-stock-mock.sh
```

The script reuses existing images by default. Force a rebuild only when you need one:

```bash
TRADINGAGENTS_FORCE_BUILD=1 ./ops/start-stock-mock.sh
```

Custom stock path:

```bash
./ops/start-stock-mock.sh /path/to/stock
```

Custom host port:

```bash
TRADINGAGENTS_SERVICE_HOST_PORT=8011 ./ops/start-stock-mock.sh
```

After startup, verify:

```bash
curl http://127.0.0.1:8020/health
```

## Stop

```bash
./ops/stop-stock-mock.sh
```

## Files involved

- `docker-compose.yml`
- `docker-compose.stock-mock.yml`
- `ops/start-stock-mock.sh`
- `ops/stop-stock-mock.sh`