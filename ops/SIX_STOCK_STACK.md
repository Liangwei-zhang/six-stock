# six-stock Stack Check

WSL 下收尾后的统一验收入口：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock
python3 ops/check_six_stock_stack.py
```

默认会优先检查 `stock` 的聚合状态接口：

- `http://127.0.0.1:3000/integrations/status`
- 如果开发态 `3000` 已被占用，会自动回退到 `http://127.0.0.1:3001/integrations/status`

如果 `stock` 没启动，会自动回退到 `stock-py`：

- `http://127.0.0.1:8000/v1/integrations/status`
- 兼容旧端口回退：`http://127.0.0.1:8012/v1/integrations/status`

## 输出含义

- `healthy`: 已接入且当前可用
- `paper`: 已接入，执行面当前跑在 paper account
- `idle`: 已接入，但离线工厂最近没有新产物
- `disabled`: 当前环境没有启用该集成
- `degraded`: 已接入但当前依赖不可用或状态不完整

## 常用命令

普通检查：

```bash
python3 ops/check_six_stock_stack.py
```

严格验收，`idle / disabled / degraded` 都视为失败：

```bash
python3 ops/check_six_stock_stack.py --strict
```

拿 JSON 结果给脚本或 CI：

```bash
python3 ops/check_six_stock_stack.py --json
```

## WSL 开发运行口径

`stock`：

- Web UI 优先在 `http://127.0.0.1:3000`
- 若 `3000` 被占用，`npm run dev` 会自动退到 `http://127.0.0.1:3001`

`stock-py`：

- Docker / compose public-api 标准端口：`http://127.0.0.1:8000`
- 本地 repo 版 public-api 回退端口：`http://127.0.0.1:8012`

`stock` 本地开发依赖固定暴露为：

- PostgreSQL: `127.0.0.1:15433`
- PgBouncer: `127.0.0.1:15432`
- Redis: `127.0.0.1:16379`

## WSL 常用启动顺序

先起 `stock` 的本地依赖：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock/stock
docker compose -f ops/docker-compose.yml up -d postgres pgbouncer redis
```

再起 `stock` 开发态：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock/stock
npm run dev
```

如果 `stock-py` 的 Docker public-api 还是旧镜像，想直接用当前仓库代码补桥接状态接口：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock/stock-py
PORT=8012 PUBLIC_API_PORT=8012 python3 -m uvicorn apps.public_api.main:app --host 0.0.0.0 --port 8012
```

`stock` 的 bridge 会先试 `8000`，拿不到有效 `stock-py` integration snapshot 时会自动回退到 `8012`。

## 可选 sidecar / 工厂补活

本地市场专家 sidecar（同时提供 `Kronos` / `FinGPT` 最小开发契约）：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock
python3 ops/local_market_expert_sidecar.py
```

`vnpy` 执行桥：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock/vnpy/examples/no_ui
python3 stock_py_bridge.py
```

补一条 `vnpy.alpha` factor snapshot：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock
cat <<'EOF' >/tmp/vnpy-factor-snapshot.json
{
  "snapshots": [
    {
      "symbol": "NVDA",
      "source": "vnpy.alpha",
      "timeframe": "1d",
      "factor_scores": {
        "trend": 0.91,
        "quality": 0.78,
        "liquidity": 0.83
      },
      "updated_at": "2026-04-15T21:00:00Z"
    }
  ]
}
EOF
python3 vnpy/examples/alpha_research/publish_factor_snapshots.py \
  --base-url http://127.0.0.1:8012 \
  --secret local-sidecar-secret \
  --input /tmp/vnpy-factor-snapshot.json
```

补一条 `Vibe-Trading` proposal：

```bash
cd /home/nico/.openclaw/workspace-rex/six-stock/Vibe-Trading/agent
python3 cli.py publish-proposal \
  --base-url http://127.0.0.1:8012 \
  --secret local-sidecar-secret \
  --proposal-id vibe-trend-001 \
  --strategy-family trend_continuation \
  --source-strategy vibe_trading_trend_stack \
  --timeframe 1d \
  --score 1.42 \
  --degradation 4.5 \
  --symbols-covered 36 \
  --win-rate 58 \
  --trade-count 48 \
  --sharpe-ratio 0.93 \
  --total-return-percent 27.4 \
  --thesis "Momentum leadership remains intact with strong breadth support." \
  --report-url "http://127.0.0.1:8020/report/demo" \
  --top-symbol NVDA \
  --top-symbol MSFT
```
