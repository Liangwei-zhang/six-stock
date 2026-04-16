import { query } from '../db/pool.js';

export interface PendingTradeInsert {
  id: string;
  userId: string;
  symbol: string;
  action: 'buy' | 'add' | 'sell';
  suggestedShares: number;
  suggestedPrice: number;
  suggestedAmount: number;
  signalId: string;
  linkToken: string;
  linkSig: string;
  expiresAt: string;
  extra?: Record<string, unknown> | null;
}

export async function insertPendingTrades(entries: PendingTradeInsert[]): Promise<void> {
  if (entries.length === 0) return;

  await query(
    `INSERT INTO trade_log (
       id, user_id, symbol, action,
       suggested_shares, suggested_price, suggested_amount,
       signal_id, link_token, link_sig, expires_at, extra
     )
     SELECT
       id,
       user_id,
       symbol,
       action::trade_action,
       suggested_shares,
       suggested_price,
       suggested_amount,
       signal_id,
       link_token,
       link_sig,
       expires_at,
       COALESCE(extra, '{}'::jsonb)
     FROM jsonb_to_recordset($1::jsonb) AS input(
       id uuid,
       user_id uuid,
       symbol text,
       action text,
       suggested_shares numeric,
       suggested_price numeric,
       suggested_amount numeric,
       signal_id uuid,
       link_token text,
       link_sig text,
       expires_at timestamptz,
       extra jsonb
     )`,
    [
      JSON.stringify(entries.map((entry) => ({
        id: entry.id,
        user_id: entry.userId,
        symbol: entry.symbol,
        action: entry.action,
        suggested_shares: entry.suggestedShares,
        suggested_price: entry.suggestedPrice,
        suggested_amount: entry.suggestedAmount,
        signal_id: entry.signalId,
        link_token: entry.linkToken,
        link_sig: entry.linkSig,
        expires_at: entry.expiresAt,
        extra: entry.extra ?? {},
      }))),
    ],
  );
}