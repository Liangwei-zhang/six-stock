export interface StockData {
  symbol: string;
  name: string;
  price: number;
  close: number;
  change: number;
  changePercent: number;
  volume: number;
  open: number;
  high: number;
  low: number;
  timestamp: number;
}

export interface TechnicalIndicators {
  // ── 原有均线（保留兼容性）──
  ma5: number;
  ma10: number;
  ma20: number;
  ma60: number;

  // ── EMA 快慢线（替代 SMA 作为主要趋势工具）──
  ema9: number;
  ema21: number;

  // ── MACD (12/26/9) ──
  macdDif: number;
  macdDea: number;
  macdHistogram: number;

  // ── KDJ ──
  kdjK: number;
  kdjD: number;
  kdjJ: number;

  // ── RSI 多周期 ──
  rsi9: number;   // 短周期，捕捉日内转折
  rsi14: number;  // 标准周期，主要决策依据
  rsi6: number;   // 极短，用于超买超卖过滤
  rsi12: number;
  rsi24: number;

  // ── RSI 背离信号（先行指标）──
  rsiBullDiv: boolean;   // 底背离：价格新低但 RSI 未新低 → 看涨
  rsiBearDiv: boolean;   // 顶背离：价格新高但 RSI 未新高 → 看跌

  // ── 布林带 ──
  bollUp: number;
  bollMb: number;
  bollDn: number;
  bollWidth: number;       // (upper-lower)/middle，衡量波动率
  bollSqueezing: boolean;  // 带宽处于近期低点 → 即将爆发

  // ── 成交量分布 (Volume Profile) ──
  poc: number;           // Point of Control：近期成交量最集中的价格
  valueAreaHigh: number; // VAH：70% 成交量的上边界
  valueAreaLow: number;  // VAL：70% 成交量的下边界

  // ── ADX 趋势强度 ──
  adx: number;           // >25 强趋势，<20 弱趋势/盘整
  diPlus: number;
  diMinus: number;

  // ── 止盈止損核心字段（供 calcTPSL 專用）──
  atr14: number;         // 14 期威爾德 ATR：真實波動度，止損緩衝基準
  swingHigh: number;     // 最近一個確認波段頂（3 根高點）
  swingLow: number;      // 最近一個確認波段底（3 根低點）
  prevSwingHigh: number; // 前一個波段頂（斐波那契擴展起點）
  prevSwingLow: number;  // 前一個波段底（斐波那契擴展起點）

  // ── Smart Money Concepts（機構訂單流）──
  bullOBHigh: number;   // 看漲訂單塊頂邊（機構做多區上緣）
  bullOBLow: number;    // 看漲訂單塊底邊（多頭失效點：跌破即出場）
  bearOBHigh: number;   // 看跌訂單塊頂邊（空頭失效點：突破即出場）
  bearOBLow: number;    // 看跌訂單塊底邊（機構做空區下緣）
  liqHigh: number;      // 流動性聚集高點（等高線群，做多止盈磁鐵）
  liqLow: number;       // 流動性聚集低點（等低線群，做空止盈磁鐵）

  // ── V4：均值回歸 + 結構突破 + 缺口磁鐵 + 多重斐波那契共振 ──
  vwap20: number;        // 20 期 VWAP（典型價×成交量加權，機構短期錨點）
  bosSupport: number;    // BOS 支撐：被向上突破的波段頂 → 翻轉為支撐
  bosResistance: number; // BOS 阻力：被向下突破的波段底 → 翻轉為阻力
  fvgBullTop: number;    // 最近看漲 FVG 頂邊（下方支撐帶上緣，SL 保護）
  fvgBullBot: number;    // 最近看漲 FVG 底邊（下方支撐帶下緣，跌穿 = 失效）
  fvgBearTop: number;    // 最近看跌 FVG 頂邊（上方磁鐵帶頂，強勢 TP 延伸）
  fvgBearBot: number;    // 最近看跌 FVG 底邊（上方磁鐵帶底，保守 TP 入口）
  fibConvAbove: number;  // 多重波段斐波那契共振位（價格上方，≥2 條斐波聚合）
  fibConvBelow: number;  // 多重波段斐波那契共振位（價格下方，≥2 條斐波聚合）

  // ── V5：流動性掠奪 + 成交量背離 + 結構轉變（信號質量過濾層）──
  sfpBull: boolean;      // SFP 底部（假突破低點收回 = 多頭陷阱解除，做多質量↑↑）
  sfpBear: boolean;      // SFP 頂部（假突破高點收回 = 空頭陷阱解除，做空質量↑↑）
  cvdBullDiv: boolean;   // CVD 看漲背離（價格新低但成交量萎縮 / 巨量恐慌底）
  cvdBearDiv: boolean;   // CVD 看跌背離（價格新高但成交量萎縮 = 量價背離，頂部訊號）
  chochBull: boolean;    // CHoCH 多頭結構轉變（突破近期高點 / EMA 金叉 = 空轉多確認）
  chochBear: boolean;    // CHoCH 空頭結構轉變（跌破近期低點 / EMA 死叉 = 多轉空確認）
}

export interface SignalResult {
  signal: boolean;
  level: 'high' | 'medium' | 'low' | null;
  score: number;
  reasons: string[];
}

export type AlertDecisionLevel = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';
export type AlertLegacyLevel = 'high' | 'medium' | 'low';
export type AlertLevel = AlertDecisionLevel | AlertLegacyLevel;

export interface PredictionResult {
  type: 'top' | 'bottom' | 'neutral';
  probability: number;
  signals: string[];
  recommendation: string;
}

export interface Alert {
  id: string;
  symbol: string;
  type: 'buy' | 'sell' | 'top' | 'bottom';
  level: AlertLevel;
  price: number;
  score: number;
  reasons: string[];
  timestamp: number;
  read: boolean;
  message: string;
  takeProfit?: number;  // 止盈價位
  stopLoss?:   number;  // 止損價位
  confirmationLevel?: 'full' | 'partial';  // V6 確認強度
  publishAllowed?: boolean;
  escalateAllowed?: boolean;
  persistAllowed?: boolean;
  strategyWindow?: string;
  marketRegime?: string;
  source?: string;
  bridgeAlert?: boolean;
  analysis?: AlertAnalysisContext;
}

export interface AlertDecisionSummary {
  decision_level?: AlertDecisionLevel;
  persist_allowed?: boolean;
  publish_allowed?: boolean;
  escalate_allowed?: boolean;
  suppressed_reasons?: string[];
  deferred_reasons?: string[];
  composite_score?: number;
  disagreement_score?: number;
  available_sources?: string[];
  degraded?: boolean;
  calibrated_prob?: number;
  direction_votes?: Record<string, string>;
  weights_used?: Record<string, number>;
  source_availability?: Record<string, boolean>;
  score_components?: Record<string, number>;
}

export interface TradingAgentsGateAdjustmentSummary {
  action?: string;
  score_delta?: number;
  reasoning?: string;
}

export interface TradingAgentsReviewSummary {
  review_id?: string;
  symbol?: string;
  trigger?: string;
  final_action?: string;
  confidence?: number;
  thesis?: string;
  key_risks?: string[];
  supporting_signals?: string[];
  valuation_view?: string;
  timing_view?: string;
  report_markdown?: string;
  gate_adjustment?: TradingAgentsGateAdjustmentSummary;
}

export type TradingAgentsFeedbackType = 'follow' | 'watch' | 'ignore';

export interface TradingAgentsReviewFeedbackSummary {
  feedback_id: string;
  review_id: string;
  signal_id?: string | null;
  symbol?: string | null;
  feedback_type: TradingAgentsFeedbackType;
  helpful?: boolean | null;
  notes?: string | null;
  source: string;
  submitted_at: string;
}

export interface TradingAgentsReviewFeedbackDraft {
  signal_id?: string;
  symbol?: string;
  feedback_type: TradingAgentsFeedbackType;
  helpful?: boolean;
  notes?: string;
  source?: string;
}

export interface ExpertSignalsSummary {
  version?: string;
  model_forecast?: Record<string, unknown>;
  kronos_signal?: Record<string, unknown>;
  fingpt_signal?: Record<string, unknown>;
  factor_snapshot?: Record<string, unknown>;
  tradingagents_review?: TradingAgentsReviewSummary;
  alert_decision?: AlertDecisionSummary;
  meta_gate?: AlertDecisionSummary;
}

export interface TradingAgentsRequestSummary {
  request_id?: string;
  job_id?: string;
  status?: string;
  message?: string;
}

export interface AlertAnalysisContext {
  generated_at?: string;
  alert_decision?: AlertDecisionSummary;
  expert_signals?: ExpertSignalsSummary;
  tradingagents_request?: TradingAgentsRequestSummary;
  decision_summary?: string;
  [key: string]: unknown;
}

export interface PaperPositionSummary {
  symbol: string;
  quantity: number;
  avg_cost: number;
  last_price: number;
  market_value: number;
  updated_at: string;
}

export interface PaperAccountSummary {
  account_id: string;
  mode: string;
  cash: number;
  realized_pnl: number;
  created_at: string;
  updated_at: string;
  last_execution_at?: string | null;
  positions_value: number;
  equity: number;
  fills_count: number;
  positions: PaperPositionSummary[];
}

export interface PaperFillSummary {
  execution_id: string;
  account_id: string;
  symbol: string;
  side: string;
  status: string;
  price: number;
  quantity: number;
  amount: number;
  cash_after: number;
  realized_pnl: number;
  source: string;
  external_ref?: string | null;
  occurred_at: string;
  bridge_mode?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export interface FactorSnapshotSummary {
  symbol: string;
  source: string;
  updated_at: string;
  as_of_date?: string | null;
  model_name?: string | null;
  dataset_fingerprint?: string | null;
  notes?: string | null;
  score?: number | null;
  rank_pct?: number | null;
  features: Record<string, number>;
  extra?: Record<string, unknown>;
}

export interface StrategyPromotionSummary {
  strategy_name: string;
  timeframe: string;
  rank?: number;
  score?: number;
  degradation?: number;
  symbols_covered?: number;
  evidence?: {
    source?: string;
    proposal_id?: string;
    source_strategy?: string;
    top_symbols?: string[];
    thesis?: string;
    report_url?: string;
    metrics?: Record<string, unknown>;
  };
}

export interface IntegrationProjectStatusSummary {
  key: string;
  label: string;
  role: string;
  mode: string;
  status: 'healthy' | 'degraded' | 'idle' | 'disabled' | 'paper' | string;
  configured: boolean;
  detail: string;
  endpoint?: string | null;
  updated_at: string;
  meta?: Record<string, unknown>;
}

export interface IntegrationStatusSnapshotSummary {
  generated_at: string;
  projects: IntegrationProjectStatusSummary[];
}

export interface KLineData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StockAnalysis {
  symbol: string;
  price: number;
  indicators: TechnicalIndicators;
  buySignal: SignalResult;
  sellSignal: SignalResult;
  prediction: PredictionResult;
  pluginId: string;
}

// ─── 自选股 & 搜索 ────────────────────────────────────────────────────────────

export type AssetType = 'equity' | 'etf' | 'futures' | 'index' | 'crypto' | 'other';

export type WatchlistSyncSource = 'local' | 'subscriber_watchlist' | 'subscriber_portfolio' | 'subscriber_both';

export interface WatchlistItem {
  symbol:    string;
  name:      string;
  addedAt:   number;
  assetType: AssetType;
  exchange?: string;
  remoteId?: string;
  syncSource?: WatchlistSyncSource;
}

export interface SearchResult {
  symbol:    string;
  name:      string;
  assetType: AssetType;
  exchange:  string;
}

export type DataSource = 'real' | 'database' | 'simulated';

export interface SymbolMeta {
  source:      DataSource;
  lastUpdated: number;
}
