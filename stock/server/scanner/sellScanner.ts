import crypto from 'crypto';
import { config } from '../core/config.js';
import { query, queryOne } from '../db/pool.js';
import {
  loadPendingTradeActions,
  summarizeReasons,
} from '../services/distributionSupport.js';
import { distributeUserMessages, type UserMessageDistribution } from '../services/messageDistribution.js';
import { insertPendingTrades, type PendingTradeInsert } from '../services/tradeSuggestions.js';

export interface SellSignal {
  symbol: string;
  currentPrice: number;
  smcTopProbability?: number;
  score?: number;
  reasons?: string[];
  analysis?: Record<string, unknown>;
  takeProfit?: number;
  stopLoss?: number;
  confirmationLevel?: 'full' | 'partial';
}

interface PortfolioRow {
  id: string;
  user_id: string;
  email: string;
  symbol: string;
  shares: string;
  avg_cost: string;
  total_capital: string;
  target_profit: string;
  stop_loss: string;
  currency: string;
  extra: unknown;
}

interface SellPlanStage {
  id: string;
  label: string;
  triggerPct: number;
  sellPct: number;
}

interface ParsedPortfolioExtra {
  sell_plan?: {
    baseShares: number;
    stages: SellPlanStage[];
  };
  sell_progress?: {
    completedStageIds: string[];
  };
  [key: string]: unknown;
}

interface SellDecision {
  sellPct: number;
  reason: string;
  stageId?: string;
  stages: SellPlanStage[];
  stopLossPct: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function normalizePct(value: number): number {
  return parseFloat((value * 100).toFixed(1));
}

function buildSellStages(targetProfit: number): SellPlanStage[] {
  const stage1 = clamp(targetProfit, 0.05, 0.2);
  const stage2 = clamp(Math.max(targetProfit * 1.45, targetProfit + 0.08), stage1 + 0.03, 0.35);
  const stage3 = clamp(Math.max(targetProfit * 2, targetProfit + 0.18), stage2 + 0.04, 0.5);

  return [
    { id: 'tp1', label: 'Batch 1', triggerPct: stage1, sellPct: 0.25 },
    { id: 'tp2', label: 'Batch 2', triggerPct: stage2, sellPct: 0.35 },
    { id: 'tp3', label: 'Batch 3', triggerPct: stage3, sellPct: 0.4 },
  ];
}

function parsePortfolioExtra(extra: unknown, shares: number, targetProfit: number): ParsedPortfolioExtra {
  const parsed = extra && typeof extra === 'object' && !Array.isArray(extra)
    ? { ...(extra as ParsedPortfolioExtra) }
    : {};

  const storedStages = Array.isArray(parsed.sell_plan?.stages)
    ? parsed.sell_plan?.stages.filter(Boolean)
    : [];

  const stages = storedStages.length > 0 ? storedStages : buildSellStages(targetProfit);
  const baseShares = parsed.sell_plan?.baseShares && parsed.sell_plan.baseShares >= shares
    ? parsed.sell_plan.baseShares
    : shares;
  const completedStageIds = Array.isArray(parsed.sell_progress?.completedStageIds)
    ? parsed.sell_progress?.completedStageIds.filter(Boolean)
    : [];

  return {
    ...parsed,
    sell_plan: {
      baseShares,
      stages,
    },
    sell_progress: {
      completedStageIds,
    },
  };
}

function normalizeReasons(signal: SellSignal, fallback: string): string[] {
  const reasons = (signal.reasons ?? [])
    .map(reason => reason.trim())
    .filter(Boolean)
    .slice(0, 8);

  return reasons.length > 0 ? reasons : [fallback];
}

function buildSellNotificationBody(
  symbol: string,
  currentPrice: number,
  reasons: string[],
  fallback: string,
): string {
  return `${symbol} at $${currentPrice.toFixed(2)}. ${summarizeReasons(reasons, fallback)}`;
}

function calcSellDecision(
  shares: number,
  avgCost: number,
  currentPrice: number,
  targetProfit: number,
  stopLoss: number,
  smcTopProbability: number,
  extra: ParsedPortfolioExtra,
): SellDecision | null {
  const pnlPct = (currentPrice - avgCost) / avgCost;
  const stopLossPct = stopLoss;

  if (pnlPct <= -stopLossPct) {
    return {
      sellPct: 1,
      reason: `Stop loss triggered at ${normalizePct(pnlPct)}% vs ${normalizePct(stopLossPct)}% limit.`,
      stages: extra.sell_plan?.stages ?? buildSellStages(targetProfit),
      stopLossPct,
    };
  }

  const stages = extra.sell_plan?.stages ?? buildSellStages(targetProfit);
  const completed = new Set(extra.sell_progress?.completedStageIds ?? []);
  const pendingStages = stages.filter(stage => !completed.has(stage.id));
  if (pendingStages.length === 0) return null;

  const triggeredStage = pendingStages.find(stage => pnlPct >= stage.triggerPct);
  if (triggeredStage) {
    return {
      sellPct: triggeredStage.sellPct,
      stageId: triggeredStage.id,
      reason: `${triggeredStage.label} triggered at ${normalizePct(pnlPct)}% profit. Planned trim: ${normalizePct(triggeredStage.sellPct)}% of the original position.`,
      stages,
      stopLossPct,
    };
  }

  if (smcTopProbability >= 0.85 && pnlPct > 0) {
    const nextStage = pendingStages[0];
    return {
      sellPct: nextStage.sellPct,
      stageId: nextStage.id,
      reason: `Top reversal probability is ${(smcTopProbability * 100).toFixed(0)}%, so the next staged trim is being advanced early.`,
      stages,
      stopLossPct,
    };
  }

  return null;
}

export async function processSellSignal(signal: SellSignal): Promise<void> {
  const { symbol, currentPrice, smcTopProbability = 0 } = signal;

  const portfolios = await query<PortfolioRow>(
    `SELECT
       p.id, p.user_id, u.email,
       p.symbol, p.shares, p.avg_cost, p.total_capital,
       p.target_profit, p.stop_loss, p.extra, ua.currency
     FROM user_portfolio p
     JOIN users u         ON u.id = p.user_id
     JOIN user_account ua ON ua.user_id = p.user_id
     WHERE p.symbol = $1
       AND p.notify = true
       AND u.is_active = true
       AND COALESCE(u.extra->'subscription'->>'status', 'active') = 'active'`,
    [symbol],
  );

  if (portfolios.length === 0) return;

  const pendingTradeActions = await loadPendingTradeActions(
    portfolios.map((portfolio) => portfolio.user_id),
    symbol,
    ['sell'],
  );
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const signalIds: Partial<Record<'sell' | 'stop_loss', string>> = {};
  const tradeEntries: PendingTradeInsert[] = [];
  const messageInputs: UserMessageDistribution[] = [];

  for (const portfolio of portfolios) {
    const shares = parseFloat(portfolio.shares);
    const avgCost = parseFloat(portfolio.avg_cost);
    const targetProfit = signal.takeProfit
      ? clamp((signal.takeProfit - avgCost) / avgCost, 0.03, 0.5)
      : parseFloat(portfolio.target_profit);
    const stopLoss = signal.stopLoss
      ? clamp((avgCost - signal.stopLoss) / avgCost, 0.02, 0.5)
      : parseFloat(portfolio.stop_loss);
    const extra = parsePortfolioExtra(portfolio.extra, shares, targetProfit);

    const decision = calcSellDecision(
      shares,
      avgCost,
      currentPrice,
      targetProfit,
      stopLoss,
      smcTopProbability,
      extra,
    );
    if (!decision) continue;
    if (pendingTradeActions.get(portfolio.user_id)?.has('sell')) continue;

    const completedStages = new Set(extra.sell_progress?.completedStageIds ?? []);
    const pendingStages = decision.stages.filter(stage => !completedStages.has(stage.id));
    const sellShares = !decision.stageId || pendingStages.length <= 1
      ? shares
      : Math.min(shares, Math.max(1, Math.floor((extra.sell_plan?.baseShares ?? shares) * decision.sellPct)));
    if (sellShares < 1) continue;

    const suggestedAmount = parseFloat((sellShares * currentPrice).toFixed(2));
    const pnl = parseFloat(((currentPrice - avgCost) * sellShares).toFixed(2));
    const pnlPct = parseFloat((((currentPrice - avgCost) / avgCost) * 100).toFixed(2));

    const isStopping = pnlPct < 0;
    const tradeType = isStopping ? 'stop_loss' : 'sell';
    const signalReasons = normalizeReasons(signal, decision.reason);
    const signalScore = isStopping
      ? 30
      : Math.max(50, Math.min(100, Math.round(signal.score ?? 75)));

    if (!signalIds[tradeType]) {
      const sigRow = await queryOne<{ id: string }>(
        `INSERT INTO signals (symbol, type, score, price, reasons, analysis)
         VALUES ($1, $2::signal_type, $3, $4, $5, $6)
         RETURNING id`,
        [
          symbol,
          tradeType,
          signalScore,
          currentPrice,
          signalReasons,
          JSON.stringify(signal.analysis ?? {}),
        ],
      );
      if (!sigRow) continue;
      signalIds[tradeType] = sigRow.id;
    }

    const signalId = signalIds[tradeType];
    if (!signalId) continue;

    const linkToken = crypto.randomUUID();
    const linkSig = crypto.createHmac('sha256', config.TRADE_LINK_SECRET)
      .update(`${linkToken}:${portfolio.user_id}:${symbol}`)
      .digest('hex');
    const tradeId = crypto.randomUUID();

    const tradeExtra = {
      sellStageId: decision.stageId ?? null,
      sellPlan: {
        baseShares: extra.sell_plan?.baseShares ?? shares,
        stages: decision.stages,
      },
    };

    const subject = isStopping
      ? `Stop loss alert | ${symbol}`
      : `Take profit suggestion | ${symbol}`;

    tradeEntries.push({
      id: tradeId,
      userId: portfolio.user_id,
      symbol,
      action: 'sell',
      suggestedShares: sellShares,
      suggestedPrice: currentPrice,
      suggestedAmount,
      signalId,
      linkToken,
      linkSig,
      expiresAt,
      extra: tradeExtra,
    });

    messageInputs.push({
      userId: portfolio.user_id,
      signalId,
      tradeId,
      inApp: {
        type: isStopping ? 'stop_loss_signal' : 'sell_signal',
        title: `${isStopping ? 'Stop loss' : 'Sell'} signal: ${symbol}`,
        body: buildSellNotificationBody(symbol, currentPrice, signalReasons, decision.reason),
      },
      email: {
        email: portfolio.email,
        subject,
        bodyHtml: buildSellEmailHtml({
          symbol,
          isStopping,
          shares,
          avgCost,
          currentPrice,
          sellShares,
          suggestedAmount,
          pnl,
          pnlPct,
          reason: decision.reason,
          tradeId,
          linkToken,
          currency: portfolio.currency,
          remainShares: shares - sellShares,
          stages: decision.stages,
          activeStageId: decision.stageId ?? null,
          stopLossPct: decision.stopLossPct,
        }),
        priority: isStopping ? 1 : 5,
      },
    });
  }

  if (tradeEntries.length === 0) return;

  await insertPendingTrades(tradeEntries);
  await distributeUserMessages(messageInputs);
}

interface SellEmailParams {
  symbol: string;
  isStopping: boolean;
  shares: number;
  avgCost: number;
  currentPrice: number;
  sellShares: number;
  suggestedAmount: number;
  pnl: number;
  pnlPct: number;
  reason: string;
  tradeId: string;
  linkToken: string;
  currency: string;
  remainShares: number;
  stages: SellPlanStage[];
  activeStageId: string | null;
  stopLossPct: number;
}

function buildSellEmailHtml(params: SellEmailParams): string {
  const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
  const confirmUrl = `${appUrl}/api/trade/${params.tradeId}/confirm?action=accept&t=${params.linkToken}`;
  const adjustUrl = `${appUrl}/trade/adjust?id=${params.tradeId}&t=${params.linkToken}`;
  const ignoreUrl = `${appUrl}/api/trade/${params.tradeId}/confirm?action=ignore&t=${params.linkToken}`;

  const title = params.isStopping ? 'Stop loss alert' : 'Take profit suggestion';
  const pnlColor = params.pnlPct >= 0 ? '#52c41a' : '#ff4d4f';
  const stageRows = params.stages.map(stage => `
    <tr style="${stage.id === params.activeStageId ? 'background:rgba(82,196,26,0.08);' : ''}">
      <td style="padding:8px 0;font-weight:600">${stage.label}</td>
      <td style="padding:8px 0">${normalizePct(stage.triggerPct)}%</td>
      <td style="padding:8px 0">${normalizePct(stage.sellPct)}%</td>
    </tr>
  `).join('');

  return `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#333">
  <h2 style="margin:0 0 16px">${title} | ${params.symbol}</h2>

  <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:16px;font-size:14px">
    <p style="margin:2px 0">Current holding: ${params.shares} shares x cost $${params.avgCost.toFixed(2)}</p>
    <p style="margin:2px 0">Current price: <strong>$${params.currentPrice.toFixed(2)}</strong></p>
    <p style="margin:2px 0">P&L: <strong style="color:${pnlColor}">${params.pnlPct >= 0 ? '+' : ''}$${params.pnl.toFixed(0)} (${params.pnlPct >= 0 ? '+' : ''}${params.pnlPct.toFixed(1)}%)</strong></p>
    <p style="margin:2px 0">Protective stop frame: <strong>${normalizePct(params.stopLossPct)}%</strong></p>
  </div>

  <div style="border:1px solid #e8e8e8;border-radius:8px;padding:16px;margin-bottom:16px">
    <p style="margin:0 0 4px;font-weight:bold">Suggested action</p>
    <p style="margin:0;font-size:18px">
      Sell <strong>${params.sellShares} shares</strong> x $${params.currentPrice.toFixed(2)}<br>
      Estimated proceeds: <strong>$${params.suggestedAmount.toFixed(2)}</strong>
    </p>
    ${params.remainShares > 0
      ? `<p style="margin:8px 0 0;font-size:13px;color:#666">Remaining position after execution: ${params.remainShares.toFixed(0)} shares</p>`
      : ''}
  </div>

  <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:16px;font-size:13px">
    <p style="margin:0 0 8px;font-weight:bold">Staged exit plan</p>
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="text-align:left;color:#888;font-size:12px">
          <th style="padding:0 0 8px">Batch</th>
          <th style="padding:0 0 8px">Trigger</th>
          <th style="padding:0 0 8px">Trim</th>
        </tr>
      </thead>
      <tbody>${stageRows}</tbody>
    </table>
  </div>

  <div style="background:#fffbe6;border-radius:8px;padding:12px 16px;margin-bottom:24px;font-size:13px">
    ${params.reason}
  </div>

  <p style="color:#999;font-size:12px">This is an algorithmic simulation alert, not investment advice.</p>

  <div style="display:flex;gap:8px;margin-top:16px">
    <a href="${confirmUrl}" style="flex:1;text-align:center;padding:12px;background:#52c41a;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Accept</a>
    <a href="${adjustUrl}" style="flex:1;text-align:center;padding:12px;background:#1677ff;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Adjust</a>
    <a href="${ignoreUrl}" style="flex:1;text-align:center;padding:12px;background:#8c8c8c;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Ignore</a>
  </div>
</div>`;
}
