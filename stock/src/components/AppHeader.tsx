import React from 'react';
import { Layout, Typography, Tooltip, Button, Badge } from 'antd';
import { BellOutlined, PlusOutlined, WifiOutlined, DisconnectOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { autoTradeService } from '../services/autoTradeService';
import { useI18n } from '../i18n';
import { PluginSelector }   from './PluginSelector';
import { DataSource }       from '../types';

const { Header } = Layout;
const { Title, Text } = Typography;

interface Props {
  currentTime:   Date;
  stocks:        { source: DataSource }[];
  unreadCount:   number;
  selectedStock: string;
  allowEditing:  boolean;
  onAddClick:    () => void;
  onAlertClick:  () => void;
  onRefresh:     () => void;
}

export const AppHeader: React.FC<Props> = ({
  currentTime, stocks, unreadCount, selectedStock,
  allowEditing,
  onAddClick, onAlertClick, onRefresh,
}) => {
  const atCfg    = autoTradeService.getConfig();
  const atActive = atCfg.enabled && Object.values(atCfg.symbolsEnabled).some(Boolean);
  const atCount  = Object.values(atCfg.symbolsEnabled).filter(Boolean).length;
  const isLive   = stocks.some(s => s.source === 'real');
  const focusLabel = selectedStock ? `聚焦 ${selectedStock}` : '尚未選擇標的';
  const { locale } = useI18n();

  return (
    <Header className="header">
      <div className="header-left">
        <div className="header-logo">
          <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="10" fill="url(#atlasGradient)" />
            <path d="M7.5 22.5L12 17L16 19.5L21 10L24.5 14.5" stroke="white" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M7 10.5H14.5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.3" strokeLinecap="round" />
            <defs>
              <linearGradient id="atlasGradient" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
                <stop stopColor="#5CA8FF" />
                <stop offset="1" stopColor="#FF8A4C" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <div className="header-brand">
          <Title level={5} className="header-title">Signal Atlas</Title>
          <Text className="header-subtitle">市场雷达 / 复核编排 / 执行总控台</Text>
        </div>
      </div>

      <div className="header-center">
        <Text className="time-display">
          {currentTime.toLocaleString(locale, {
            timeZone: 'America/Edmonton',
            month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hour12: false,
          })}
        </Text>
        <Tooltip title={isLive ? '目前已連線到即時市場資料' : '目前使用模擬市場資料'}>
          <span className={`header-status-pill ${isLive ? 'live' : 'delayed'}`}>
            {isLive ? <WifiOutlined/> : <DisconnectOutlined/>}
            {isLive ? '即時行情' : '模擬資料'}
          </span>
        </Tooltip>
        <span className="header-focus-pill">{focusLabel}</span>
      </div>

      <div className="header-right">
        <div className="header-actions-shell">
        <PluginSelector currentSymbol={selectedStock} onSwitch={onRefresh}/>
        <Tooltip title={atActive ? `已對 ${atCount} 個標的啟用自動交易` : '自動交易目前已暫停'}>
          <Button
            size="small"
            onClick={() => { autoTradeService.setEnabled(!atCfg.enabled); onRefresh(); }}
            className={atActive ? 'auto-trade-active' : ''}
            style={{
              fontSize: 11,
              height: 22,
              paddingBlock: 0,
              paddingInline: 8,
              background: atActive ? 'var(--accent-wash)' : 'var(--header-action-bg)',
              borderColor: atActive ? 'rgba(var(--accent-rgb), 0.32)' : 'rgba(56, 189, 248, 0.12)',
              color: atActive ? 'var(--accent)' : 'var(--text-secondary)',
            }}
            icon={<ThunderboltOutlined style={{ fontSize: 12, color: atActive ? 'var(--accent)' : 'var(--text-secondary)' }} />}
          >
            {atActive ? `自動 ${atCount}` : '自動交易'}
          </Button>
        </Tooltip>

        <Tooltip title={allowEditing ? '搜尋並加入資產' : '目前顯示訂閱端同步股票池，請在訂閱端管理標的'}>
          <Button icon={<PlusOutlined/>} size="small" onClick={onAddClick} disabled={!allowEditing}>新增資產</Button>
        </Tooltip>

        <Badge count={unreadCount} size="small" offset={[-2, 2]}>
          <Button type="text" icon={<BellOutlined style={{ fontSize: 18 }}/>}
            className={`alert-button${unreadCount > 0 ? ' alert-badge-bounce' : ''}`}
            onClick={onAlertClick}/>
        </Badge>
        </div>
      </div>
    </Header>
  );
};
