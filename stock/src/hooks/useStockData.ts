/**
 * useStockData — 股票数据轮询 + 预警触发
 *
 * 职责：
 *  - 初始化 stockService，完成后设置 initialized = true
 *  - 每 UPDATE_MS 毫秒拉一次最新报价，更新 stocks / watchlistItems
 *  - 检测信号状态变化，调用 alertService.createAlert()
 *  - 驱动自动交易与止损巡检
 *
 * 不包含：图表逻辑、UI 渲染
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from './useAuth';
import { alertService }       from '../services/alertService';
import { indicatorService }   from '../services/indicatorService';
import { stockService }       from '../services/stockService';
import { autoTradeService }   from '../services/autoTradeService';
import { tradingSimulator }   from '../services/tradingSimulator';
import { StockData, SignalResult, WatchlistItem, DataSource } from '../types';

const UPDATE_MS = 20_000;

export interface StockRow {
  stock:  StockData;
  buy?:   SignalResult;
  sell?:  SignalResult;
  source: DataSource;
}

export function useStockData() {
  const { token, user, logout } = useAuth();
  const [initialized,    setInitialized]    = useState(false);
  const [stocks,         setStocks]         = useState<StockRow[]>([]);
  const [watchlistItems, setWatchlistItems] = useState<WatchlistItem[]>([]);
  const [refreshKey,     setRefreshKey]     = useState(0);
  const [subscriberUniverseActive, setSubscriberUniverseActive] = useState(false);
  const pendingRefreshTimers = useRef<number[]>([]);
  const handledAuthFailureRef = useRef(false);

  // 追蹤信號狀態，避免重複觸發預警
  const prevSignals = useRef<Map<string, { buyKey: string | null; sellKey: string | null; predKey: string | null }>>(new Map());

  // ─── 同步 UI 快照 ──────────────────────────────────────────────────────────
  const updateUI = useCallback(() => {
    indicatorService.invalidateCache();

    const wl = stockService.getWatchlist();
    setWatchlistItems(wl);
    setSubscriberUniverseActive(stockService.usesSubscriberUniverse());

    const raw = stockService.getStocks();
    setStocks(raw.map(s => ({
      stock:  s,
      buy:    indicatorService.getBuySignal(s.symbol),
      sell:   indicatorService.getSellSignal(s.symbol),
      source: stockService.getSymbolMeta(s.symbol).source,
    })));

    // 批量预警 — 只在信號狀態從「無」→「有」時觸發
    for (const sym of stockService.getAvailableStocks()) {
      let a;
      try {
        a = indicatorService.analyzeStock(sym);
      } catch {
        // 單個標的分析失敗不應影響其他標的
        continue;
      }
      if (!a) continue;
      const predType = a.prediction.type;

      const prev = prevSignals.current.get(sym);
      const currBuyKey = a.buySignal.signal && a.buySignal.level && a.buySignal.level !== 'low'
        ? `${a.pluginId}:buy:${a.buySignal.level}:${Math.floor(a.buySignal.score / 5)}`
        : null;
      const currSellKey = a.sellSignal.signal && a.sellSignal.level && a.sellSignal.level !== 'low'
        ? `${a.pluginId}:sell:${a.sellSignal.level}:${Math.floor(a.sellSignal.score / 5)}`
        : null;
      const currPredKey = predType !== 'neutral' && a.prediction.probability > 0.65
        ? `${a.pluginId}:${predType}:${Math.floor(a.prediction.probability * 20)}`
        : null;

      if (currBuyKey && currBuyKey !== prev?.buyKey) {
        alertService.createAlert(a, 'buy', a.buySignal);
      }
      if (currSellKey && currSellKey !== prev?.sellKey) {
        alertService.createAlert(a, 'sell', a.sellSignal);
      }
      if (currPredKey && currPredKey !== prev?.predKey) {
        alertService.createAlert(a, predType as 'top' | 'bottom', {
          signal:  true,
          level:   a.prediction.probability > 0.80 ? 'high' : 'medium',
          score:   Math.round(a.prediction.probability * 100),
          reasons: a.prediction.signals,
        });
      }

      prevSignals.current.set(sym, {
        buyKey: currBuyKey,
        sellKey: currSellKey,
        predKey: currPredKey,
      });
    }
    alertService.flush();

    setRefreshKey(k => k + 1);
  }, []);

  useEffect(() => {
    if (!token) {
      handledAuthFailureRef.current = false;
    }
  }, [token]);

  // ─── 初始化 ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const auth = token && user?.id ? { token, userId: user.id } : null;

    stockService.init(auth).then(async (status) => {
      if (status === 'auth_failed' && auth && !handledAuthFailureRef.current) {
        handledAuthFailureRef.current = true;
        await logout({ skipRemote: true, expectedToken: auth.token });
      }
      const wl = stockService.getWatchlist();
      setWatchlistItems(wl);
      setSubscriberUniverseActive(stockService.usesSubscriberUniverse());
      setInitialized(true);
      updateUI();
    });
    return () => {
      pendingRefreshTimers.current.forEach(timer => window.clearTimeout(timer));
      pendingRefreshTimers.current = [];
    };
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!initialized) return;

    let cancelled = false;
    const auth = token && user?.id ? { token, userId: user.id } : null;

    const syncSubscriberUniverse = async () => {
      const status = await stockService.syncSubscriberUniverse(auth);
      if (status === 'auth_failed' && auth && !handledAuthFailureRef.current) {
        handledAuthFailureRef.current = true;
        await logout({ skipRemote: true, expectedToken: auth.token });
      }
      if (!cancelled) {
        updateUI();
      }
    };

    void syncSubscriberUniverse();

    if (!auth) {
      return () => {
        cancelled = true;
      };
    }

    const handleFocus = () => {
      void syncSubscriberUniverse();
    };
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void syncSubscriberUniverse();
      }
    };
    const intervalId = window.setInterval(() => {
      void syncSubscriberUniverse();
    }, 60_000);

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [initialized, logout, token, updateUI, user?.id]);

  // ─── 轮询（初始化后启动）──────────────────────────────────────────────────
  useEffect(() => {
    if (!initialized) return;
    updateUI();
    let mounted = true;

    autoTradeService.setOnChange(() => { if (mounted) setRefreshKey(k => k + 1); });
    tradingSimulator.setOnUpdate(() => { if (mounted) setRefreshKey(k => k + 1); });

    // 防止上一個 tick 尚未結束時重疊執行（網路慢時 tick 可能超過 20s）
    let tickRunning = false;

    const tick = async () => {
      if (tickRunning) return;
      tickRunning = true;
      try {
        try {
          await stockService.updateStocks();
        } catch (e) {
          console.warn('[useStockData] updateStocks failed, proceeding with UI update:', e);
        }
        if (!mounted) return;
        updateUI();

        const analyses = indicatorService.analyzeAllStocks(stockService.getAvailableStocks());
        // 各 symbol 独立评估，单个失败不阻断其他
        try {
          await autoTradeService.onMarketUpdate(analyses);
        } catch (e) {
          console.warn('[useStockData] autoTradeService.onMarketUpdate 失败:', e);
        }
        if (!mounted) return;

        const prices = new Map<string, number>(stockService.getStocks().map(s => [s.symbol, s.price]));
        try {
          await tradingSimulator.checkStopLossTakeProfit(prices);
        } catch (e) {
          console.warn('[useStockData] checkStopLossTakeProfit 失败:', e);
        }
      } finally {
        tickRunning = false;
      }
    };

    const id = setInterval(tick, UPDATE_MS);
    return () => {
      mounted = false;
      clearInterval(id);
      autoTradeService.setOnChange(() => {});
      tradingSimulator.setOnUpdate(() => {});
    };
  }, [initialized, updateUI]);

  // ─── 添加 / 移除 symbol ───────────────────────────────────────────────────
  const handleAdd = useCallback(async (result: { symbol: string; name: string; assetType: any; exchange: string }) => {
    if (stockService.usesSubscriberUniverse()) {
      return;
    }

    const item: WatchlistItem = {
      symbol:    result.symbol,
      name:      result.name,
      addedAt:   Date.now(),
      assetType: result.assetType,
      exchange:  result.exchange,
      syncSource: 'local',
    };
    await stockService.addSymbol(item);
    setWatchlistItems(stockService.getWatchlist());
    updateUI();
    // 后台真实历史通常 2-8s 后到达，分三波刷新
    [2000, 5000, 10000].forEach(delay => {
      const timer = window.setTimeout(() => {
        pendingRefreshTimers.current = pendingRefreshTimers.current.filter(id => id !== timer);
        updateUI();
      }, delay);
      pendingRefreshTimers.current.push(timer);
    });
  }, [updateUI]);

  const handleRemove = useCallback(async (symbol: string) => {
    if (stockService.usesSubscriberUniverse()) {
      return;
    }

    await stockService.removeSymbol(symbol);
    // 清理该 symbol 的信号历史，防止 prevSignals Map 无限增长
    prevSignals.current.delete(symbol);
    setWatchlistItems(stockService.getWatchlist());
    updateUI();
  }, [updateUI]);

  return {
    initialized,
    stocks,
    watchlistItems,
    refreshKey,
    subscriberUniverseActive,
    updateUI,
    handleAdd,
    handleRemove,
  };
}
