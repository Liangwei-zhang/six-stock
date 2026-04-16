现在我需要深入研究每个项目的源码结构，以便给出基于真实代码的改良版设计。让我逐个检查这些项目。现在我已经完整阅读了 `stock-py` 的所有核心源码。以下是基于源码实际结构和您六点发现的 **v2.1 修订版详细设计文档**。

---

# 七项目融合系统 v2.1 修订版详细设计文档

**文档版本：** `v2.1`  
**日期：** `2026-04-14`  
**基线文档：** v1 架构文档 + v2 初版 + 审阅反馈六条  
**变更性质：** 针对 v2 六项高风险/中风险发现的全面修正，并基于 `stock-py` 源码实际结构重新锚定所有改造点

---

## 0. v2 → v2.1 变更摘要

| # | v2 问题 | 风险 | v2.1 修正 |
|:---:|---|:---:|---|
| 1 | 胜率数学按独立事件推到 95.76% | 高 | 删除独立假设推导，改为「理论上界示意」，真正阈值只来自 shadow run |
| 2 | `vnpy.alpha` 放进在线热路径 sidecar | 高 | `vnpy.alpha` 严格定义为离线因子工厂，在线只读预计算快照 |
| 3 | Phase 1 就上 ClickHouse | 中 | 延后到 Phase 3+，Phase 1 直接复用现有 PostgreSQL + `OhlcvModel` |
| 4 | Half-Kelly 仓位建议写得太早 | 中 | Phase 1-2 用固定分层仓位，Kelly 延后到校准稳定期 |
| 5 | 16 周路线图偏乐观 | 中 | 改为 MVP 8 周 + 扩展 10-14 周 |
| 6 | 文档残留乱码和英文引导语 | 低 | 本文档从零书写，无残留 |

---

## 1. 源码分析：stock-py 的真实骨架

以下所有改造点均锚定到已读源码的实际类和方法，不做臆测。

### 1.1 当前在线链路的真实调用链

```
ScannerWorker.run_once()
  └─ process_symbol(symbol)
       ├─ load_market_snapshot(symbol)
       │    ├─ OhlcvRepository.get_recent_bars(symbol, "1d", 60)
       │    ├─ ScannerSnapshotService.build_snapshot(symbol, bars, "1d")
       │    └─ load_strategy_rankings(session, timeframe)        ← 从 StrategyRankingModel 加载
       │
       ├─ load_active_calibration_snapshot(session)               ← 从 calibration_repository 加载
       │
       └─ LiveStrategyEngine.build_signal_candidate(symbol, snapshot, context)
            ├─ StrategySelector.select(symbol, snapshot, context)
            │    ├─ MarketRegimeDetector.detect(snapshot)          ← 确定 regime
            │    ├─ CalibrationService.current_snapshot()          ← 加载校准快照
            │    ├─ _build_ranking_candidates()                    ← ranking + signal_fit + regime_bias + degradation
            │    └─ _build_alert_decision()                       ← publish_allowed / suppressed_reasons
            │
            ├─ score_candidate_breakdown()                        ← 打分：base + confidence + probability + volume + trend...
            ├─ ExitLevelCalculator.calculate()                    ← stop_loss / take_profit (ATR-based)
            └─ 输出 SignalCandidate
```

**关键发现**：

1. **`_build_alert_decision()` 就是当前的 publish gate**。它基于 `combined_score < 18`、`degradation >= 12`、`signal_fit < 6`、`signal_confidence < 48` 等硬编码阈值做 suppress 判断。这就是 Meta Gate 的 v0 雏形。

2. **`analysis.expert_signals` 字段目前不存在**。snapshot 的 `analysis` dict 里只有 `setup_quality`、`volume_confirmed`、`trend_confirmed`、`reversal_confirmed`、`strategy_selection`、`score_breakdown`、`exit_levels` 等字段。Kronos/FinGPT 的信号要新增到这里。

3. **`CalibrationFeedbackLoopService` 已经存在且可用**。它从 `AnalyticsRepository.query_strategy_health()` 和 `query_signal_results()` 拉数据，通过 `CalibrationProposalService` 生成校准提案，自动更新 `strategy_weights`、`score_multipliers`、`atr_multipliers`。这是学习闭环的基础。

4. **`tradingagents_webhook.py` 已经存在**。`/v1/internal/tradingagents/job-terminal` 和 `/job-status` 端点已经能接收 TradingAgents 的回调。重构方向是让它输出结构化 review object 而非自由文本。

5. **`signal_ingest.py` 已有内部信号注入接口**。`/internal/signals/desktop` 端点可以从外部推入信号。Kronos/FinGPT sidecar 可以复用这个模式。

### 1.2 现有数据模型的实际字段

从 `persist_signal()` 中提取出当前 Signal 表的完整字段：

```python
# 当前 Signal 模型实际包含的字段（从 worker.py L496-L523）
{
    "symbol", "signal_type", "status", "entry_price",
    "stop_loss", "take_profit_1", "take_profit_2", "take_profit_3",
    "probability", "confidence", "risk_reward_ratio",
    "sfp_validated", "chooch_validated", "fvg_validated", "validation_status",
    "atr_value", "atr_multiplier",
    "reasoning", "analysis",    # analysis 是 JSON blob
    "source", "strategy_window", "market_regime",
    "dedupe_key", "generated_at",
}
```

**结论**：`analysis` JSON 是扩展点。所有新信号都应写入 `analysis.expert_signals.*`，不需要改 DB schema。

---

## 2. 修正后的七项目角色定位

| 项目 | 角色 | 在线/离线 | v2.1 变更 |
|---|---|---|---|
| **stock-py** | 控制平面主脑 | 在线 | 不变 |
| **stock (JS)** | 预警推送前端 + 用户反馈 | 在线 | 不变 |
| **Kronos** | 价格路径专家 sidecar | 在线 | 不变 |
| **FinGPT** | 文本金融专家 sidecar | 在线 | 不变 |
| **TradingAgents** | Escalation-only 复核与研报 | 按需 | 不变 |
| **vnpy.alpha** | **离线因子工厂**（不在热路径） | **离线** | ⚠️ v2→v2.1 关键修正 |
| **vnpy (执行)** | 执行平面 OMS/风控/仿真 | 在线 | 不变 |
| **Vibe-Trading** | 策略孵化工厂 | 离线 | 不变 |

### 2.1 vnpy.alpha 的正确定位（修正 v2 问题 #2）

**v2 的错误**：把 `vnpy.alpha` 作为在线 sidecar，和 Kronos/FinGPT 并列在实时信号层。

**v2.1 的修正**：

```
vnpy.alpha 的职责链：
  离线：
    1. 每日/每周批量计算 Alpha158 因子
    2. 训练 ML 模型（LightGBM/XGBoost）
    3. 产出 factor_snapshot JSON（per symbol）
    4. 写入共享存储（PostgreSQL 或文件）

  在线：
    stock-py Scanner 启动时读取最新的 factor_snapshot
    → 作为 analysis.factor_snapshot.{symbol} 注入
    → 参与 StrategySelector 的打分
    → 不做实时推理，只做 lookup
```

**理由**：
- `vnpy.alpha` 的因子计算需要完整的历史窗口（Alpha158 用 60+ 天的数据），不适合逐 tick 实时计算
- 因子快照的更新频率是日级/周级，不需要在每次 Scanner 扫描时重新计算
- 把它从热路径摘出来，避免 GPU/大量计算拖慢在线延迟

---

## 3. 修正后的架构图

```mermaid
flowchart TD
    subgraph DATA["数据层"]
        M1["vnpy 行情网关<br/>CTP/IB/Binance"]
        M2["News/Filings/Social"]
    end

    subgraph ONLINE["在线热路径 (stock-py)"]
        S0["Scanner Worker"]
        S1["OhlcvRepository<br/>PostgreSQL"]
        S2["ScannerSnapshotService"]
        S3["Kronos Sidecar<br/>(GPU, ≤2s)"]
        S4["FinGPT Sidecar<br/>(LLM, ≤3s)"]
        S5["Rules + Ranking<br/>(StrategySelector)"]
        S6["Factor Snapshot<br/>(vnpy.alpha 预计算, lookup)"]
        S7["Expert Signals Store<br/>(analysis.expert_signals)"]
        S8["Meta Gate v1<br/>(加权打分, _build_alert_decision 升级)"]
        S9["Alert Engine<br/>(5 级预警)"]
    end

    subgraph REVIEW["复核层 (按需)"]
        R1["TradingAgents<br/>escalation-only"]
        R2["结构化研报输出"]
    end

    subgraph DISPLAY["展示层 (stock JS)"]
        F1["WebSocket 预警推送"]
        F2["研报查看器"]
        F3["用户反馈"]
    end

    subgraph OFFLINE["离线研究层"]
        O1["vnpy.alpha Lab<br/>因子检验 + ML 训练"]
        O2["Vibe-Trading<br/>策略孵化"]
        O3["Promotion Gate"]
    end

    subgraph EXEC["执行层 (vnpy, Phase 3)"]
        E1["vnpy Bridge"]
        E2["vnpy OMS/Risk/Gateway"]
    end

    subgraph LEARN["学习层"]
        L1["CalibrationFeedbackLoopService<br/>(已存在)"]
        L2["CalibrationProposalService<br/>(已存在)"]
        L3["Trade Outcome Tracker"]
    end

    M1 --> S1
    M2 --> S4
    S0 --> S1
    S1 --> S2
    S2 --> S3
    S2 --> S4
    S2 --> S5
    S6 --> S7
    S3 --> S7
    S4 --> S7
    S5 --> S7
    S7 --> S8
    S8 --> S9
    S8 -->|"冲突/高价值"| R1
    R1 --> R2
    R2 --> S8
    S9 --> F1
    R2 --> F2
    F3 --> L1

    S8 -->|"Phase 3: execution_intent"| E1
    E1 --> E2

    E2 --> L3
    L3 --> L1
    L1 --> L2
    L2 --> S5

    L3 --> O1
    L3 --> O2
    O1 --> O3
    O2 --> O3
    O3 --> S5
```

---

## 4. Meta Gate v1：基于源码的精确改造方案

### 4.1 改造目标

将 `StrategySelector._build_alert_decision()` 从硬编码阈值规则升级为**加权打分 + 分级输出**，同时保持向后��容。

### 4.2 当前代码分析

```python name=domains/signals/strategy_selector.py url=https://github.com/Liangwei-zhang/stock-py/blob/bebe6e9db489c918f437d2ab5163a2caf22e473d/domains/signals/strategy_selector.py#L257-L312
def _build_alert_decision(self, market_snapshot, *, strategy, source_strategy,
                          ranking_score, combined_score, signal_fit_score,
                          regime_bias, degradation_penalty):
    suppressed_reasons = []
    # 硬编码阈值：
    if combined_score < 18.0:
        suppressed_reasons.append("combined-score-below-threshold")
    if degradation_penalty >= 12.0:
        suppressed_reasons.append("strategy-degradation-detected")
    if signal_fit_score < 6.0:
        suppressed_reasons.append("signal-fit-weak")
    if current_signal_score < 48.0:
        suppressed_reasons.append("signal-confidence-weak")
    # ...更多规则...
    return {
        "publish_allowed": not suppressed_reasons,
        "suppressed_reasons": suppressed_reasons,
        # ...各种分数...
    }
```

### 4.3 v2.1 改造：Meta Gate v1

**注意**：第一阶段的输出**不叫 `success_prob`**（修正 v2 问题），叫 `composite_score`。只有在积累足够样本做了 Isotonic 校准之后，才升级为概率输出。

```python
# domains/signals/meta_gate.py （新文件）

from __future__ import annotations
from typing import Any


class MetaGate:
    """
    Meta Gate v1: 加权打分 + 分级输出
    
    关键设计原则（来自 v2.1 修正）：
    1. 输出的是 composite_score（加权分数），不是 probability
    2. 只有经过 Isotonic 校准之后才能叫概率
    3. 当某个信号源不可用时，自动降级
    """

    # 基础权重——只在所有信号源都可用时生效
    BASE_WEIGHTS = {
        "rules":  0.40,   # 规则引擎：stock-py 长期打磨，稳定性最高
        "kronos": 0.35,   # 价格路径：最直接的方向证据
        "fingpt": 0.25,   # 文本事件：独特的非价格信息
    }
    # 注意：vnpy.alpha 不在这里，它的因子通过 factor_snapshot 间接影响 rules 的打分

    # 分级阈值
    LEVEL_THRESHOLDS = {
        "L1": 78.0,   # 强信号
        "L2": 65.0,   # 中强信号
        "L3": 50.0,   # 观察
        "L5": 0.0,    # 抑制（L4 是冲突待核，由 disagreement 触发）
    }
    ESCALATION_DISAGREEMENT_THRESHOLD = 30.0  # 分歧阈值

    def evaluate(
        self,
        *,
        rules_score: float,          # 来自 _current_signal_score()
        combined_score: float,       # 来自 StrategySelector
        degradation_penalty: float,
        kronos_signal: dict[str, Any] | None = None,
        fingpt_signal: dict[str, Any] | None = None,
        regime: str = "range",
        symbol_history: dict[str, Any] | None = None,
    ) -> dict[str, Any]:

        # 步骤 1：收集可用信号源和它们的方向分
        available_sources: dict[str, float] = {}
        direction_votes: dict[str, str] = {}

        # Rules 始终可用
        available_sources["rules"] = rules_score
        direction_votes["rules"] = "buy" if rules_score >= 55 else "sell" if rules_score <= 35 else "neutral"

        # Kronos 可能不可用
        if kronos_signal is not None:
            kronos_score = self._kronos_to_score(kronos_signal)
            available_sources["kronos"] = kronos_score
            direction_votes["kronos"] = kronos_signal.get("direction", "neutral")

        # FinGPT 可能不可用
        if fingpt_signal is not None:
            fingpt_score = self._fingpt_to_score(fingpt_signal)
            available_sources["fingpt"] = fingpt_score
            direction_votes["fingpt"] = fingpt_signal.get("event_direction", "neutral")

        # 步骤 2：重新分配权重（降级策略）
        weights = self._redistribute_weights(set(available_sources.keys()))

        # 步骤 3：加权打分
        composite_score = sum(
            available_sources[source] * weights[source]
            for source in available_sources
        )
        # 加入策略选择器的信息
        selection_bonus = max(-8.0, min(8.0, (combined_score - 20.0) * 0.3))
        degradation_drag = min(10.0, degradation_penalty * 0.6)
        composite_score = max(0.0, min(100.0, composite_score + selection_bonus - degradation_drag))

        # 步骤 4：计算分歧度
        scores = list(available_sources.values())
        disagreement = max(scores) - min(scores) if len(scores) >= 2 else 0.0

        # 步骤 5：分级
        needs_escalation = (
            disagreement >= self.ESCALATION_DISAGREEMENT_THRESHOLD
            and composite_score >= self.LEVEL_THRESHOLDS["L3"]
        )

        if needs_escalation:
            alert_level = "L4"
        elif composite_score >= self.LEVEL_THRESHOLDS["L1"]:
            alert_level = "L1"
        elif composite_score >= self.LEVEL_THRESHOLDS["L2"]:
            alert_level = "L2"
        elif composite_score >= self.LEVEL_THRESHOLDS["L3"]:
            alert_level = "L3"
        else:
            alert_level = "L5"

        # 步骤 6：向后兼容旧 alert_decision
        suppressed_reasons = self._collect_suppressed_reasons(
            composite_score=composite_score,
            degradation_penalty=degradation_penalty,
            rules_score=rules_score,
            alert_level=alert_level,
        )

        return {
            # 新字段
            "alert_level": alert_level,
            "composite_score": round(composite_score, 2),
            "disagreement": round(disagreement, 2),
            "needs_escalation": needs_escalation,
            "available_sources": list(available_sources.keys()),
            "degraded": len(available_sources) < len(self.BASE_WEIGHTS),
            "direction_votes": direction_votes,
            "weights_used": {k: round(v, 4) for k, v in weights.items()},
            # 向后兼容字段
            "publish_allowed": alert_level in ("L1", "L2"),
            "suppressed_reasons": suppressed_reasons,
            "current_signal_score": round(rules_score, 4),
            "combined_score": round(combined_score, 4),
        }

    def _redistribute_weights(self, available: set[str]) -> dict[str, float]:
        """当某个信号源不可用时，按比例重分配权重"""
        if available == set(self.BASE_WEIGHTS.keys()):
            return dict(self.BASE_WEIGHTS)

        total = sum(self.BASE_WEIGHTS[s] for s in available)
        if total <= 0:
            return {s: 1.0 / len(available) for s in available}
        return {s: self.BASE_WEIGHTS[s] / total for s in available}

    @staticmethod
    def _kronos_to_score(signal: dict[str, Any]) -> float:
        """将 Kronos 输出转换为 0-100 分"""
        confidence = float(signal.get("confidence", 0.5))
        direction = signal.get("direction", "neutral")
        dispersion = float(signal.get("path_dispersion", 0.5))

        base = confidence * 100.0
        # 高分歧 = 不确定性大 = 降分
        dispersion_penalty = max(0, (dispersion - 0.3)) * 30.0
        # 方向不明确 = 降分
        if direction == "neutral":
            base *= 0.6

        return max(0.0, min(100.0, base - dispersion_penalty))

    @staticmethod
    def _fingpt_to_score(signal: dict[str, Any]) -> float:
        """将 FinGPT 输出转换为 0-100 分"""
        sentiment = float(signal.get("sentiment_score", 0.0))  # -1 to +1
        catalyst = float(signal.get("catalyst_strength", 0.0))  # 0 to 1
        risk_flags = signal.get("document_risk_flags", [])
        alignment = float(signal.get("source_alignment", 0.5))  # 0 to 1

        # 将 -1~+1 的 sentiment 映射到 0~100
        sentiment_score = (sentiment + 1.0) * 50.0
        # 催化剂强度加分
        catalyst_bonus = catalyst * 20.0
        # 风险旗标扣���
        risk_penalty = min(20.0, len(risk_flags) * 5.0)
        # 来源一致性修正
        alignment_factor = 0.7 + (alignment * 0.3)

        return max(0.0, min(100.0,
            (sentiment_score + catalyst_bonus - risk_penalty) * alignment_factor
        ))

    @staticmethod
    def _collect_suppressed_reasons(
        *,
        composite_score: float,
        degradation_penalty: float,
        rules_score: float,
        alert_level: str,
    ) -> list[str]:
        """向后兼容旧的 suppressed_reasons 格式"""
        reasons = []
        if composite_score < 50.0:
            reasons.append("composite-score-below-threshold")
        if degradation_penalty >= 12.0:
            reasons.append("strategy-degradation-detected")
        if rules_score < 48.0:
            reasons.append("signal-confidence-weak")
        if alert_level == "L5":
            reasons.append("alert-level-suppressed")
        return reasons
```

### 4.4 接入点：修改 `LiveStrategyEngine.build_signal_candidate()`

```python
# 在 LiveStrategyEngine.build_signal_candidate() 中，替换现有的 alert_decision 生成逻辑

# 现有代码（保留）：
selection = self.select_strategy(symbol, market_snapshot, context)
# ...existing enrichment...

# 新增代码（在 exit_levels 计算之后）：
from domains.signals.meta_gate import MetaGate

meta_gate = MetaGate()
meta_result = meta_gate.evaluate(
    rules_score=score_breakdown["clamped_total"],
    combined_score=float(selection.get("combined_score", 0)),
    degradation_penalty=float(selection.get("degradation_penalty", 0)),
    kronos_signal=analysis.get("expert_signals", {}).get("kronos"),
    fingpt_signal=analysis.get("expert_signals", {}).get("fingpt"),
    regime=str(selection.get("market_regime", "range")),
)

# 向后兼容：覆盖原有的 alert_decision
analysis["alert_decision"] = meta_result
analysis["meta_gate_version"] = "v1"
```

---

## 5. Kronos 接入的精确改造方案

### 5.1 新增 `KronosSignalEnricher`

```python
# domains/signals/kronos_signal_enricher.py （新文件）

from __future__ import annotations
import logging
import httpx
from typing import Any

logger = logging.getLogger(__name__)


class KronosSignalEnricher:
    """
    Kronos 价格路径专家头
    
    职责：
    1. 接收 market snapshot 中的最近 K 线数据
    2. 调用 Kronos 推理服务
    3. 返回结构化信号写入 analysis.expert_signals.kronos
    
    关键设计点（来自 v1 文档 §9.4）：
    - 保留 path_dispersion，不只取均值
    - 超时自动降级，不阻塞主流
    """

    DEFAULT_TIMEOUT_SECONDS = 2.0
    CONTEXT_BARS = 120
    HORIZON_BARS = 5
    NUM_SAMPLES = 20

    def __init__(
        self,
        *,
        endpoint: str = "http://localhost:8100/predict",
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ):
        self.endpoint = endpoint
        self.timeout = timeout

    async def enrich(
        self,
        symbol: str,
        bars: list[dict[str, Any]],
    ) -> dict[str, Any] | None:
        """
        返回 Kronos 信号，失败时返回 None（降级）
        """
        if len(bars) < self.CONTEXT_BARS:
            logger.debug("Kronos: insufficient bars for %s (%d < %d)", 
                        symbol, len(bars), self.CONTEXT_BARS)
            return None

        context_bars = bars[-self.CONTEXT_BARS:]
        ohlcv = [
            [b["open"], b["high"], b["low"], b["close"], b.get("volume", 0)]
            for b in context_bars
        ]

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.post(
                    self.endpoint,
                    json={
                        "symbol": symbol,
                        "ohlcv": ohlcv,
                        "horizon": self.HORIZON_BARS,
                        "num_samples": self.NUM_SAMPLES,
                    },
                )
                response.raise_for_status()
                raw = response.json()
        except Exception:
            logger.warning("Kronos: request failed for %s, degrading", symbol, exc_info=True)
            return None

        return self._parse_response(raw, current_price=bars[-1]["close"])

    def _parse_response(self, raw: dict[str, Any], current_price: float) -> dict[str, Any]:
        """解析 Kronos 多样本推理结果，保留不确定性"""
        samples = raw.get("samples", [])
        if not samples:
            mean_return = float(raw.get("predicted_return_pct", 0))
            confidence = float(raw.get("confidence", 0.5))
            dispersion = 0.5  # 无样本时默认中等不确定性
        else:
            import statistics
            final_prices = [s[-1] if isinstance(s, list) else s for s in samples]
            returns = [(p - current_price) / current_price for p in final_prices]
            mean_return = statistics.mean(returns) * 100
            std_return = statistics.stdev(returns) * 100 if len(returns) > 1 else 0
            dispersion = std_return / max(abs(mean_return), 0.01) if mean_return != 0 else 1.0
            confidence = max(0.0, min(1.0, 1.0 - min(1.0, dispersion)))

        direction = "buy" if mean_return > 0.3 else "sell" if mean_return < -0.3 else "neutral"
        target_price = current_price * (1 + mean_return / 100)

        return {
            "source": "kronos",
            "direction": direction,
            "confidence": round(confidence, 4),
            "predicted_return_pct": round(mean_return, 4),
            "target_price": round(target_price, 4),
            "path_dispersion": round(min(1.0, max(0.0, dispersion)), 4),
            "context_bars": self.CONTEXT_BARS,
            "horizon_bars": self.HORIZON_BARS,
            "num_samples": self.NUM_SAMPLES,
        }
```

### 5.2 接入点：修改 `ScannerWorker.load_market_snapshot()`

```python
# 在 ScannerWorker.load_market_snapshot() 中，snapshot 构建完成后：

# 现有代码：
snapshot = ScannerSnapshotService().build_snapshot(symbol, bars, timeframe="1d")

# 新增 Kronos enrichment：
kronos_enricher = KronosSignalEnricher()
kronos_signal = await kronos_enricher.enrich(symbol, bars)

if snapshot is not None:
    analysis = snapshot.setdefault("analysis", {})
    expert_signals = analysis.setdefault("expert_signals", {})
    if kronos_signal is not None:
        expert_signals["kronos"] = kronos_signal
    # 兼容旧 model_forecast 字段
    if kronos_signal is not None:
        analysis["model_forecast"] = {
            "source": "kronos",
            "direction": kronos_signal["direction"],
            "confidence": kronos_signal["confidence"],
            "predicted_return_pct": kronos_signal["predicted_return_pct"],
        }
```

---

## 6. FinGPT 接入方案

### 6.1 新增 `FinGPTSignalEnricher`

```python
# domains/signals/fingpt_signal_enricher.py （新文件）

from __future__ import annotations
import logging
import httpx
from typing import Any

logger = logging.getLogger(__name__)


class FinGPTSignalEnricher:
    """
    FinGPT 文本金融专家头
    
    职责：对标的最新新闻/社交/财报做情绪和事件分析
    输出结构化信号写入 analysis.expert_signals.fingpt
    """

    DEFAULT_TIMEOUT_SECONDS = 3.0

    def __init__(
        self,
        *,
        endpoint: str = "http://localhost:8200/analyze",
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ):
        self.endpoint = endpoint
        self.timeout = timeout

    async def enrich(self, symbol: str) -> dict[str, Any] | None:
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.post(
                    self.endpoint,
                    json={"symbol": symbol, "lookback_hours": 24},
                )
                response.raise_for_status()
                raw = response.json()
        except Exception:
            logger.warning("FinGPT: request failed for %s, degrading", symbol, exc_info=True)
            return None

        return self._normalize(raw)

    @staticmethod
    def _normalize(raw: dict[str, Any]) -> dict[str, Any]:
        sentiment = float(raw.get("sentiment_score", 0.0))
        return {
            "source": "fingpt",
            "signal_type": "text_event",
            "event_direction": "buy" if sentiment > 0.2 else "sell" if sentiment < -0.2 else "neutral",
            "sentiment_score": round(sentiment, 4),
            "catalyst_strength": round(float(raw.get("catalyst_strength", 0.0)), 4),
            "document_risk_flags": list(raw.get("risk_flags", [])),
            "evidence_count": int(raw.get("evidence_count", 0)),
            "source_alignment": round(float(raw.get("source_alignment", 0.5)), 4),
        }
```

---

## 7. 预警分级体系

| 级别 | 名称 | composite_score | 条件 | 用户动作 |
|:---:|---|---|---|---|
| **L1** | 🔴 强信号 | ≥ 78 | ���源一致，低分歧 | 重点关注 |
| **L2** | 🟠 中强信号 | 65 ~ 78 | 多数一致 | 加入观察 |
| **L3** | 🟡 观察 | 50 ~ 65 | 部分触发 | 记录，不急动 |
| **L4** | 🔵 冲突待核 | 50+ 且高分歧 | 已 escalate | 等研报 |
| **L5** | ⚪ 抑制 | < 50 | 弱或混乱 | 不推送 |

**与 v2 的区别**：
- 阈值基于 `composite_score`（0-100 分），不是 `success_prob`（0-1 概率）
- 不在第一阶段声称输出的是"概率"

---

## 8. 仓位管理（修正 v2 问题 #4）

### 8.1 Phase 1-2：固定分层仓位

```python
# domains/signals/position_sizing.py

class FixedTierPositionSizer:
    """
    Phase 1-2 的仓位建议：简单分层，不依赖 Kelly
    
    设计原则：
    - 仓位大小只与预警级别挂钩
    - 有组合级硬上限
    - 不需要历史样本
    """

    TIER_SIZES = {
        "L1": 0.03,   # 单标的最大 3%
        "L2": 0.02,   # 单标的最大 2%
        "L3": 0.01,   # 单标的最大 1%（观察仓）
        "L4": 0.00,   # 等研报，不建仓
        "L5": 0.00,   # 抑制
    }

    # 组合级硬上限（优先于任何单标的计算）
    MAX_TOTAL_EXPOSURE = 0.30        # 总仓位不超过 30%
    MAX_SINGLE_SECTOR = 0.10         # 单行业不超过 10%
    MAX_CORRELATED_CLUSTER = 0.12    # 相关性集群不超过 12%

    def suggest(self, alert_level: str) -> float:
        return self.TIER_SIZES.get(alert_level, 0.0)
```

### 8.2 Phase 3+：条件 Kelly（积累足够样本后）

```python
class ConditionalKellySizer:
    """
    只在以下条件全部满足时才启用 Kelly：
    1. 该 alert_level 历史样本 ≥ 200
    2. 已完成 Isotonic 校准
    3. 按 regime 分桶后每桶样本 ≥ 50
    
    否则 fallback 到 FixedTierPositionSizer
    """

    MIN_TOTAL_SAMPLES = 200
    MIN_REGIME_SAMPLES = 50
    KELLY_FRACTION = 0.25  # Quarter-Kelly，比 Half-Kelly 更保守

    def suggest(
        self,
        alert_level: str,
        calibrated_score: float,
        regime: str,
        sample_stats: dict[str, Any],
    ) -> float:
        total_samples = sample_stats.get("total_samples", 0)
        regime_samples = sample_stats.get(f"regime_{regime}_samples", 0)

        if total_samples < self.MIN_TOTAL_SAMPLES or regime_samples < self.MIN_REGIME_SAMPLES:
            return FixedTierPositionSizer().suggest(alert_level)

        # 此时 calibrated_score 已经是真正的概率
        p = calibrated_score / 100.0
        avg_win = sample_stats.get("avg_win_ratio", 1.5)
        avg_loss = sample_stats.get("avg_loss_ratio", 1.0)

        b = avg_win / avg_loss if avg_loss > 0 else 1.0
        kelly = (b * p - (1 - p)) / b
        position = max(0.0, kelly * self.KELLY_FRACTION)

        # 组合级硬上限仍然优先
        return min(position, FixedTierPositionSizer.TIER_SIZES.get(alert_level, 0.03))
```

---

## 9. 胜率提升的诚实评估（修正 v2 问题 #1）

### 9.1 理论上界（仅作直觉示意）

> ⚠️ **以下计算假设信号完全独立，实际金融信号强相关。此数字仅用于说明"多信号叠加有理论收益"，不可作为架构决策依据。**

如果四个信号源独立且各自胜率 55%，全部一致时理论胜率上界 ~95%。但实际中 rules/Kronos 都吃价格序列，相关性可能高达 0.6-0.8，真实叠加效果会大幅打折。

### 9.2 务实预期

| 场景 | 预期胜率范围 | 依据 |
|---|---|---|
| 当前 stock-py 单独运行（rules only） | 50-57% | 现有 benchmark 数据 |
| 接入 Kronos 后 | 55-63% | Kronos 提供独立的时间序列模型视角 |
| 接入 Kronos + FinGPT 后 | 58-68% | FinGPT 提供正交的非价格信息 |
| 加上条件发布（Meta Gate suppress 低质量信号）后 | 63-73% | 胜率核心不是"更准"，是"学会不发" |
| 加上 TradingAgents escalation 后 | 65-75% | 减少重大误判 |

**这些数字必须通过以下方式验证**：
1. 现有 `run_live_strategy_goal_benchmark.py` 的 walk-forward 回测
2. 30 天 shadow run（信号产出但不执行，事后对比）
3. 逐步提高 publish 比例，观察真实胜率变化

### 9.3 回测验证方案

利用已有的 benchmark 基础设施：

```bash
# Phase 1 验证：rules + Kronos vs rules only
python run_live_strategy_goal_benchmark.py \
  --timeframe 1d \
  --baseline legacy_heuristic \
  --ranking-source train_window \
  --target-new-win-rate 60.0 \
  --target-absolute-uplift 5.0 \
  --target-relative-uplift 10.0

# Phase 2 验证：rules + Kronos + FinGPT vs Phase 1
# 新增 --enrichment-mode=kronos_fingpt 参数
```

---

## 10. TradingAgents 重构方案

### 10.1 当前状态

`tradingagents_webhook.py` 已经有 `/v1/internal/tradingagents/job-terminal` 和 `/job-status` 端点。`TradingAgentsWebhookService.handle_terminal_event()` 接收完成回调。

### 10.2 重构方向

1. **触发改为 escalation-only**：只有 Meta Gate 输出 `alert_level=L4` 时才触发
2. **输出改为结构化**：

```python
# TradingAgents 必须返回的结构化 review 对象：
{
    "review_id": "TA-20260414-AAPL-001",
    "symbol": "AAPL",
    "trigger": "kronos_fingpt_conflict",

    "final_action": "buy",         # buy/sell/hold
    "conviction": 0.71,            # 0-1 信念强度
    "disagreement_score": 0.34,    # 内部分析师间的分歧
    "evidence_quality": 0.78,      # 证据充分度

    "bull_points": [
        "技术面突破确认，成交量放大",
        "AI 需求驱动收入增长预期"
    ],
    "bear_points": [
        "估值处于历史高位",
        "中国市场风险"
    ],
    "risk_flags": ["valuation_stretched", "geopolitical"],

    # 对 Meta Gate 的修正建议
    "gate_adjustment": {
        "action": "upgrade_to_publish",  # upgrade_to_publish / downgrade_to_watch / maintain
        "score_delta": +8,               # 建议 composite_score 调整量
        "reasoning": "多角色分析一致看多，估值风险可控"
    }
}
```

3. **回写 Meta Gate**：TradingAgents 的 `gate_adjustment` 直接修正 composite_score，可能将 L4 升级为 L2 或降级为 L5

---

## 11. 修正后的实施路线图（修正 v2 问题 #5）

### Phase A：MVP（第 1-8 周）

> 目标：**让在线链路产出可验证的多信号预警**

| 周 | 工作 | 产出 | 验证 |
|---|---|---|---|
| 1-2 | Kronos 推理服务部署 + `KronosSignalEnricher` | Kronos sidecar 可调用 | 单元测试 + 手工调用验证 |
| 3-4 | `MetaGate` v1 + 修改 `LiveStrategyEngine` | 多信号融合 + 5 级预警输出 | 与现有 benchmark 对比 |
| 5 | `analysis.expert_signals.kronos` 字段上线 + 旧 `model_forecast` 兼容 | Scanner 产出带 Kronos 信号的预警 | shadow run 开始 |
| 6-7 | stock (JS) WebSocket 预警推送 + 预警面板 | 用户可以看到分级预警 | 端到端 smoke test |
| 8 | Shadow run 评估 + benchmark 回归 | 产出 MVP 胜率报告 | `run_live_strategy_goal_benchmark.py` |

### Phase B：信号扩展（第 9-14 周）

| 周 | 工作 | 产出 |
|---|---|---|
| 9-10 | FinGPT 推理服务部署 + `FinGPTSignalEnricher` | 文本信号可用 |
| 11 | Meta Gate 权重调整 + 降级策略验证 | 三信号融合上线 |
| 12-13 | TradingAgents escalation 重构 + 结构化输出 | L4 级别的冲突消解可用 |
| 14 | 研报查看器前端 + 用户反馈接口 | 闭环的 UI 层就绪 |

### Phase C：执行与演进（第 15-22 周）

| 周 | 工作 | 产出 |
|---|---|---|
| 15-16 | `vnpy.alpha` 离线因子工厂 + factor_snapshot 产出管道 | 因子信号通过 lookup 注入 |
| 17-18 | vnpy bridge + paper account 对接 | 纸面仿真闭环 |
| 19-20 | `CalibrationFeedbackLoopService` 升级 + Isotonic 校准引入 | composite_score → calibrated_prob |
| 21-22 | Vibe-Trading 策略孵化管道 + Promotion Gate | 离线研究工厂运转 |

### 关键里程碑

| 里程碑 | 时间 | 判定标准 |
|---|---|---|
| **M1: Kronos 信号可验证** | 第 5 周 | shadow run 产出对比数据 |
| **M2: MVP 预警可用** | 第 8 周 | 用户可在前端看到 L1-L5 预警 |
| **M3: 三信号融合上线** | 第 11 周 | benchmark 显示相对 baseline 胜率提升 |
| **M4: 执行闭环** | 第 18 周 | paper account 有真实成交记录 |
| **M5: 概率校准完成** | 第 20 周 | Isotonic 校准后输出值可信度验证通过 |

---

## 12. 关键设计决策与理由总结

| 决策 | 理由 |
|---|---|
| Meta Gate v1 输出 composite_score 而非 probability | 样本不足时声称"概率"是危险的。分数可以用于排序和分级，但不能用于 Kelly 公式。等 Isotonic 校准后再升级为概率。 |
| vnpy.alpha 离线产出 factor_snapshot 而非在线 sidecar | 因子计算需要大量历史数据和 CPU/GPU 时间，放在热路径会拖慢扫描频率。日级更新的因子通过 lookup 注入足够。 |
| Phase 1 不上 ClickHouse | PostgreSQL + `OhlcvModel` 现有基础能跑。ClickHouse 是"规模瓶颈"不是"胜率瓶颈"，推迟到数据量真正成为问题时。 |
| 固定分层仓位先于 Kelly | Kelly 需要准确的概率估计和充足样本。在校准完成前用 Kelly = 用不靠谱的概率做数学，结果比不用 Kelly 还差。 |
| Quarter-Kelly 而非 Half-Kelly | 金融序列分布漂移严重，即使校准后也有偏差。Quarter-Kelly 保留了大部分增长同时把最大回撤控制在更安全的范围。 |
| TradingAgents 的 gate_adjustment 有 score_delta 上限 | 防止 LLM 的非确定性输出对系统产生过大影响。建议调整量限制在 ±15 分以内。 |
| 现有 `CalibrationFeedbackLoopService` 直接复用 | 这个服务已经能从 backtest 结果自动调整 strategy_weights 和 score_multipliers，不需要重建。只需要扩展它支持新的专家信号权重。 |

---

## 13. 文件清单（需新增/修改的文件）

### 新增文件

| 文件 | 描述 |
|---|---|
| `domains/signals/meta_gate.py` | Meta Gate v1 融合引擎 |
| `domains/signals/kronos_signal_enricher.py` | Kronos sidecar 客户端 |
| `domains/signals/fingpt_signal_enricher.py` | FinGPT sidecar 客户端 |
| `domains/signals/position_sizing.py` | 仓位建议（分层 + 条件 Kelly） |
| `domains/signals/alert_engine.py` | 预警分级 + 推送逻辑 |
| `apps/public_api/routers/alerts.py` | 预警 REST API |
| `apps/public_api/ws/alert_stream.py` | WebSocket 预警推送 |

### 修改文件

| 文件 | 修改内容 |
|---|---|
| `apps/workers/scanner/worker.py` | `load_market_snapshot()` 中增加 Kronos/FinGPT enrichment |
| `domains/signals/live_strategy_engine.py` | `build_signal_candidate()` 中接入 MetaGate |
| `domains/signals/strategy_selector.py` | `_build_alert_decision()` 改为调用 MetaGate（保留向后兼容） |
| `domains/signals/calibration_proposal_service.py` | 扩展支持 expert_signal_weights |
| `apps/public_api/routers/tradingagents_webhook.py` | 解析结构化 review 对象，回写 MetaGate |

---

这份 v2.1 文档的核心改变是：**把所有"听起来对但暂时做不到"的设计（概率输出、Kelly仓位、在线vnpy.alpha、16周排期）推迟到条件成熟时，把所有"现在就能做且源码已有接入点"的改造（MetaGate接入 `_build_alert_decision`、Kronos enricher 接入 Scanner、CalibrationFeedbackLoop 复用）提到最高优先级。**



**发现**
1. `[P1]` `L3/L4` 现在仍然会落到“发布”链路。文档把 `publish_allowed` 设成只有 `L1/L2`，但 `suppressed_reasons` 只在 `L5` 或弱信号时填充；现有 scanner 实际只根据 `suppressed_reasons` 提前退出，不会因为 `publish_allowed=False` 停止持久化/推送。这和表 7 里 “L3 记录、不急动 / L4 等研报” 的语义不一致。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L370) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L433) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L683) [worker.py](/home/nico/.openclaw/workspace-main/stock-py/apps/workers/scanner/worker.py#L237) [live_strategy_engine.py](/home/nico/.openclaw/workspace-main/stock-py/domains/signals/live_strategy_engine.py#L279)

2. `[P1]` `MetaGate v1` 对价格类证据有重复计分风险。文档注释里 `rules_score` 说来自 `_current_signal_score()`，但接线时实际传的是 `score_breakdown["clamped_total"]`。而现有 `clamped_total` 已经会吃 `model_forecast` 的 `forecast_alignment_bonus`；如果 `model_forecast` 是 Kronos 回填，Kronos 会先在 `rules_score` 里算一次，再以 `kronos_signal` 算一次，`combined_score` 又额外带入一层价格相关项，导致权重解释失真。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L288) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L326) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L458) [live_strategy_engine.py](/home/nico/.openclaw/workspace-main/stock-py/domains/signals/live_strategy_engine.py#L98) [strategy_selector.py](/home/nico/.openclaw/workspace-main/stock-py/domains/signals/strategy_selector.py#L194)

3. `[P2]` `Kronos/FinGPT` 的接入点没有复用现有 enrichment 抽象。`stock-py` 已经有 `market_snapshot_enricher` 和 `_merge_snapshot_enrichment()`，默认 projection forecast 也是通过这套接口进来的；v2.1 直接在 `load_market_snapshot()` 里 new `KronosSignalEnricher()`，短期能跑，但后续 benchmark、配置、测试和多模型扩展会分叉。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L595) [worker.py](/home/nico/.openclaw/workspace-main/stock-py/apps/workers/scanner/worker.py#L666) [worker.py](/home/nico/.openclaw/workspace-main/stock-py/apps/workers/scanner/worker.py#L905)

4. `[P2]` `expert_signals` 还没有明确的 API 契约。文档希望 Phase A/B 有预警面板和后续解释层，但当前公开 breakdown 返回的只有 `alert_decision` 和 `model_forecast`；如果不补 response schema/序列化规则，前端、shadow run 报表和调试工具很快会各自读 `analysis` 原始块，后面会变得难校验。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L875) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L929) [strategy_breakdown.py](/home/nico/.openclaw/workspace-main/stock-py/apps/public_api/routers/strategy_breakdown.py#L34) [strategy_breakdown.py](/home/nico/.openclaw/workspace-main/stock-py/apps/public_api/routers/strategy_breakdown.py#L118)

5. `[P2]` `TradingAgents` 结构化 review 的改造面不止 router。现在 webhook router 只是把 payload 转给 service，真正做解析和映射的是 `TradingAgentsWebhookService`、`TradingAgentsProjectionMapper` 和 pydantic schema；文档文件清单只列 router，会低估实现工作量，也容易把任务拆错。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L945) [tradingagents_webhook.py](/home/nico/.openclaw/workspace-main/stock-py/apps/public_api/routers/tradingagents_webhook.py#L66) [webhook_service.py](/home/nico/.openclaw/workspace-main/stock-py/domains/tradingagents/webhook_service.py#L57) [projection_mapper.py](/home/nico/.openclaw/workspace-main/stock-py/domains/tradingagents/projection_mapper.py#L68) [schemas.py](/home/nico/.openclaw/workspace-main/stock-py/domains/tradingagents/schemas.py#L75)

**判断**
这版比 `v2` 明显成熟很多，方向是对的。把 `vnpy.alpha` 放回离线、把第一阶段输出降回 `composite_score`、推迟 `ClickHouse/Kelly`、把路线图收敛成 MVP 优先，这几处都让它从“想法对”变成了“有机会直接落地”。见 [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L18) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L31) [six-stock - v2.1.md](C:/Users/nico_/OneDrive/Desktop/six-stock%20-%20v2.1.md#L867)

如果按“设计方向”打分，我会给 `8.5/10`。如果按“照文档原样直接开工”打分，大概 `7/10`。上面这 5 处修正完，这份文档就可以作为真正的实施基线。

**建议**
我会先收敛三件事，再正式拆任务：
- 把 `L1-L5` 对应的 `persist / publish / escalate / suppress` 行为写成单一真源，不要再让 `publish_allowed` 和 `suppressed_reasons` 分裂。
- 让 `MetaGate` 只吃“未混入 forecast 的 rules score”，避免 Kronos/selector 重复计分。
- 把 `Kronos/FinGPT` 接入统一 enricher pipeline，同时补 `expert_signals` 的 API schema 和测试。

 优化成一版 `v2.2` 修订清单，在仔细研究每个项目源码，给出改良版设计开发详细文档