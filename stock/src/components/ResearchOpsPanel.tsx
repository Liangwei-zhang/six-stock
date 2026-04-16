import React from 'react';
import { Button, Card, Empty, Tag, Typography } from 'antd';
import {
  FactorSnapshotSummary,
  IntegrationProjectStatusSummary,
  IntegrationStatusSnapshotSummary,
  PaperAccountSummary,
  PaperFillSummary,
  StrategyPromotionSummary,
} from '../types';

const { Text } = Typography;

function formatMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  return `${(value * 100).toFixed(1)}%`;
}

function formatScore(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  return value.toFixed(2);
}

function compactTime(value?: string | null): string {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function statusColor(status: string): string {
  switch (status) {
    case 'healthy':
      return 'green';
    case 'paper':
      return 'cyan';
    case 'idle':
      return 'gold';
    case 'disabled':
      return 'default';
    case 'degraded':
    default:
      return 'volcano';
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'healthy':
      return '正常';
    case 'paper':
      return 'Paper';
    case 'idle':
      return '待激活';
    case 'disabled':
      return '未启用';
    case 'degraded':
      return '降级';
    default:
      return status;
  }
}

interface Props {
  selectedStock: string;
  factorSnapshot: FactorSnapshotSummary | null;
  paperAccount: PaperAccountSummary | null;
  paperFills: PaperFillSummary[];
  promotions: StrategyPromotionSummary[];
  integrationStatus: IntegrationStatusSnapshotSummary | null;
  loading: boolean;
  onRefresh: () => void;
}

export const ResearchOpsPanel: React.FC<Props> = ({
  selectedStock,
  factorSnapshot,
  paperAccount,
  paperFills,
  promotions,
  integrationStatus,
  loading,
  onRefresh,
}) => {
  const topFeatures = Object.entries(factorSnapshot?.features ?? {})
    .sort((left, right) => Math.abs(right[1]) - Math.abs(left[1]))
    .slice(0, 4);
  const projectRows = integrationStatus?.projects ?? [];

  return (
    <div className="research-ops-grid">
      <Card
        className="research-ops-card"
        title="七项目联动状态"
        extra={<Button size="small" loading={loading} onClick={onRefresh}>刷新</Button>}
      >
        {projectRows.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未获取到联动状态" />
        ) : (
          <div className="research-ops-list">
            {projectRows.map((item: IntegrationProjectStatusSummary) => (
              <div key={item.key} className="research-ops-item">
                <div className="research-ops-item__header">
                  <Text strong className="research-ops-item__title">{item.label}</Text>
                  <Tag color={statusColor(item.status)} style={{ margin: 0 }}>{statusLabel(item.status)}</Tag>
                  <Tag color="blue" style={{ margin: 0 }}>{item.mode}</Tag>
                </div>
                <Text className="research-ops-note">{item.role}</Text>
                <Text className="research-ops-item__detail">{item.detail}</Text>
                <div className="research-ops-item__meta">
                  <span>配置 {item.configured ? '已接入' : '未接入'}</span>
                  <span>更新时间 {compactTime(item.updated_at)}</span>
                  {item.endpoint ? <span>{item.endpoint}</span> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        className="research-ops-card"
        title="vnpy.alpha 因子快照"
        extra={<Button size="small" loading={loading} onClick={onRefresh}>刷新</Button>}
      >
        {!selectedStock ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="先選一個標的" />
        ) : !factorSnapshot ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${selectedStock} 尚未有 factor snapshot`} />
        ) : (
          <div className="research-ops-list">
            <div className="research-ops-item__header">
              <Tag color="geekblue" style={{ margin: 0 }}>{factorSnapshot.symbol}</Tag>
              <Tag color="cyan" style={{ margin: 0 }}>{factorSnapshot.source}</Tag>
              {factorSnapshot.model_name ? <Tag style={{ margin: 0 }}>{factorSnapshot.model_name}</Tag> : null}
            </div>
            <div className="research-ops-metric-grid">
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">分数</div>
                <div className="research-ops-metric__value">{formatScore(factorSnapshot.score)}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">分位</div>
                <div className="research-ops-metric__value">{formatPercent(factorSnapshot.rank_pct)}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">As Of</div>
                <div className="research-ops-metric__value">{factorSnapshot.as_of_date ?? '--'}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">更新时间</div>
                <div className="research-ops-metric__value">{compactTime(factorSnapshot.updated_at)}</div>
              </div>
            </div>
            {topFeatures.length > 0 ? (
              <div className="research-ops-feature-row">
                {topFeatures.map(([name, value]) => (
                  <Tag key={name} color={value >= 0 ? 'green' : 'volcano'} style={{ margin: 0 }}>
                    {name} {value.toFixed(3)}
                  </Tag>
                ))}
              </div>
            ) : null}
            {factorSnapshot.notes ? <Text className="research-ops-note">{factorSnapshot.notes}</Text> : null}
          </div>
        )}
      </Card>

      <Card className="research-ops-card" title="Vibe-Trading Promotion Gate">
        {promotions.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="目前沒有已提升的策略提案" />
        ) : (
          <div className="research-ops-list">
            {promotions.slice(0, 4).map(item => (
              <div key={`${item.strategy_name}-${item.rank}-${item.timeframe}`} className="research-ops-item">
                <div className="research-ops-item__header">
                  <Text strong className="research-ops-item__title">{item.strategy_name}</Text>
                  <Tag color="purple" style={{ margin: 0 }}>Rank #{item.rank ?? '--'}</Tag>
                  <Tag color="gold" style={{ margin: 0 }}>{item.timeframe}</Tag>
                </div>
                <div className="research-ops-item__meta">
                  <span>Score {formatScore(item.score)}</span>
                  <span>Degrade {typeof item.degradation === 'number' ? item.degradation.toFixed(1) : '--'}</span>
                  <span>覆盖 {item.symbols_covered ?? 0}</span>
                </div>
                {item.evidence?.top_symbols?.length ? (
                  <div className="research-ops-feature-row">
                    {item.evidence.top_symbols.slice(0, 4).map(symbol => (
                      <Tag key={symbol} color="geekblue" style={{ margin: 0 }}>{symbol}</Tag>
                    ))}
                  </div>
                ) : null}
                {item.evidence?.thesis ? <Text className="research-ops-note">{item.evidence.thesis}</Text> : null}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="research-ops-card" title="vnpy 执行 / Paper Account">
        {!paperAccount ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="paper account 尚未初始化" />
        ) : (
          <div className="research-ops-list">
            <div className="research-ops-item__header">
              <Tag color={paperAccount.mode === 'paper' ? 'green' : 'blue'} style={{ margin: 0 }}>
                {paperAccount.mode}
              </Tag>
              <Tag style={{ margin: 0 }}>{paperAccount.account_id}</Tag>
              {paperAccount.last_execution_at ? (
                <Tag color="cyan" style={{ margin: 0 }}>最近成交 {compactTime(paperAccount.last_execution_at)}</Tag>
              ) : null}
            </div>
            <div className="research-ops-metric-grid">
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">权益</div>
                <div className="research-ops-metric__value">{formatMoney(paperAccount.equity)}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">现金</div>
                <div className="research-ops-metric__value">{formatMoney(paperAccount.cash)}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">持仓价值</div>
                <div className="research-ops-metric__value">{formatMoney(paperAccount.positions_value)}</div>
              </div>
              <div className="research-ops-metric">
                <div className="research-ops-metric__label">已实现盈亏</div>
                <div className="research-ops-metric__value">{formatMoney(paperAccount.realized_pnl)}</div>
              </div>
            </div>
            <div className="research-ops-item__meta">
              <span>持仓 {paperAccount.positions.length}</span>
              <span>成交 {paperAccount.fills_count}</span>
            </div>
            {paperFills.length > 0 ? (
              <div className="research-ops-list">
                {paperFills.slice(0, 4).map(fill => (
                  <div key={fill.execution_id} className="research-ops-item research-ops-item--fill">
                    <div className="research-ops-item__header">
                      <Tag color={fill.side === 'buy' ? 'green' : 'volcano'} style={{ margin: 0 }}>
                        {fill.side.toUpperCase()}
                      </Tag>
                      <Text strong className="research-ops-item__title">{fill.symbol}</Text>
                    </div>
                    <div className="research-ops-item__meta">
                      <span>{compactTime(fill.occurred_at)}</span>
                      <span>{formatMoney(fill.amount)}</span>
                      <span>{formatMoney(fill.realized_pnl)}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
};
