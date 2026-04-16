/**
 * tradingSimulator.ts — 模擬交易系統 v2
 *
 * 新增：
 *  - 止損/止盈自動平倉（入場 ±N×ATR）
 *  - 持倉浮動 P&L 實時更新
 *  - 交易記錄持久化（localStorage fallback）
 */

const LS_KEY   = 'trading_simulator_v2';

export interface Position {
  symbol:     string;
  name:       string;
  quantity:   number;
  avgPrice:   number;
  entryDate:  number;
  side:       'long' | 'short';
  stopLoss?:  number;
  takeProfit?: number;
}

export interface Trade {
  id:          number;
  symbol:      string;
  side:        'buy' | 'sell';
  quantity:    number;
  price:       number;
  total:       number;
  fee:         number;
  date:        number;
  entryPrice?: number;
  entryDate?: number;
  positionSide?: 'long' | 'short';
  pnl?:        number;
  pnlPercent?: number;
  exitReason?: 'signal' | 'stop_loss' | 'take_profit' | 'manual' | 'timeout';
}

export interface Account {
  balance:         number;
  initialBalance:  number;
  positions:       Map<string, Position>;
  trades:          Trade[];
  totalValue:      number;
  totalPnL:        number;
  totalPnLPercent: number;
}

export interface TradeSignal {
  symbol:      string;
  type:        'buy' | 'sell';
  price:       number;
  reason:      string;
  confidence:  number;
  atr?:        number;
  stopLoss?:   number;   // 明確指定止損位（覆蓋預設 ATR 計算）
  takeProfit?: number;   // 明確指定止盈位（覆蓋預設 ATR 計算）
}

interface PersistedState {
  balance:        number;
  initialBalance: number;
  positions:      Array<[string, Position]>;
  trades:         Trade[];
}

function saveState(account: Account): void {
  try {
    const state: PersistedState = {
      balance:        account.balance,
      initialBalance: account.initialBalance,
      positions:      Array.from(account.positions.entries()),
      trades:         account.trades,
    };
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch (e) { console.warn('[tradingSimulator] saveState failed:', e); }
}

function loadState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedState;
  } catch (e) { console.warn('[tradingSimulator] loadState failed:', e); return null; }
}

const FEE_RATE        = 0.001;
const POSITION_RATIO  = 0.1;
const ATR_STOP_MULT   = 2.0;
const ATR_PROFIT_MULT = 3.0;
const DEFAULT_ATR_PCT = 0.015;

class TradingSimulator {
  private account: Account = {
    balance:         100_000,
    initialBalance:  100_000,
    positions:       new Map(),
    trades:          [],
    totalValue:      100_000,
    totalPnL:        0,
    totalPnLPercent: 0,
  };
  private tradeCounter = 0;
  private onUpdate: (() => void) | null = null;

  constructor() {
    this.restore();
  }

  private restore(): void {
    const saved = loadState();
    if (!saved) return;
    this.account = {
      balance:         saved.balance,
      initialBalance:  saved.initialBalance,
      positions:       new Map(saved.positions),
      trades:          saved.trades,
      totalValue:      saved.balance,
      totalPnL:        0,
      totalPnLPercent: 0,
    };
    this.tradeCounter = saved.trades.length;
    this.recalcTotals();
    // 不再嘗試連接不存在的後端，直接從 localStorage 恢復狀態
  }

  private recalcTotals(prices?: Map<string, number>): void {
    let positionsValue = 0;
    this.account.positions.forEach((pos, sym) => {
      const price = prices?.get(sym) ?? pos.avgPrice;
      positionsValue += price * pos.quantity;
    });
    this.account.totalValue      = this.account.balance + positionsValue;
    this.account.totalPnL        = this.account.totalValue - this.account.initialBalance;
    this.account.totalPnLPercent = (this.account.totalPnL / this.account.initialBalance) * 100;
  }

  private persist(): void { saveState(this.account); }
  private notify(): void  { this.onUpdate?.(); }

  init(balance: number = 100_000): Account {
    return this.getAccount();
  }

  async reset(balance: number = 100_000): Promise<void> {
    this.account = {
      balance, initialBalance: balance,
      positions: new Map(), trades: [],
      totalValue: balance, totalPnL: 0, totalPnLPercent: 0,
    };
    this.tradeCounter = 0;
    this.persist();
    this.notify();
  }

  async executeTrade(
    signal: TradeSignal,
    quantity: number,
    exitReason: Trade['exitReason'] = 'signal',
  ): Promise<{ success: boolean; message: string }> {
    const { symbol, type, price, atr } = signal;
    const atrValue = atr ?? price * DEFAULT_ATR_PCT;

    if (price <= 0) return { success: false, message: 'Invalid price (<= 0). Unable to trade.' };
    if (quantity <= 0) {
      quantity = Math.floor((this.account.balance * POSITION_RATIO) / price * 10_000) / 10_000;
    }
    if (quantity <= 0) return { success: false, message: 'Insufficient balance to open a position' };

    const total = quantity * price;
    const fee   = total * FEE_RATE;

    if (type === 'buy') {
      if (this.account.balance < total + fee)
        return { success: false, message: `Insufficient balance (requires $${(total + fee).toFixed(2)})` };

      this.account.balance -= total + fee;
      const existing = this.account.positions.get(symbol);
      if (existing) {
        const totalQty  = existing.quantity + quantity;
        const avgPrice  = (existing.avgPrice * existing.quantity + price * quantity) / totalQty;
        const newSL     = avgPrice - atrValue * ATR_STOP_MULT;
        const newTP     = avgPrice + atrValue * ATR_PROFIT_MULT;
        existing.quantity   = totalQty;
        existing.avgPrice   = avgPrice;
        existing.stopLoss   = signal.stopLoss   ?? Math.min(newSL, avgPrice * 0.98);
        existing.takeProfit = signal.takeProfit ?? Math.max(newTP, avgPrice * 1.02);
      } else {
        this.account.positions.set(symbol, {
          symbol, name: symbol, quantity, avgPrice: price,
          entryDate: Date.now(), side: 'long',
          stopLoss:   signal.stopLoss   ?? (price - atrValue * ATR_STOP_MULT),
          takeProfit: signal.takeProfit ?? (price + atrValue * ATR_PROFIT_MULT),
        });
      }
      this.account.trades.unshift({ id: ++this.tradeCounter, symbol, side: 'buy', quantity, price, total, fee, date: Date.now(), exitReason });
    } else {
      const pos = this.account.positions.get(symbol);
      if (!pos) return { success: false, message: `No open ${symbol} position available to sell` };

      const sellQty    = Math.min(quantity, pos.quantity);
      const sellTotal  = sellQty * price;
      const sellFee    = sellTotal * FEE_RATE;
      const pnl        = sellTotal - pos.avgPrice * sellQty - sellFee;
      const pnlPercent = ((price - pos.avgPrice) / pos.avgPrice) * 100;

      this.account.balance += sellTotal - sellFee;
      this.account.trades.unshift({ id: ++this.tradeCounter, symbol, side: 'sell', quantity: sellQty, price, total: sellTotal, fee: sellFee, date: Date.now(), pnl, pnlPercent, exitReason });

      if (sellQty >= pos.quantity) this.account.positions.delete(symbol);
      else pos.quantity -= sellQty;
    }

    this.recalcTotals();
    this.persist();
    this.notify();
    return { success: true, message: `${type === 'buy' ? 'Bought' : 'Sold'} ${quantity.toFixed(4)} ${symbol} @ $${price.toFixed(2)}` };
  }

  /**
   * 止損/止盈巡檢 — 在每次價格更新後調用
   * @param prices 各標的當前最新價格
   * @returns 本次觸發的平倉記錄
   */
  async checkStopLossTakeProfit(prices: Map<string, number>): Promise<string[]> {
    const triggered: string[] = [];
    for (const [sym, pos] of this.account.positions) {
      const price = prices.get(sym);
      if (!price) continue;
      let shouldExit = false;
      let exitReason: Trade['exitReason'] = 'signal';
      let reason = '';
      const isLong = (pos.side ?? 'long') === 'long';
      if (isLong) {
        if (pos.stopLoss && price <= pos.stopLoss) {
          shouldExit = true; exitReason = 'stop_loss';
          reason = `Stop triggered @ $${price.toFixed(2)} (stop $${pos.stopLoss.toFixed(2)})`;
        } else if (pos.takeProfit && price >= pos.takeProfit) {
          shouldExit = true; exitReason = 'take_profit';
          reason = `Target triggered @ $${price.toFixed(2)} (target $${pos.takeProfit.toFixed(2)})`;
        }
      } else {
        // 空頭：止損在上方，止盈在下方
        if (pos.stopLoss && price >= pos.stopLoss) {
          shouldExit = true; exitReason = 'stop_loss';
          reason = `Stop triggered @ $${price.toFixed(2)} (stop $${pos.stopLoss.toFixed(2)})`;
        } else if (pos.takeProfit && price <= pos.takeProfit) {
          shouldExit = true; exitReason = 'take_profit';
          reason = `Target triggered @ $${price.toFixed(2)} (target $${pos.takeProfit.toFixed(2)})`;
        }
      }
      if (shouldExit) {
        const res = await this.executeTrade({ symbol: sym, type: 'sell', price, reason, confidence: 100 }, pos.quantity, exitReason);
        if (res.success) triggered.push(`[${sym}] ${reason}`);
      }
    }
    return triggered;
  }

  getAccount(prices?: Map<string, number>): Account {
    if (prices) this.recalcTotals(prices);
    return { ...this.account, positions: new Map(this.account.positions) };
  }

  getPositions(): Position[] { return Array.from(this.account.positions.values()); }
  getTrades():    Trade[]    { return [...this.account.trades]; }
  setOnUpdate(cb: () => void): void { this.onUpdate = cb; }

  /**
   * 更新持倉止損線（用於 V7 移動止損至成本）
   */
  updatePositionStop(symbol: string, newSL: number): void {
    const pos = this.account.positions.get(symbol);
    if (!pos) return;
    pos.stopLoss = newSL;
    this.persist();
    this.notify();
  }
}

export const tradingSimulator = new TradingSimulator();
