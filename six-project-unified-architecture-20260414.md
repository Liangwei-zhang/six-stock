# 六项目统一架构图与落地设计

文档版本：`v1`

生成时间：`2026-04-14`

适用范围：
- `stock-py`
- `TradingAgents`
- `FinGPT`
- `Kronos`
- `Vibe-Trading`
- `vnpy`

补充说明：
- 本文将 `stock` 视为可选兼容层/展示层，不纳入核心六项目。
- 本文目标不是做“技术综述”，而是给出一套能真正落地、能提高胜率、能继续演进到仿真和实盘的统一系统架构。

---

## 1. 设计目标

这套系统的最终目标，不是做一个“会分析股票的 AI”，而是做一条完整的能力链：

1. 自动发现候选标的和机会。
2. 对机会做多源信号分析和冲突消解。
3. 做发布闸门控制，只发布高条件胜率的机会。
4. 进入纸面交易和实盘执行。
5. 将结果反馈回研究系统，持续做校准、淘汰和增强。

换句话说，这不是一个单模型系统，而是一个分层系统：

- 研究层负责“发现什么可能有效”
- 决策层负责“现在该不该发”
- 执行层负责“怎么真正下单和风控”
- 学习层负责“下次怎么更准”

---

## 2. 总体结论

六个项目里，没有任何一个项目应该单独成为“唯一核心”。

最优解是：

- `stock-py` 做主控制平面和发布闸门
- `TradingAgents` 做高价值样本复核与解释层
- `FinGPT` 做文本金融专家头
- `Kronos` 做价格路径专家头
- `Vibe-Trading` 做策略创意工厂与统计验证工厂
- `vnpy` 做执行平面、仿真盘、网关、OMS 和风控基础设施

一句话概括：

`stock-py` 决定发不发，`TradingAgents` 决定有争议时怎么解释，`FinGPT/Kronos` 决定信号更准，`Vibe-Trading` 决定新策略怎么孵化，`vnpy` 决定最终怎么安全赚钱。

---

## 3. 为什么现阶段会卡瓶颈

当前瓶颈不是“模型不够多”，而是“层次不清楚”。

主要问题有四类：

### 3.1 研究、决策、执行混在一起

- `TradingAgents` 擅长多角色分析和报告生成，但不适合作为全量热路径的最终判决器。
- `Vibe-Trading` 擅长自然语言驱动研究、策略生成和回测，但不适合做稳定低延迟在线发布。
- `vnpy` 擅长实盘执行、风控、网关和 OMS，但不负责文本分析和信号发现。

如果把这些层混在一起，结果就是：

- 在线路径变慢
- 输出不稳定
- 调试难
- 回测与线上不一致

### 3.2 预测头和发布闸门没有解耦

当前 `stock-py` 已经有一个不错的在线决策骨架：

- 扫描器有 market snapshot enrichment 扩展点
- `model_forecast` 已经可以接入额外模型信号
- 策略选择器已经有 ranking、signal fit、regime bias、degradation penalty
- benchmark 脚本已经支持 `ranking_only` 和 `forecast_enriched` 比较

这说明它适合做主决策引擎，而不是再被别的框架替代。

### 3.3 文本专家和价格专家还没结构化接入

现在你最缺的不是“更多报告”，而是：

- 一个真正的文本金融专家头
- 一个真正的价格路径专家头
- 一个把两者和规则信号统一融合的发布闸门

### 3.4 缺少执行闭环

如果没有 `vnpy` 这样的执行层，系统就容易停留在：

- 推荐不错
- 预警不错
- 真下单以后滑点、延迟、风险约束、仓位管理全部另起炉灶

这样研究层和真实收益层会完全脱节。

---

## 4. 六项目角色定位表

| 项目 | 最佳定位 | 是否热路径核心 | 对胜率的主要价值 | 是否应该替代其他项目 |
|---|---|---:|---|---|
| `stock-py` | 控制平面、发布闸门、信号融合、公共 API | 是 | 统一信号、提升条件胜率、控制发布率 | 不应被替代，应作为主系统 |
| `TradingAgents` | 高价值样本复核、解释、冲突消解 | 否 | 处理复杂争议样本，减少重大误判 | 不应做全量主判决 |
| `FinGPT` | 文本金融专家头 | 否 | 事件、情绪、财报、催化剂理解 | 不应替代 orchestration |
| `Kronos` | 价格路径专家头 | 否 | 方向、区间、波动、路径分歧 | 不应替代决策引擎 |
| `Vibe-Trading` | 策略孵化、回测、统计验证工厂 | 否 | 孵化新 alpha，筛掉虚假策略 | 不应进主热路径 |
| `vnpy` | 执行平面、OMS、风控、仿真盘、网关 | 否 | 把分析收益真正转化为账户收益 | 不应承担研究和 LLM 判决 |

---

## 5. 总体逻辑架构图

```mermaid
flowchart TD
    A["Market Data / News / Filings / Social / Macro"] --> B["stock-py: Ingestion + Scanner + Snapshot Builder"]

    B --> C["Kronos Sidecar: Price Path Expert"]
    B --> D["FinGPT Sidecar: Text/Event Expert"]
    B --> E["Rules + Ranking + Regime Engine"]

    C --> F["Expert Signals Store"]
    D --> F
    E --> F

    F --> G["stock-py Meta Gate<br/>publish / watch / suppress"]

    G -->|High confidence| H["Recommendation API / Alert API"]
    G -->|Conflict / high value / event-driven| I["TradingAgents Review Layer"]
    I --> G

    G -->|Execution intent| J["vnpy Bridge"]
    J --> K["vnpy OMS / Risk / Gateway / Paper / Live"]

    K --> L["Trades / Positions / PnL / Slippage / Risk Events"]
    L --> M["Feedback Store"]

    M --> N["Vibe-Trading Research Factory"]
    M --> O["vnpy.alpha Research Lab"]
    N --> P["Candidate Strategies / Validation Reports"]
    O --> P
    P --> Q["Promotion Gate"]
    Q --> B
```

这张图表达的是三个核心事实：

1. 在线主脑是 `stock-py`
2. 执行主脑是 `vnpy`
3. `FinGPT/Kronos/TradingAgents/Vibe-Trading` 都是围绕主脑服务的专业层，而不是取代主脑

---

## 6. 控制平面与执行平面的分离

整个系统必须明确分为两大平面：

### 6.1 控制平面

控制平面负责：

- 扫描和候选发现
- 信号融合
- 条件胜率建模
- publish/watch/suppress
- 复核触发
- 推荐输出

控制平面的核心就是 `stock-py`。

### 6.2 执行平面

执行平面负责：

- 订单路由
- 仓位与账户
- 网关连接
- 下单风控
- 纸面仿真
- 实盘执行
- 执行后回报

执行平面的核心就是 `vnpy`。

### 6.3 为什么必须分开

如果不分开，会出现三个严重问题：

1. 研究系统会被执行系统的稳定性要求拖垮
2. 执行系统会被 LLM/Agent 的非确定性拖垮
3. 无法准确区分“信号差”还是“执行差”

这会直接阻碍你提高真实收益率。

---

## 7. 在线推荐链路

在线链路是“真正提高胜率”的核心。

### 7.1 在线链路目标

在线路径追求的不是全量覆盖，而是高质量筛选。

核心优化目标应该是：

- `P(success | published)` 最大化
- `precision@topK` 最大化
- `expectancy` 最大化
- `profit factor` 最大化
- `drawdown` 受控
- `publish rate` 受控

这意味着系统必须学会“不发”。

### 7.2 在线链路图

```mermaid
flowchart LR
    A["Universe / Scanner"] --> B["Snapshot Builder"]
    B --> C["Rule Signal"]
    B --> D["Kronos Forecast"]
    B --> E["FinGPT Event Signal"]
    C --> F["Unified Expert Signals"]
    D --> F
    E --> F
    F --> G["Meta Calibrator"]
    G --> H["publish"]
    G --> I["watch"]
    G --> J["suppress"]
    G --> K["TradingAgents escalation"]
```

### 7.3 在线链路的真实主线

在线链路应该遵循：

1. 先用规则和 ranking 快速扫描全市场
2. 再用 `Kronos` 评估价格路径先验
3. 再用 `FinGPT` 评估文本事件风险和催化剂强度
4. 再进入 `stock-py` meta gate
5. 只有高价值冲突样本才进入 `TradingAgents`

这个顺序比“先把所有票都丢给 agent 辩论”更合理。

---

## 8. 离线研究链路

离线链路决定系统未来能不能持续变强。

### 8.1 离线链路目标

离线链路要解决的是：

- 新策略怎么发现
- 新特征怎么测试
- 新模型怎么晋升
- 哪些策略该淘汰
- 哪些环境下某个信号更有效

### 8.2 离线链路图

```mermaid
flowchart TD
    A["Historical Data + Trade Outcomes"] --> B["Vibe-Trading Research Factory"]
    A --> C["vnpy.alpha Lab"]
    B --> D["Candidate Rule Strategies"]
    B --> E["Validation Reports"]
    C --> F["Factor / ML Models"]
    C --> G["Signal Quality Analysis"]
    D --> H["Promotion Gate"]
    E --> H
    F --> H
    G --> H
    H --> I["stock-py deployable enrichers / calibrators / rankings"]
```

### 8.3 `Vibe-Trading` 和 `vnpy.alpha` 的边界

两者都能做研究，但定位不同：

- `Vibe-Trading` 更偏自然语言驱动、策略创意、技能库、回测验证工作台
- `vnpy.alpha` 更偏传统量化研究实验室、多因子/ML、面向数据和模型的规范投研

建议：

- 用 `Vibe-Trading` 产出“候选想法”和“策略原型”
- 用 `vnpy.alpha` 产出“更规范的因子/模型验证”
- 最终只有通过 Promotion Gate 的内容才能进入 `stock-py`

---

## 9. 各项目详细职责

## 9.1 `stock-py`

### 核心定位

`stock-py` 是整个系统的在线决策中枢。

它应承担：

- 市场扫描
- 快照标准化
- 规则信号生成
- 多源专家信号融合
- publish/watch/suppress 决策
- 对外 API 和策略拆解展示
- benchmark 和线上评估

### 为什么它应该做主中枢

因为它已经有现成的结构：

- 扫描器的 snapshot enrichment 位
- `model_forecast` 注入位
- 策略选择器和 regime/ranking 融合
- benchmark 脚本
- public API 展示层

当前最重要的几个接入点：

- `apps/workers/scanner/worker.py`
- `domains/signals/sequence_projection_snapshot_enricher.py`
- `domains/signals/live_strategy_engine.py`
- `domains/signals/strategy_selector.py`
- `domains/signals/calibration_service.py`
- `run_live_strategy_goal_benchmark.py`
- `apps/public_api/routers/strategy_breakdown.py`

### 当前短板

当前 `stock-py` 的短板不是结构，而是信号头还太弱：

- 现在的 `SequenceProjectionSnapshotEnricher` 只是一个很轻的加权收益投影基线，不是强模型。
- `CalibrationService` 也还是较保守的 bounded multiplier 机制，不是 learned meta-calibrator。

### 未来职责边界

`stock-py` 不应该：

- 自己生成大段研究报告
- 自己扮演多角色投资委员会
- 自己直接承担交易网关职责

它应该只专注于：

- 统一 schema
- 统一融合
- 统一发布

---

## 9.2 `TradingAgents`

### 核心定位

`TradingAgents` 不应再做全量热路径的最终判决器。

它最适合做：

- 高价值标的复核
- 复杂冲突样本复核
- 事件窗口复核
- 给人工看得懂的解释
- 在多源信号矛盾时形成 structured review

### 为什么不适合做热路径主脑

当前核心问题很明确：

- 它最终仍在把长文本总结成一个 `BUY/HOLD/SELL` 结果
- 末端甚至还依赖 LLM 从全文再提取评级

这天然不稳定。

`tradingagents/graph/signal_processing.py` 当前就是典型的自由文本后二次抽取模式。

### 应该怎么改

`TradingAgents` 的输出必须升级成结构化对象，而不是只有长文和最终一个词。

推荐新增输出结构：

```json
{
  "final_action": "buy",
  "confidence": 0.71,
  "disagreement_score": 0.34,
  "review_trigger": "kronos_fingpt_conflict",
  "evidence_quality": 0.78,
  "bull_points": [],
  "bear_points": [],
  "risk_flags": [],
  "decision_summary": "..."
}
```

### 触发规则

只有以下场景才调用 `TradingAgents`：

- `Kronos` 与规则信号冲突大
- `FinGPT` 检测到高强度事件
- 高市值、高关注度标的
- 财报/指引/宏观事件窗口
- 需要面向人类输出解释时

### 不应承担的工作

- 不应对全 universe 每个 symbol 跑完整分析链
- 不应承担 publish gate
- 不应承担 execution

---

## 9.3 `FinGPT`

### 核心定位

`FinGPT` 应作为文本金融专家头接入，而不是作为整套系统外壳接入。

它最适合输出结构化金融文本信号：

- headline direction
- event type
- catalyst strength
- sentiment score
- filing risk flags
- evidence spans

### 最适合接入的位置

作为 `stock-py` 的 sidecar expert signal 服务：

- 输入：news/social/filings/earnings call transcript
- 输出：结构化文本信号

### 推荐输出 schema

```json
{
  "source": "fingpt",
  "signal_type": "text_event",
  "event_direction": "buy",
  "event_type": "earnings_beat",
  "sentiment_score": 0.82,
  "catalyst_strength": 0.76,
  "document_risk_flags": [
    "guidance_cut",
    "margin_pressure"
  ],
  "evidence_count": 5,
  "source_alignment": 0.61,
  "summary": "..."
}
```

### 接入原则

- 不要把 `FinGPT` 放进 data vendor 层
- 不要让 `FinGPT` 直接输出最终下单建议
- 不要让 `FinGPT` 直接替代 `TradingAgents`

它只负责把文本世界压缩成金融专业的结构化信号。

---

## 9.4 `Kronos`

### 核心定位

`Kronos` 是价格路径专家头。

它负责回答的不是“为什么涨跌”，而是：

- 接下来路径更像上行还是下行
- 未来区间有多宽
- 波动是否会放大
- 多样本路径分歧有多大

### 最适合接入的位置

作为 `stock-py` 的 forecast sidecar，替代当前轻量 baseline。

### 推荐输出 schema

```json
{
  "source": "kronos",
  "model_name": "kronos",
  "direction": "buy",
  "confidence": 0.69,
  "probability": 0.66,
  "predicted_return_pct": 2.4,
  "target_price": 153.2,
  "expected_volatility": 3.1,
  "path_dispersion": 0.44,
  "range_low": 148.1,
  "range_high": 156.8,
  "context_bars": 120,
  "horizon_bars": 5
}
```

### 特别重要的设计点

不要只取均值路径。

`Kronos` 现在的多样本推理最后会取平均，这会损失非常关键的不确定性信息。  
未来接入时，应该保留：

- sample mean
- sample std
- percentile band
- disagreement / dispersion

其中 `path_dispersion` 本身就应该进入 publish gate。

### 最佳用途

- 提高短周期方向判断质量
- 做 universe ranking 的前置过滤
- 给 rule signal 做二次确认
- 给 `TradingAgents` 提供市场结构先验

---

## 9.5 `Vibe-Trading`

### 核心定位

`Vibe-Trading` 是策略孵化工厂，不是在线主脑。

它最有价值的三个资产：

- 技能库
- swarm 研究流程
- 跨市场 backtest 与统计验证骨架

### 最佳职责

- 从自然语言想法快速生成策略原型
- 用技能库快速补行业/市场分析框架
- 做多市场回测和验证
- 产出候选 `SignalEngine`、研究报告和验证报告

### 为什么不能当在线主脑

因为它本质上还是 agent + tool loop + write code + run backtest 的研究工作台。  
这非常适合离线，不适合做低延迟稳定发布路径。

### 推荐使用方式

把它当作“Alpha Factory”：

1. 分析主题和想法
2. 生成候选策略和研究框架
3. 跑回测
4. 跑统计验证
5. 通过 Promotion Gate 后，把结果固化进 `stock-py`

### 最应该复用的东西

- 技能库方法学
- data routing 思路
- swarm preset 的组织经验
- validation 框架

### 最不应该直接复用的东西

- agent 在线热路径主判决
- tool-heavy 的实时生产执行链

---

## 9.6 `vnpy`

### 核心定位

`vnpy` 是执行平面。

它负责：

- 事件驱动引擎
- 主引擎和 OMS
- 网关
- 账户、持仓、订单、成交
- 纸面仿真
- 实盘执行
- 风控与组合管理

### 为什么必须要它

如果没有执行平面，系统就只会停留在：

- 会分析
- 会推荐
- 不知道真实下单以后会发生什么

而真正赚钱靠的是：

- 下单时机
- 滑点
- 仓位
- 撤单
- 风险限制
- 组合暴露

这些都是 `vnpy` 擅长的。

### 在架构里的位置

`stock-py` 输出的不是直接下单，而是 `execution_intent`。  
`vnpy bridge` 负责把 `execution_intent` 翻译成：

- 订阅
- 下单
- 撤单
- 调仓
- 组合约束

### `vnpy.alpha` 的位置

`vnpy.alpha` 不是主执行层，而是 `vnpy` 生态里的研究实验室层。  
它和 `Vibe-Trading` 一样用于离线研究，但更偏规范量化和多因子/ML。

---

## 10. 统一数据模型

整个系统成败的关键，不是模型，而是统一 schema。

如果 schema 不统一，后面一定会出现：

- 字段覆盖混乱
- 来源不清
- benchmark 不可复现
- UI 展示困难
- 训练样本对不上线上行为

### 10.1 Market Snapshot

这是在线链路的核心输入对象。

推荐结构：

```json
{
  "symbol": "AAPL",
  "timeframe": "1h",
  "price": 150.12,
  "direction": "buy",
  "confidence": 72,
  "probability": 0.64,
  "reasons": [],
  "analysis": {
    "setup_quality": 68,
    "volume_confirmed": true,
    "trend_confirmed": true,
    "reversal_confirmed": false,
    "strategy_rankings": [],
    "market_regime": "trend",
    "market_regime_detail": "trend_up"
  }
}
```

### 10.2 Expert Signals

推荐新增：

```json
{
  "analysis": {
    "expert_signals": {
      "kronos": {},
      "fingpt": {},
      "tradingagents": {}
    }
  }
}
```

### 10.3 兼容旧字段

为了不一次性打断旧逻辑，保留：

```json
{
  "analysis": {
    "model_forecast": {}
  }
}
```

但规则是：

- `model_forecast` 只是兼容视图
- 真正的数据源写在 `analysis.expert_signals.*`

### 10.4 Publish Decision

最终发布层输出建议统一成：

```json
{
  "decision": "publish",
  "success_prob": 0.71,
  "expected_return": 0.024,
  "confidence_band": "high",
  "suppressed_reasons": [],
  "selected_strategy": "trend_continuation",
  "model_votes": {
    "rules": "buy",
    "kronos": "buy",
    "fingpt": "neutral",
    "tradingagents": "buy"
  }
}
```

### 10.5 Execution Intent

传给 `vnpy bridge` 的不是推荐文案，而是执行意图：

```json
{
  "intent_id": "exec_001",
  "symbol": "AAPL",
  "side": "buy",
  "intent_type": "open",
  "priority": "high",
  "position_sizing": {
    "target_weight": 0.03,
    "max_notional": 30000
  },
  "entry_plan": {
    "style": "staged",
    "entry_price": 150.1,
    "max_slippage_bps": 15
  },
  "risk_plan": {
    "stop_loss": 145.8,
    "take_profit_1": 153.6,
    "take_profit_2": 156.2
  }
}
```

---

## 11. 核心决策引擎：Meta Gate

真正决定胜率上限的，不是单个模型，而是 Meta Gate。

### 11.1 Meta Gate 目标

Meta Gate 负责统一回答：

- 这个信号要不要发
- 这个信号值不值得执行
- 这个信号应该发成 `publish/watch/suppress` 哪一种

### 11.2 输入特征

Meta Gate 推荐吃这些输入：

- 当前规则信号分
- ranking score
- regime
- degradation penalty
- setup quality
- `Kronos` direction / return / volatility / path dispersion
- `FinGPT` event direction / sentiment / catalyst strength / document risk
- `TradingAgents` action / confidence / disagreement score
- 该 symbol 最近历史命中率
- 该策略在当前 regime 的历史命中率
- 当前市场波动状态
- 当前 liquidity / slippage 风险

### 11.3 输出

推荐输出：

- `success_prob`
- `expected_return`
- `expected_drawdown`
- `publish_decision`
- `escalation_required`

### 11.4 第一阶段不一定要复杂建模

第一阶段可以先用：

- 规则+加权打分
- 再逐步升级到 Logistic / GBDT / LightGBM

不要一开始就做过度复杂的 stacking。

---

## 12. 在线触发与复核策略

### 12.1 默认流

- 绝大多数票只走 `stock-py + Kronos + FinGPT + Meta Gate`
- 只有少数票进入 `TradingAgents`

### 12.2 复核触发条件

建议如下：

1. `Kronos` 和规则方向冲突，且二者都强
2. `FinGPT` 给出强事件风险或强催化
3. `success_prob` 落在中间模糊区间
4. 大仓位机会
5. 财报/业绩会/宏观事件窗口

### 12.3 触发后目标

触发 `TradingAgents` 不是为了让它重新决定一切，而是为了：

- 给出冲突解释
- 给出额外风险旗标
- 帮助将 `watch` 提升到 `publish`
- 或者把原本的 `publish` 打回 `watch/suppress`

---

## 13. 执行架构

### 13.1 执行总图

```mermaid
flowchart LR
    A["stock-py publish decision"] --> B["Execution Intent Queue"]
    B --> C["vnpy Bridge Service"]
    C --> D["vnpy MainEngine"]
    D --> E["Gateway"]
    D --> F["Risk Manager"]
    D --> G["Paper Account / Live Account"]
    G --> H["Order / Trade / Position / PnL"]
    H --> I["Feedback Bus"]
    I --> J["stock-py analytics"]
    I --> K["Research datasets"]
```

### 13.2 桥接层职责

`vnpy bridge` 应该是一个非常薄的适配层：

- 读取 execution intent
- 翻译成 `vnpy` 的 `OrderRequest / CancelRequest / SubscribeRequest`
- 监听 `order/trade/position/account` 事件
- 回写到反馈总线

### 13.3 风控不要重复建设

发布闸门和下单风控是两个层次：

- `stock-py` 负责“这个机会值不值得做”
- `vnpy` 负责“这个账户允许怎么做”

不能混淆。

---

## 14. 评估体系

整个系统必须分三层评估：

### 14.1 信号层评估

- win rate
- precision@K
- recall on large moves
- Brier score
- calibration curve

### 14.2 交易层评估

- expectancy
- profit factor
- max drawdown
- Sharpe
- turnover
- slippage impact

### 14.3 执行层评估

- order fill ratio
- avg slippage bps
- cancel rate
- rejected order rate
- realized vs theoretical pnl gap

### 14.4 为什么要三层分开

因为否则你无法知道：

- 是 `Kronos` 方向错了
- 还是 `FinGPT` 事件理解错了
- 还是 `stock-py` gate 放错了
- 还是 `vnpy` 执行质量差了

---

## 15. 策略晋升制度

任何新想法进入主系统前，都要经过统一晋升流程。

### 15.1 候选来源

- `Vibe-Trading` 生成的策略原型
- `vnpy.alpha` 训练出的因子/模型
- 手工策略
- 从线上表现逆推的新特征

### 15.2 晋升门槛

建议至少包含：

- walk-forward consistency
- bootstrap Sharpe CI
- permutation / Monte Carlo significance
- regime robustness
- live shadow evaluation

### 15.3 晋升后落地形式

进入主系统的不是 notebook，而应该是：

- `stock-py` 中的 enricher
- `stock-py` 中的 calibrator
- `stock-py` 中的 ranking source
- `TradingAgents` 中的 prompt / tool / schema 更新

---

## 16. 当前代码基础上最合理的改造顺序

### 阶段 1：先让在线链路变强

目标：

- 不大改架构
- 先拿到胜率和条件收益率的提升

动作：

1. 用 `Kronos` 替换 `SequenceProjectionSnapshotEnricher`
2. 给 `stock-py` 增加 `analysis.expert_signals.kronos`
3. 保留旧 `model_forecast` 兼容输出
4. 用现有 benchmark 跑 `ranking_only` vs `forecast_enriched`

### 阶段 2：接入文本专家头

动作：

1. 增加 `FinGPTSignalEnricher`
2. 输出结构化文本事件信号
3. 引入 `analysis.expert_signals.fingpt`
4. 在 `Meta Gate` 中加入文本风险和催化特征

### 阶段 3：重构 `TradingAgents`

动作：

1. 不再做全量在线主判决
2. 改成 escalation-only
3. 输出 structured review object
4. 增加 `confidence / disagreement_score / evidence_quality`

### 阶段 4：建立执行闭环

动作：

1. 新建 `vnpy bridge`
2. 定义 `execution_intent`
3. 先接 paper account
4. 再接真实 gateway

### 阶段 5：建立研究工厂

动作：

1. 用 `Vibe-Trading` 做 candidate strategy generation
2. 用 `vnpy.alpha` 做规范量化研究
3. 建 Promotion Gate
4. 建 champion/challenger 机制

---

## 17. 与现有代码目录的直接映射

这一节是为了后面真正拆任务时，能直接定位文件。

### `stock-py`

重点文件：

- `apps/workers/scanner/worker.py`
- `domains/signals/sequence_projection_snapshot_enricher.py`
- `domains/signals/live_strategy_engine.py`
- `domains/signals/strategy_selector.py`
- `domains/signals/calibration_service.py`
- `apps/public_api/routers/strategy_breakdown.py`
- `run_live_strategy_goal_benchmark.py`

建议新增：

- `domains/signals/kronos_snapshot_enricher.py`
- `domains/signals/fingpt_signal_enricher.py`
- `domains/signals/meta_gate.py`
- `domains/signals/expert_signal_schemas.py`
- `apps/workers/execution_intents/worker.py`

### `TradingAgents`

重点文件：

- `tradingagents/graph/signal_processing.py`
- `tradingagents/report_service/schemas.py`

建议新增/调整：

- `tradingagents/report_service/schemas.py` 扩展结构化字段
- 新建 `tradingagents/service/review_adapter.py`
- 新建 `tradingagents/graph/review_triggers.py`

### `FinGPT`

建议以 adapter 方式接入，不建议大改原仓。

### `Kronos`

建议接入点：

- 构建单独的 sidecar service
- 从 `predict()` / `predict_batch()` 暴露统一 API

### `Vibe-Trading`

建议只消费其研究与验证能力，不要和主系统强耦合部署。

### `vnpy`

建议新增：

- `vnpy bridge` 独立服务
- execution event -> feedback bus 适配层

---

## 18. 部署拓扑建议

```mermaid
flowchart TD
    A["Postgres / Timeseries DB"] --> B["stock-py API"]
    A --> C["stock-py workers"]

    C --> D["Kronos sidecar"]
    C --> E["FinGPT sidecar"]
    C --> F["TradingAgents service"]

    B --> G["UI / Admin / Alert Consumers"]

    C --> H["Execution Intent Queue"]
    H --> I["vnpy bridge"]
    I --> J["vnpy runtime"]
    J --> K["Paper gateway / Live gateway"]

    A --> L["Research warehouse"]
    L --> M["Vibe-Trading workspace"]
    L --> N["vnpy.alpha lab"]
```

### 部署原则

- `Kronos` 和 `FinGPT` 尽量 sidecar 化
- `TradingAgents` 独立服务化
- `vnpy` 与推荐系统进程隔离
- 研究系统与生产系统隔离

---

## 19. 最需要避免的错误

### 错误 1：让 `TradingAgents` 继续做所有票的最终判决

后果：

- 慢
- 贵
- 不稳定
- 不可控

### 错误 2：把 `FinGPT` 或 `Kronos` 当成整体系统外壳

后果：

- 专家头和控制层耦合
- 很快失去演进空间

### 错误 3：没有统一 schema 就开始接模型

后果：

- 字段污染
- benchmark 不一致
- UI 无法解释

### 错误 4：研究层直接写进生产执行层

后果：

- notebook drift
- 回测漂亮、线上崩

### 错误 5：没有执行反馈闭环

后果：

- 永远分不清模型错误还是执行错误

---

## 20. 最终推荐路线

如果只给一条路线，我建议如下：

1. 坚定把 `stock-py` 定为在线控制平面
2. 第一优先接入 `Kronos`
3. 第二优先接入 `FinGPT`
4. 第三优先把 `TradingAgents` 改成 escalation-only
5. 第四优先接入 `vnpy` 作为执行平面
6. 第五优先用 `Vibe-Trading + vnpy.alpha` 建策略研究工厂

这是最符合你当前代码现状、也最有机会在胜率和真实收益率上同时突破的一条路。

---

## 21. 最终一句话架构定义

这六个项目不应该被拼成一个“超级 AI 项目”，而应该被组织成一条有明确层次的金融操作系统：

- `stock-py` 是控制中枢
- `TradingAgents` 是复核大脑
- `FinGPT` 是文本金融专家
- `Kronos` 是价格路径专家
- `Vibe-Trading` 是策略研究工厂
- `vnpy` 是执行引擎

只有这样，系统才既能继续长脑子，又不会失去工程可控性。

---

## 附录 A：`stock` 项目的位置

如果未来仍需要兼容 `stock`：

- 建议把它保留为前端展示层、旧 API 消费方或兼容壳
- 不建议再把它作为核心研究或决策引擎

最合理的关系是：

- `stock-py` 提供统一 API
- `stock` 消费 `stock-py` 暴露的 signal / breakdown / recommendation 数据

这样不会破坏当前前端资产，又不会把主脑放在旧架构里。

---

## 附录 B：建议后续产物

基于本文，下一步最值得直接产出的设计文档有三份：

1. `stock-py` 专家信号统一 schema 文档
2. `Kronos + FinGPT` sidecar API 契约文档
3. `stock-py -> vnpy` execution intent 契约文档

这三份文档一旦落地，六项目融合就会从“战略讨论”进入“可以排期开发”的状态。
