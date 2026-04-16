import crypto from 'crypto';
import { query, queryOne } from '../db/pool.js';
import { calcPosition } from './positionEngine.js';
import { config } from '../core/config.js';
import {
  loadPendingTradeActions,
  loadPortfolioTotals,
  summarizeReasons,
} from '../services/distributionSupport.js';
import { distributeUserMessages, type UserMessageDistribution } from '../services/messageDistribution.js';
import { insertPendingTrades, type PendingTradeInsert } from '../services/tradeSuggestions.js';

export interface BuySignal {
  symbol: string;
  score: number;
  price: number;
  reasons: string[];
  analysis: Record<string, unknown>;
  takeProfit?: number;
  stopLoss?: number;
  confirmationLevel?: 'full' | 'partial';
}

function buildBuyNotificationBody(signal: BuySignal): string {
  return `${signal.symbol} scored ${signal.score}/100 at $${signal.price.toFixed(2)}. ${summarizeReasons(signal.reasons, 'Buy signal detected.')}`;
}

export async function processBuySignal(signal: BuySignal): Promise<void> {
  const sigRow = await queryOne<{ id: string }>(
    `INSERT INTO signals (symbol, type, score, price, reasons, analysis)
     VALUES ($1, 'buy', $2, $3, $4, $5)
     RETURNING id`,
    [
      signal.symbol,
      signal.score,
      signal.price,
      signal.reasons,
      JSON.stringify(signal.analysis),
    ],
  );
  if (!sigRow) return;
  const signalId = sigRow.id;

  const subscribers = await query<{
    user_id: string;
    email: string;
    total_capital: string;
    currency: string;
    existing_shares: string | null;
    existing_avg_cost: string | null;
  }>(
    `SELECT
       uw.user_id,
       u.email,
       ua.total_capital,
       ua.currency,
       up.shares   AS existing_shares,
       up.avg_cost AS existing_avg_cost
     FROM user_watchlist uw
     JOIN users u         ON u.id = uw.user_id
     JOIN user_account ua ON ua.user_id = uw.user_id
     LEFT JOIN user_portfolio up ON up.user_id = uw.user_id AND up.symbol = $1
     WHERE uw.symbol = $1
       AND uw.notify = true
       AND $2 >= uw.min_score
       AND u.is_active = true
       AND COALESCE(u.extra->'subscription'->>'status', 'active') = 'active'
       AND ua.total_capital > 0`,
    [signal.symbol, signal.score],
  );

  if (subscribers.length === 0) return;

  const userIds = subscribers.map((sub) => sub.user_id);
  const [portfolioTotals, pendingTradeActions] = await Promise.all([
    loadPortfolioTotals(userIds),
    loadPendingTradeActions(userIds, signal.symbol, ['buy', 'add']),
  ]);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const notificationBody = buildBuyNotificationBody(signal);
  const tradeEntries: PendingTradeInsert[] = [];
  const messageInputs: UserMessageDistribution[] = [];

  for (const sub of subscribers) {
    const totalCapital = parseFloat(sub.total_capital);
    const portfolioValue = portfolioTotals.get(sub.user_id) ?? 0;
    const availableCash = totalCapital - portfolioValue;

    const suggestion = calcPosition({
      totalCapital,
      availableCash,
      currentPrice: signal.price,
      score: signal.score,
      existingShares: sub.existing_shares ? parseFloat(sub.existing_shares) : 0,
      existingAvgCost: sub.existing_avg_cost ? parseFloat(sub.existing_avg_cost) : 0,
      confirmationLevel: signal.confirmationLevel,
    });

    if (!suggestion) continue;
    if (pendingTradeActions.get(sub.user_id)?.has(suggestion.action)) continue;

    const linkToken = crypto.randomUUID();
    const linkSig = crypto.createHmac('sha256', config.TRADE_LINK_SECRET)
      .update(`${linkToken}:${sub.user_id}:${signal.symbol}`)
      .digest('hex');
    const tradeId = crypto.randomUUID();

    const subject = suggestion.action === 'buy'
      ? `Buy signal | ${signal.symbol}`
      : `Add position | ${signal.symbol}`;

    tradeEntries.push({
      id: tradeId,
      userId: sub.user_id,
      symbol: signal.symbol,
      action: suggestion.action,
      suggestedShares: suggestion.suggestedShares,
      suggestedPrice: suggestion.suggestedPrice,
      suggestedAmount: suggestion.suggestedAmount,
      signalId,
      linkToken,
      linkSig,
      expiresAt,
    });

    messageInputs.push({
      userId: sub.user_id,
      signalId,
      tradeId,
      inApp: {
        type: suggestion.action === 'buy' ? 'buy_signal' : 'add_signal',
        title: `${suggestion.action === 'buy' ? 'Buy' : 'Add'} signal: ${signal.symbol}`,
        body: notificationBody,
      },
      email: {
        email: sub.email,
        subject,
        bodyHtml: buildBuyEmailHtml({
          signal,
          suggestion,
          tradeId,
          linkToken,
          totalCapital,
          availableCash,
          existingShares: sub.existing_shares ? parseFloat(sub.existing_shares) : 0,
          existingAvgCost: sub.existing_avg_cost ? parseFloat(sub.existing_avg_cost) : 0,
          currency: sub.currency,
        }),
        priority: signal.score >= 90 ? 3 : 5,
      },
    });
  }

  if (tradeEntries.length === 0) return;

  await insertPendingTrades(tradeEntries);
  await distributeUserMessages(messageInputs);
}

interface EmailParams {
  signal: BuySignal;
  suggestion: ReturnType<typeof calcPosition>;
  tradeId: string;
  linkToken: string;
  totalCapital: number;
  availableCash: number;
  existingShares: number;
  existingAvgCost: number;
  currency: string;
}

function buildBuyEmailHtml(params: EmailParams): string {
  const { signal, suggestion, tradeId, totalCapital, availableCash, currency } = params;
  if (!suggestion) return '';

  const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
  const confirmUrl = `${appUrl}/api/trade/${tradeId}/confirm?action=accept&t=${params.linkToken}`;
  const adjustUrl = `${appUrl}/trade/adjust?id=${tradeId}&t=${params.linkToken}`;
  const ignoreUrl = `${appUrl}/api/trade/${tradeId}/confirm?action=ignore&t=${params.linkToken}`;

  const scoreLabel = signal.score >= 90
    ? 'Strong buy'
    : signal.score >= 80
      ? 'Buy'
      : signal.score >= 70
        ? 'Moderate buy'
        : 'Watch';
  const afterCash = availableCash - suggestion.suggestedAmount;
  const actionLabel = suggestion.action === 'add' ? 'Add position' : 'Buy';
  const planRows = suggestion.plan
    .map(stage => `
      <tr>
        <td style="padding:8px 0;color:#333;font-weight:600">${stage.label}</td>
        <td style="padding:8px 0;color:#666">${stage.targetPct}%</td>
        <td style="padding:8px 0;color:#666">${stage.suggestedShares} shares</td>
        <td style="padding:8px 0;color:#666">$${stage.suggestedAmount.toFixed(2)}</td>
      </tr>
      <tr>
        <td colspan="4" style="padding:0 0 10px;color:#888;font-size:12px">${stage.trigger}</td>
      </tr>
    `)
    .join('');

  return `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#333">
  <h2 style="margin:0 0 16px">${actionLabel} suggestion | ${signal.symbol}</h2>

  <div style="background:#f0f8ff;border-radius:8px;padding:16px;margin-bottom:16px">
    <p style="margin:0 0 6px">Signal strength: <strong>${scoreLabel} (Score: ${signal.score}/100)</strong></p>
    <p style="margin:0">Current price: <strong>$${signal.price.toFixed(2)}</strong></p>
  </div>

  <div style="border:1px solid #e8e8e8;border-radius:8px;padding:16px;margin-bottom:16px">
    <p style="margin:0 0 4px;font-weight:bold">Suggested action</p>
    <p style="margin:0;font-size:18px">
      ${actionLabel} <strong>${suggestion.suggestedShares} shares</strong> x $${suggestion.suggestedPrice.toFixed(2)}<br>
      Estimated amount: <strong>$${suggestion.suggestedAmount.toFixed(2)}</strong>
    </p>
    <p style="margin:8px 0 0;font-size:13px;color:#666">${suggestion.notes}</p>
  </div>

  <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:16px;font-size:14px">
    <p style="margin:0 0 4px;font-weight:bold">Account snapshot</p>
    <p style="margin:2px 0">Total capital: $${totalCapital.toFixed(0)} ${currency}</p>
    <p style="margin:2px 0">Available cash: $${availableCash.toFixed(0)} -> <strong>$${afterCash.toFixed(0)}</strong></p>
  </div>

  <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:16px;font-size:13px">
    <p style="margin:0 0 8px;font-weight:bold">Staged entry plan</p>
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="text-align:left;color:#888;font-size:12px">
          <th style="padding:0 0 8px">Batch</th>
          <th style="padding:0 0 8px">Capital</th>
          <th style="padding:0 0 8px">Shares</th>
          <th style="padding:0 0 8px">Amount</th>
        </tr>
      </thead>
      <tbody>${planRows}</tbody>
    </table>
  </div>

  ${signal.takeProfit || signal.stopLoss ? `
  <div style="background:#fffbe6;border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:13px">
    <p style="margin:0 0 6px;font-weight:bold">Signal risk frame</p>
    ${signal.takeProfit ? `<p style="margin:2px 0">Take profit reference: $${signal.takeProfit.toFixed(2)}</p>` : ''}
    ${signal.stopLoss ? `<p style="margin:2px 0">Stop loss reference: $${signal.stopLoss.toFixed(2)}</p>` : ''}
    ${signal.confirmationLevel ? `<p style="margin:2px 0">Confirmation: ${signal.confirmationLevel}</p>` : ''}
  </div>` : ''}

  <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:24px;font-size:13px">
    <p style="margin:0 0 6px;font-weight:bold">Why this triggered</p>
    ${signal.reasons.map(reason => `<p style="margin:2px 0">- ${reason}</p>`).join('')}
  </div>

  <p style="color:#999;font-size:12px">This is an algorithmic simulation alert, not investment advice.</p>

  <div style="display:flex;gap:8px;margin-top:16px">
    <a href="${confirmUrl}" style="flex:1;text-align:center;padding:12px;background:#52c41a;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Accept</a>
    <a href="${adjustUrl}" style="flex:1;text-align:center;padding:12px;background:#1677ff;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Adjust</a>
    <a href="${ignoreUrl}" style="flex:1;text-align:center;padding:12px;background:#8c8c8c;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Ignore</a>
  </div>
</div>`;
}
