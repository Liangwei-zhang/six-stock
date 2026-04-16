# six-stock v2.2 修订清单与实施设计

版本：`v2.2`  
日期：`2026-04-14`  
基线：`six-stock - v2.1.md`  
目标：把 v2.1 从“方向正确的设计稿”收敛为“可按仓库现状直接拆任务开发的实施文档”。

---

## 1. 结论

v2.1 的总体方向保持不变，但必须把设计进一步收敛到当前仓库的真实代码结构上。

当前 `six-stock` 仓库内 7 个项目的实际角色可以确认如下：

| 项目 | 当前源码状态 | 在 six-stock 中的正确定位 |
|---|---|---|
| `stock-py` | 已有 scanner、ranking-aware strategy、projection enricher、TradingAgents webhook、CalibrationFeedbackLoop、public/admin API | 在线控制平面主脑，MVP 主战场 |
| `stock` | 已有 `signalIngest`、alert service、report/export、subscriber/platform/admin 三端壳 | 展示层、推送前端、反馈采集层 |
| `TradingAgents` | 已有 service/report webhook schema、stock integration contract、service skeleton | 按需 escalation / structured review 层 |
| `Kronos` | 已有本地模型与 batch prediction 代码，无现成 stock webhook 适配层 | 价格预测 sidecar，需封装为 enricher |
| `FinGPT` | 已有 forecaster / sentiment / RAG 方案，但无现成 stock-py 适配层 | 文本金融信号 sidecar，需封装为 enricher |
| `vnpy` | `vnpy.alpha`/`lab`/`dataset`/`model` 结构完整 | 离线因子研究工厂，不进入热路径 |
| `Vibe-Trading` | 更像策略孵化与多 agent 研究平台 | 离线策略工厂 / 后续 Promotion Gate 输入 |

因此，v2.2 的核心不是推翻 v2.1，而是做 4 个收敛：

1. 把 `L1-L5` 的行为语义写成单一真源。
2. 把 `MetaGate` 从“设计概念”落成 `stock-py` 的可调用模块。
3. 把 `Kronos/FinGPT` 统一接入 `market_snapshot_enricher` 管线。
4. 把 `TradingAgents` 的“结构化 review”扩展到 router 之外的 service / mapper / schema / tests。

---

## 2. 源码事实校正

### 2.1 `stock-py` 当前真实在线链路

当前在线主链路不是一张白纸，而是：

`ScannerWorker.run_once()`  
→ `process_symbol()`  
→ `load_market_snapshot()`  
→ `ScannerSnapshotService.build_snapshot()`  
→ `load_strategy_rankings()`  
→ `LiveStrategyEngine.build_signal_candidate()`  
→ `StrategySelector.select()`  
→ `score_candidate_breakdown()`  
→ `persist_signal()` / `publish_signal_generated()`

这意味着：

- `MetaGate` 不应该另起一条并行链路，而应嵌回 `StrategySelector` / `LiveStrategyEngine`。
- `Kronos/FinGPT` 不应该直接把逻辑塞进 `load_market_snapshot()`，而应复用已有 `market_snapshot_enricher` 与 `_merge_snapshot_enrichment()`。
- `expert_signals` 最自然的承载位置仍然是 `analysis` JSON，而不是新的数据库表。

### 2.2 `stock` 当前真实职责

`stock` 不是交易主脑，而是：

- `/app`、`/platform`、`/admin` 三端 UI
- `server/routes/signalIngest.ts` 等对接入口
- `src/services/alertService.ts`
- report/export 相关能力

所以 v2.2 中前端工作只应聚焦：

- L1-L5 预警展示
- 结构化 report / review 查看器
- 用户反馈采集

不应把策略核心再复制到 `stock`。

### 2.3 `TradingAgents` 当前真实接入面

当前 `stock-py` 已接了 `TradingAgentsWebhookService`、`TradingAgentsProjectionMapper`、`TradingAgentsJobTerminalEvent`，而 `TradingAgents` 仓库自身已有：

- `integration/stock/TradingAgentsClient.ts`
- `integration/stock/TradingAgentsWebhookReceiver.ts`
- `tradingagents/service/schemas.py`
- `tradingagents/report_service/schemas.py`

所以结构化 review 改造必须覆盖：

- `stock-py/apps/public_api/routers/tradingagents_webhook.py`
- `stock-py/domains/tradingagents/webhook_service.py`
- `stock-py/domains/tradingagents/projection_mapper.py`
- `stock-py/domains/tradingagents/schemas.py`
- `TradingAgents` 侧 webhook 输出 schema

仅修改 router 会低估工作量，也会让契约失真。

### 2.4 `vnpy.alpha` 当前真实定位

`vnpy` 仓库中的 `vnpy.alpha` 具备完整的：

- dataset
- model
- strategy
- lab

这证明 v2.1 把它放回离线是对的。v2.2 进一步明确：

- 不做在线 sidecar
- 不做 scanner 热路径推理
- 只产出 `factor_snapshot`
- 通过 lookup 注入 `stock-py`

### 2.5 `Kronos` 与 `FinGPT` 当前真实适配成本

两者都更像“模型/研究仓库”，不是即插即用服务：

- `Kronos` 有 predictor、batch forecast、examples
- `FinGPT` 有 forecaster、sentiment、RAG、多种模型路径

所以 v2.2 不假设“直接部署现成服务即完成”，而是要求在 `stock-py` 内封装：

- `KronosSignalEnricher`
- `FinGPTSignalEnricher`
- 可替换的 transport / adapter 层

---

## 3. v2.2 修订清单

### 3.1 必须改

1. `L1-L5` 行为语义统一  
   单一真源必须输出：`decision_level`、`persist_allowed`、`publish_allowed`、`escalate_allowed`、`suppressed_reasons`、`deferred_reasons`。

2. `MetaGate v1` 实现落地  
   从文档伪代码升级为真实模块，`StrategySelector._build_alert_decision()` 仅保留兼容壳。

3. `rules_score` 去重  
   `MetaGate` 只接“未混入 forecast bonus 的规则分”，不能再直接吃 `clamped_total`。

4. `expert_signals` API 契约补齐  
   public breakdown、shadow run、调试工具统一读结构化 schema。

5. `Kronos/FinGPT` 接入统一 enricher pipeline  
   禁止在 scanner 主函数内散落实例化逻辑。

6. `TradingAgents` 改造范围修正  
   router、service、mapper、schema、测试一起改。

### 3.2 建议改

1. 把 `MetaGate` 的 score 解释与降级原因持久化到 `analysis.meta_gate`
2. 给 `expert_signals` 增加 version 字段，防止未来前端契约漂移
3. 给 `TradingAgents gate_adjustment` 加硬上限与来源记录
4. 给 `Kronos/FinGPT` 加 timeout / degrade / stale 标记

### 3.3 可延期

1. ClickHouse
2. Kelly / Quarter-Kelly
3. vnpy execution bridge
4. Vibe-Trading Promotion Gate
5. calibrated probability / Isotonic

---

## 4. v2.2 目标架构

### 4.1 在线链路

`stock-py` 在线链路在 v2.2 中应收敛为：

1. `ScannerWorker.load_market_snapshot()`
2. `ScannerSnapshotService.build_snapshot()`
3. `market_snapshot_enricher` 串联：
   - `SequenceProjectionSnapshotEnricher`
   - `KronosSignalEnricher`
   - `FinGPTSignalEnricher`
   - `FactorSnapshotLookupEnricher`
4. `LiveStrategyEngine.build_signal_candidate()`
5. `StrategySelector.select()`
6. `MetaGate.evaluate()`
7. `AlertEngine.classify_and_dispatch()`
8. `persist / publish / escalate`

### 4.2 离线链路

1. `vnpy.alpha` 训练与因子产出
2. `Vibe-Trading` 策略孵化与实验
3. `CalibrationFeedbackLoopService` 回放结果校准
4. 后续 Promotion Gate 决定是否进入在线 ranking / factor source

---

## 5. 核心设计

### 5.1 L1-L5 单一语义

v2.2 明确五级含义：

| Level | 语义 | persist | publish | escalate |
|---|---|---:|---:|---:|
| `L1` | 强信号，直接预警 | 是 | 是 | 否 |
| `L2` | 中强信号，直接预警 | 是 | 是 | 否 |
| `L3` | 观察级，只记录 | 是 | 否 | 否 |
| `L4` | 冲突级，等待研报/复核 | 是 | 否 | 是 |
| `L5` | 抑制，不进入后续链路 | 否 | 否 | 否 |

规则：

- `publish_allowed=True` 只允许出现在 `L1/L2`
- `persist_allowed=False` 只允许出现在 `L5`
- `L4` 必须有明确的 escalation 原因，不是泛化的“弱信号”

### 5.2 MetaGate v1 真正落地

新增：

- `stock-py/domains/signals/meta_gate.py`

输入：

- `rules_score`
- `combined_score`
- `degradation_penalty`
- `kronos_signal`
- `fingpt_signal`
- `regime`
- `symbol_history`

输出：

- `decision_level`
- `composite_score`
- `persist_allowed`
- `publish_allowed`
- `escalate_allowed`
- `suppressed_reasons`
- `deferred_reasons`
- `score_components`
- `source_availability`
- `disagreement_score`

设计约束：

- 第一阶段输出是 `composite_score`，不是 probability
- 允许 source 缺失时重分配权重
- source disagreement 触发 `L4`
- `gate_adjustment.score_delta` 上限 `±15`

### 5.3 `rules_score` 定义修正

v2.2 固定规则：

- `rules_score` = `score_breakdown.rules_clamped_total`
- `rules_clamped_total` = 纯规则得分，不含 `forecast_alignment_bonus`
- `clamped_total` = 规则分 + forecast bonus 之后的展示/候选分

因此：

- `StrategySelector` 仍可用 `combined_score`
- `MetaGate` 只能读取未混 forecast 的 rules 分
- `Kronos` 既不能在 `rules_score` 中算一次，又在 `kronos_signal` 中再算一次

### 5.4 `expert_signals` 契约

`analysis.expert_signals` 在 v2.2 固定为：

```json
{
  "version": "v1",
  "model_forecast": {},
  "kronos_signal": {},
  "fingpt_signal": {},
  "factor_snapshot": {},
  "alert_decision": {},
  "meta_gate": {}
}
```

要求：

- public API 返回结构化字段
- 前端与 shadow run 只能消费 schema 暴露字段
- 禁止依赖 `analysis` 内部任意散字段

### 5.5 `Kronos/FinGPT` 接入方式

v2.2 不采用“scanner 内部 if/else new service”的方式，而采用：

- `CompositeMarketSnapshotEnricher`
  - `SequenceProjectionSnapshotEnricher`
  - `KronosSignalEnricher`
  - `FinGPTSignalEnricher`
  - `FactorSnapshotLookupEnricher`

优势：

- 可统一 timeout / fallback
- 可统一 benchmark 开关
- 可统一测试注入
- 后续可接更多专家模型

### 5.6 `TradingAgents` 结构化 review

TradingAgents 必须回调结构化 review，而不是自由文本摘要。推荐最小契约：

```json
{
  "review_id": "TA-20260414-AAPL-001",
  "request_id": "req-1",
  "job_id": "job-1",
  "ticker": "AAPL",
  "status": "completed",
  "final_action": "hold",
  "decision_summary": "conflicting price/news evidence",
  "review": {
    "stance": "neutral",
    "confidence": 0.64,
    "gate_adjustment": {
      "score_delta": -8,
      "target_level": "L4",
      "reason": "price/news disagreement remains unresolved"
    },
    "risks": [
      "earnings event proximity",
      "news sentiment dispersion"
    ],
    "next_checks": [
      "wait for filing",
      "recheck after cash-session close"
    ]
  },
  "result_payload": {}
}
```

`stock-py` 侧要做的不是“把 JSON 收下来”，而是：

- schema 校验
- mapper 归一化
- service 写库
- 回写 `analysis.expert_signals.tradingagents_review`
- 回写 `meta_gate_adjustment`

---

## 6. 分项目实施设计

### 6.1 `stock-py`

#### 必改文件

- `domains/signals/meta_gate.py` 新增
- `domains/signals/strategy_selector.py`
- `domains/signals/live_strategy_engine.py`
- `apps/workers/scanner/worker.py`
- `domains/signals/calibration_proposal_service.py`
- `apps/public_api/routers/strategy_breakdown.py`
- `apps/public_api/routers/tradingagents_webhook.py`
- `domains/tradingagents/webhook_service.py`
- `domains/tradingagents/projection_mapper.py`
- `domains/tradingagents/schemas.py`

#### 新增文件

- `domains/signals/kronos_signal_enricher.py`
- `domains/signals/fingpt_signal_enricher.py`
- `domains/signals/factor_snapshot_lookup_enricher.py`
- `domains/signals/composite_market_snapshot_enricher.py`
- `domains/signals/alert_engine.py`

#### 测试

- `tests/unit/signals/test_meta_gate.py`
- `tests/unit/signals/test_kronos_signal_enricher.py`
- `tests/unit/signals/test_fingpt_signal_enricher.py`
- `tests/unit/tradingagents/test_projection_mapper.py`
- `tests/integration/public/test_strategy_breakdown_router.py`
- `tests/integration/public/test_tradingagents_webhook_router.py`

### 6.2 `stock`

#### 前端工作

- 预警列表支持 L1-L5 badge
- L3/L4 与 L1/L2 显示逻辑分离
- report viewer 支持 `expert_signals` / `TradingAgents review`
- 用户反馈写回 `stock-py`

#### 建议新增

- `src/modules/alerts/alert-levels.ts`
- `src/modules/reports/review-schema.ts`

### 6.3 `TradingAgents`

#### 工作目标

- 输出 stock-py 可消费的结构化 review
- 保持原始 result payload 兼容

#### 建议修改

- `TradingAgents/tradingagents/service/schemas.py`
- `TradingAgents/tradingagents/report_service/schemas.py`
- `TradingAgents/integration/stock/TradingAgentsWebhookReceiver.ts`

### 6.4 `Kronos`

#### 目标

- 不改模型核心
- 增加轻薄 adapter 层，产出 `kronos_signal`

#### `kronos_signal` 最小格式

```json
{
  "source": "kronos",
  "direction": "buy",
  "confidence": 0.72,
  "predicted_return_pct": 2.8,
  "horizon_bars": 5,
  "sample_count": 8,
  "generated_at": "..."
}
```

### 6.5 `FinGPT`

#### 目标

- 聚焦新闻/事件/文本信号
- 不把完整 RAG 系统硬塞进 Phase B MVP

#### `fingpt_signal` 最小格式

```json
{
  "source": "fingpt",
  "sentiment": "positive",
  "confidence": 0.68,
  "headline_count": 12,
  "summary": "earnings tone improved",
  "generated_at": "..."
}
```

### 6.6 `vnpy`

#### 目标

- 只负责离线 factor pipeline

#### 产出格式

`factor_snapshot`：

```json
{
  "source": "vnpy.alpha",
  "as_of_date": "2026-04-14",
  "model_name": "lgb_alpha158",
  "score": 0.61,
  "rank_pct": 0.84,
  "features": {
    "alpha_158": 0.77
  }
}
```

### 6.7 `Vibe-Trading`

#### 目标

- 只做离线策略孵化与研究工厂
- 不接在线 scanner

---

## 7. 开发阶段

### Phase A：把 v2.1 变成真实 MVP 基线

1. 收敛 `L1-L5` 单一真源
2. 新增 `MetaGate`
3. 接入 `rules_score` 去重
4. 补 `expert_signals` schema 与 API

完成标准：

- L3 只记录不推送
- L4 只记录并触发 escalation
- L5 不持久化
- breakdown API 能稳定返回 `expert_signals`

### Phase B：专家信号融合

1. `KronosSignalEnricher`
2. `FinGPTSignalEnricher`
3. `CompositeMarketSnapshotEnricher`
4. `MetaGate` 三信号融合

完成标准：

- scanner 可在 source 缺失时降级运行
- benchmark 能对比 `rules only` / `rules + kronos` / `rules + kronos + fingpt`

### Phase C：TradingAgents escalation

1. `TradingAgents` 输出结构化 review
2. `stock-py` schema / mapper / service / router 接入
3. `L4` escalation 可回写 `gate_adjustment`
4. `stock` 前端可查看 review

完成标准：

- `L4` 有真实 conflict resolution 链路
- review viewer 可展示结构化风险与 next checks

### Phase D：离线研究工厂

1. `vnpy.alpha` factor snapshot
2. `Vibe-Trading` 策略孵化
3. Calibration 扩展 expert signal weights

---

## 8. 风险与约束

1. 不把 `TradingAgents` 的自然语言摘要直接当机器决策输入  
   只能消费结构化字段。

2. 不把 `FinGPT` 的长文本结论直接映射成大幅 score delta  
   文本模型必须经过 schema 压缩。

3. 不在 Phase A/B 引入概率口径  
   一律使用 `composite_score`。

4. 不让 `vnpy.alpha` 进入热路径  
   只读快照，不做在线计算。

5. `gate_adjustment.score_delta` 上限为 `±15`

---

## 9. v2.2 任务表

### 必须改

- 新增 `domains/signals/meta_gate.py`
- `StrategySelector` 改为调用 `MetaGate`
- `ScannerWorker` 严格执行 `persist/publish/escalate`
- `LiveStrategyEngine` 暴露 `rules_score`
- `strategy_breakdown` 暴露 `expert_signals`
- `TradingAgents` 结构化 review schema 落地

### 建议改

- `CompositeMarketSnapshotEnricher`
- `KronosSignalEnricher`
- `FinGPTSignalEnricher`
- `alert_engine.py`
- calibration 扩展 `expert_signal_weights`

### 可延期

- alerts REST / WebSocket 新路由
- report viewer 大改版
- factor snapshot 全链路
- paper trading / vnpy bridge
- probability calibration

---

## 10. 最终判断

如果按 v2.2 收敛后再开工，这个项目可以从“设计方向 8.5/10、直接实施 7/10”，提升到：

- 设计方向：`9/10`
- 可实施性：`8.8/10`

原因不是想法变更多，而是：

- 每个项目的角色被钉死了
- 每个接入点都落回现有源码结构
- 每个高风险点都被约束成可测试的接口
- 任务拆分可以直接按仓库文件进行

下一步建议实施顺序：

1. `MetaGate` 文件与 selector 接线
2. `CompositeMarketSnapshotEnricher`
3. `TradingAgents structured review`
4. `stock` 前端 L1-L5 / report viewer

