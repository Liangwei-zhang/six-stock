import React, { useEffect, useRef, useMemo } from 'react';
import { Typography, Tag, Tooltip, Button } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { autoTradeService } from '../services/autoTradeService';
import { assetTypeColor } from '../services/searchService';
import { stockService } from '../services/stockService';
import { StockData, SignalResult, WatchlistItem, DataSource } from '../types';
import { getDesktopAssetTypeLabel } from '../utils/desktopLabels';

const { Text } = Typography;

interface StockRow {
  stock:  StockData;
  buy?:   SignalResult;
  sell?:  SignalResult;
  source: DataSource;
}

interface Props {
  stocks:         StockRow[];
  watchlistItems: WatchlistItem[];
  selectedStock:  string;
  allowEditing:   boolean;
  onSelect:       (symbol: string) => void;
  onRemove:       (symbol: string, e: React.MouseEvent) => void;
  onAddClick:     () => void;
}

const fmtPrice = (p: number) =>
  p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p >= 0.01 ? p.toFixed(6) : p.toFixed(8);

/** Draws a mini sparkline on a canvas element */
const Sparkline: React.FC<{ symbol: string }> = ({ symbol }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const prices = useMemo(() => {
    const history = stockService.getStockHistory(symbol);
    return history.slice(-20).map(d => d.close ?? d.price);
  }, [symbol]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || prices.length < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const range = max - min || 1;
    const isUp = prices[prices.length - 1] >= prices[0];

    ctx.beginPath();
    ctx.strokeStyle = isUp ? '#4ade80' : '#f85149';
    ctx.lineWidth   = 1.2;
    prices.forEach((p, i) => {
      const x = (i / (prices.length - 1)) * w;
      const y = h - ((p - min) / range) * (h - 2) - 1;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [prices]);

  if (prices.length < 2) return null;
  return <canvas ref={canvasRef} width={60} height={20} className="wi-sparkline" />;
};

/** Watchlist item with price flash animation */
const WatchlistItemRow: React.FC<{
  stockRow: StockRow;
  selectedStock: string;
  allowEditing: boolean;
  watchlistItem: WatchlistItem | null;
  onSelect: (symbol: string) => void;
  onRemove: (symbol: string, e: React.MouseEvent) => void;
}> = ({ stockRow: { stock: s, buy, sell, source }, selectedStock, allowEditing, watchlistItem, onSelect, onRemove }) => {
  const prevPriceRef = useRef(s.price);
  const priceRef     = useRef<HTMLSpanElement>(null);
  const atCfg        = autoTradeService.getConfig();
  const symOn        = atCfg.symbolsEnabled[s.symbol] ?? false;
  const active       = atCfg.enabled && symOn;
  const live         = source === 'real';
  const movementWidth = Math.max(8, Math.min(Math.abs(s.changePercent) * 7, 100));

  useEffect(() => {
    const el = priceRef.current;
    if (!el || s.price === prevPriceRef.current) return;
    const cls = s.price > prevPriceRef.current ? 'flash-up' : 'flash-down';
    el.classList.remove('flash-up', 'flash-down');
    void el.offsetWidth; // reflow to restart animation
    el.classList.add(cls);
    const t = setTimeout(() => el.classList.remove(cls), 500);
    prevPriceRef.current = s.price;
    return () => clearTimeout(t);
  }, [s.price]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(s.symbol);
    }
  };

  return (
    <div
      key={s.symbol}
      className={`watchlist-item ${selectedStock === s.symbol ? 'active' : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={selectedStock === s.symbol}
      onClick={() => onSelect(s.symbol)}
      onKeyDown={handleKeyDown}
    >
      <div className="wi-top">
        <span className="wi-symbol-group">
          <span className={`wi-source-dot ${live ? 'live' : 'sim'}`}/>
          <span className="wi-symbol">{s.symbol}</span>
        </span>
        <span ref={priceRef} className="wi-price">${fmtPrice(s.price)}</span>
      </div>
      <div className="wi-bottom">
        <span className="wi-name">{s.name}</span>
        <span className={`wi-change ${s.changePercent >= 0 ? 'pos' : 'neg'}`}>
          {s.changePercent >= 0 ? '+' : ''}{s.changePercent.toFixed(2)}%
        </span>
      </div>
      <div className="wi-caption-row">
        {watchlistItem ? (
          <Tag color={assetTypeColor(watchlistItem.assetType)} style={{ margin: 0, fontSize: 9, lineHeight: '16px' }}>
            {getDesktopAssetTypeLabel(watchlistItem.assetType)}
          </Tag>
        ) : null}
        <span className="wi-source-label">{live ? 'Live feed' : source === 'database' ? 'Cache mirror' : 'Simulated'}</span>
      </div>
      <Sparkline symbol={s.symbol} />
      <div className="wi-heatbar">
        <span className={s.changePercent >= 0 ? 'pos' : 'neg'} style={{ width: `${movementWidth}%` }} />
      </div>
      <div className="wi-signals">
        {buy?.signal && (
          <Tag color={buy.level === 'high' ? 'green' : 'lime'}
            style={{ margin: 0, fontSize: 9, padding: '0 4px', lineHeight: '16px' }}>
            買 {buy.score}
          </Tag>
        )}
        {sell?.signal && (
          <Tag color={sell.level === 'high' ? 'red' : 'volcano'}
            style={{ margin: 0, fontSize: 9, padding: '0 4px', lineHeight: '16px' }}>
            賣 {sell.score}
          </Tag>
        )}
        {active && <span className="wi-at-badge">⚡</span>}
        {allowEditing ? (
          <Tooltip title="移除標的">
            <button
              type="button"
              className="watchlist-remove"
              aria-label={`移除 ${s.symbol}`}
              onClick={e => onRemove(s.symbol, e)}
            >
              ✕
            </button>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
};

export const WatchlistSidebar: React.FC<Props> = ({
  stocks, watchlistItems, selectedStock, allowEditing, onSelect, onRemove, onAddClick,
}) => {
  const atCfg = autoTradeService.getConfig();
  const risingCount = stocks.filter(row => row.stock.changePercent >= 0).length;
  const fallingCount = stocks.length - risingCount;
  const liveCount = stocks.filter(row => row.source === 'real').length;
  const monitoringCount = atCfg.enabled
    ? watchlistItems.filter(item => atCfg.symbolsEnabled[item.symbol]).length
    : 0;
  const selectedRow = stocks.find(row => row.stock.symbol === selectedStock) ?? null;
  const selectedWatchlistItem = watchlistItems.find(item => item.symbol === selectedStock) ?? null;
  const leadMover = [...stocks].sort((left, right) => Math.abs(right.stock.changePercent) - Math.abs(left.stock.changePercent))[0] ?? null;

  return (
    <div className="watchlist-sidebar">
      <div className="sidebar-header">
        <div>
          <Text className="sidebar-header-title">
            自選股 {stocks.length > 0 && `· ${stocks.length}`}
          </Text>
          <div className="sidebar-header-subtitle">集中查看價格節奏、訊號與自動監控狀態</div>
        </div>
        <Button
          className="sidebar-add-button"
          type="text" size="small" icon={<PlusOutlined/>}
          onClick={onAddClick}
          disabled={!allowEditing}
          style={{ padding: 0 }}
        />
      </div>

      <div className="sidebar-focus-card">
        <div className="sidebar-focus-card__header">
          <div>
            <div className="sidebar-focus-card__eyebrow">Focus ticker</div>
            <div className="sidebar-focus-card__symbol">{selectedRow?.stock.symbol ?? '—'}</div>
          </div>
          <span className={`sidebar-focus-card__pill ${selectedRow?.source === 'real' ? 'is-live' : 'is-sim'}`}>
            {selectedRow?.source === 'real' ? 'Live' : selectedRow ? 'Buffered' : 'Waiting'}
          </span>
        </div>

        <div className="sidebar-focus-card__price-row">
          <span className="sidebar-focus-card__price">
            {selectedRow ? `$${fmtPrice(selectedRow.stock.price)}` : '尚未選取'}
          </span>
          {selectedRow ? (
            <span className={`sidebar-focus-card__change ${selectedRow.stock.changePercent >= 0 ? 'pos' : 'neg'}`}>
              {selectedRow.stock.changePercent >= 0 ? '+' : ''}
              {selectedRow.stock.changePercent.toFixed(2)}%
            </span>
          ) : null}
        </div>

        <div className="sidebar-focus-card__meta">
          {selectedRow?.stock.name ?? '從下方清單選擇一檔資產，即可把這裡切成目前觀測焦點。'}
        </div>

        <div className="sidebar-focus-card__rail">
          <span>{selectedWatchlistItem ? getDesktopAssetTypeLabel(selectedWatchlistItem.assetType) : 'Asset class'}</span>
          <span>{leadMover ? `最大波動 ${leadMover.stock.symbol}` : '等待市場資料'}</span>
        </div>
      </div>

      <div className="sidebar-overview">
        <div className="sidebar-overview-card">
          <span className="sidebar-overview-value">{risingCount}</span>
          <span className="sidebar-overview-label">上漲標的</span>
        </div>
        <div className="sidebar-overview-card">
          <span className="sidebar-overview-value">{monitoringCount}</span>
          <span className="sidebar-overview-label">自動監控</span>
        </div>
        <div className="sidebar-overview-card">
          <span className="sidebar-overview-value">{liveCount}</span>
          <span className="sidebar-overview-label">實時來源</span>
        </div>
      </div>

      <div className="sidebar-status-strip">
        <span>上漲 {risingCount}</span>
        <span>下跌 {fallingCount}</span>
        <span>主波動 {leadMover?.stock.symbol ?? '—'}</span>
      </div>

      <div className="watchlist-items">
        {stocks.length === 0 ? (
          <div className="watchlist-empty">
            <div className="watchlist-empty-icon">📋</div>
            <div className="watchlist-empty-title">建立第一批觀察名單</div>
            <div className="watchlist-empty-subtitle">新增股票後，左側會即時顯示漲跌、火花線與信號強度。</div>
            <Button type="primary" size="small" onClick={onAddClick}>新增第一個資產</Button>
          </div>
        ) : stocks.map(row => (
          <WatchlistItemRow
            key={row.stock.symbol}
            stockRow={row}
            selectedStock={selectedStock}
            allowEditing={allowEditing}
            watchlistItem={watchlistItems.find(item => item.symbol === row.stock.symbol) ?? null}
            onSelect={onSelect}
            onRemove={onRemove}
          />
        ))}
      </div>
    </div>
  );
};

