import React, { useState } from 'react';
import { App as AntApp, Typography, Card, Tag, Badge, Button, Space, Modal, Input } from 'antd';
import { CloseOutlined, CheckOutlined, DeleteOutlined } from '@ant-design/icons';
import { alertService } from '../services/alertService';
import {
  getTradingAgentsFeedbackFromServer,
  submitTradingAgentsFeedbackToServer,
} from '../services/serverBridge';
import {
  Alert,
  AlertDecisionSummary,
  ExpertSignalsSummary,
  TradingAgentsFeedbackType,
  TradingAgentsReviewFeedbackSummary,
  TradingAgentsRequestSummary,
  TradingAgentsReviewSummary,
} from '../types';

const { Text, Paragraph } = Typography;

function fmtRelative(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分鐘前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小時前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

const TYPE_ICON: Record<string, string> = { buy: '🟢', sell: '🔴', top: '🔺', bottom: '🔻' };
const TYPE_LABEL: Record<string, string> = { buy: '買入', sell: '賣出', top: '頂部', bottom: '底部' };
const LEVEL_LABEL: Record<string, string> = {
  L1: 'L1 立即發佈',
  L2: 'L2 重點觀察',
  L3: 'L3 記錄觀察',
  L4: 'L4 等待研報',
  L5: 'L5 抑制',
};
const LEVEL_HINT: Record<string, string> = {
  L1: '高確信號，可直接推送',
  L2: '可發布，但優先級次於 L1',
  L3: '保留記錄，不進推送鏈',
  L4: '等待 TradingAgents 復核',
  L5: '低質量或被 gate 抑制',
};
const LEVEL_COLOR: Record<string, string> = {
  L1: 'red',
  L2: 'orange',
  L3: 'gold',
  L4: 'blue',
  L5: 'default',
};
const SOURCE_LABELS: Record<string, string> = {
  model_forecast: 'Projection',
  kronos_signal: 'Kronos',
  fingpt_signal: 'FinGPT',
  factor_snapshot: 'Factor',
  tradingagents_review: 'TradingAgents',
};
const REVIEW_ACTION_LABELS: Record<string, string> = {
  buy: '買入',
  add: '加倉',
  sell: '賣出',
  reduce: '減倉',
  hold: '觀望',
  no_action: '暫不動作',
};
const REVIEW_STATUS_LABELS: Record<string, string> = {
  pending: '排隊中',
  queued: '排隊中',
  submitted: '已提交',
  running: '執行中',
  completed: '已完成',
  succeeded: '已完成',
  failed: '失敗',
  timeout: '超時',
};
const FEEDBACK_LABELS: Record<TradingAgentsFeedbackType, string> = {
  follow: '跟進',
  watch: '觀察',
  ignore: '忽略',
};
const FEEDBACK_COLOR: Record<TradingAgentsFeedbackType, string> = {
  follow: 'green',
  watch: 'gold',
  ignore: 'default',
};
const FEEDBACK_TYPES: TradingAgentsFeedbackType[] = ['follow', 'watch', 'ignore'];

type LevelFilter = 'all' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

function normalizeLevel(level: Alert['level']): Exclude<LevelFilter, 'all'> {
  if (level === 'high') return 'L2';
  if (level === 'medium') return 'L3';
  if (level === 'low') return 'L5';
  return level;
}

function formatScore(value?: number | null): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return `${value.toFixed(1)} 分`;
}

function formatPercent(value?: number | null): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return `${(value * 100).toFixed(0)}%`;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function getString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function getNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getStringList(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item).trim()).filter(Boolean);
}

function getAlertDecision(alert: Alert): AlertDecisionSummary | null {
  return alert.analysis?.expert_signals?.meta_gate
    ?? alert.analysis?.expert_signals?.alert_decision
    ?? alert.analysis?.alert_decision
    ?? null;
}

function getExpertSignals(alert: Alert): ExpertSignalsSummary | null {
  return alert.analysis?.expert_signals ?? null;
}

function getTradingAgentsReview(alert: Alert): TradingAgentsReviewSummary | null {
  return getExpertSignals(alert)?.tradingagents_review ?? null;
}

function getTradingAgentsRequest(alert: Alert): TradingAgentsRequestSummary | null {
  return alert.analysis?.tradingagents_request ?? null;
}

function getAvailableSources(
  expertSignals: ExpertSignalsSummary | null,
  alertDecision: AlertDecisionSummary | null,
): string[] {
  const declared = alertDecision?.available_sources ?? [];
  if (declared.length > 0) return declared;
  if (!expertSignals) return [];

  const candidates = [
    ['model_forecast', expertSignals.model_forecast],
    ['kronos_signal', expertSignals.kronos_signal],
    ['fingpt_signal', expertSignals.fingpt_signal],
    ['factor_snapshot', expertSignals.factor_snapshot],
    ['tradingagents_review', expertSignals.tradingagents_review],
  ] as const;

  return candidates
    .filter(([, value]) => value && Object.keys(value).length > 0)
    .map(([key]) => key);
}

function summarizeExpertSignal(label: string, value: Record<string, unknown> | undefined): string | null {
  if (!value) return null;
  const direction = getString(value.direction) ?? getString(value.sentiment);
  const confidence = formatPercent(getNumber(value.confidence) ?? getNumber(value.probability));
  const targetPrice = getNumber(value.target_price);
  const summary = getString(value.summary);
  const parts = [label];
  if (direction) parts.push(direction);
  if (confidence) parts.push(confidence);
  if (typeof targetPrice === 'number') parts.push(`目標 $${targetPrice.toFixed(targetPrice >= 100 ? 2 : 4)}`);
  if (summary) parts.push(summary);
  return parts.join(' · ');
}

function summarizeFactorSnapshot(value: Record<string, unknown> | undefined): string | null {
  if (!value) return null;
  const model = getString(value.model_name);
  const score = getNumber(value.score);
  const rankPct = getNumber(value.rank_pct);
  const notes = getString(value.notes);
  const parts = ['Factor'];
  if (model) parts.push(model);
  if (typeof score === 'number') parts.push(`Score ${score.toFixed(2)}`);
  if (typeof rankPct === 'number') parts.push(`Rank ${(rankPct * 100).toFixed(0)}%`);
  if (notes) parts.push(notes);
  return parts.length > 1 ? parts.join(' · ') : null;
}

function reportPreview(review: TradingAgentsReviewSummary | null): string | null {
  const raw = getString(review?.report_markdown);
  if (!raw) return null;
  return raw.split('\n').slice(0, 8).join('\n');
}

function shortId(value?: string | null): string | null {
  const normalized = getString(value ?? null);
  if (!normalized) return null;
  if (normalized.length <= 24) return normalized;
  return `${normalized.slice(0, 10)}...${normalized.slice(-6)}`;
}

function formatSubmittedAt(value?: string | null): string | null {
  const normalized = getString(value ?? null);
  if (!normalized) return null;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return normalized;
  return parsed.toLocaleString();
}

interface Props {
  alerts: Alert[];
  unreadCount: number;
  onClose: () => void;
}

export const AlertPanel: React.FC<Props> = ({ alerts, unreadCount, onClose }) => {
  const { message } = AntApp.useApp();
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);
  const [reportViewerAlertId, setReportViewerAlertId] = useState<string | null>(null);
  const [feedbackByReviewId, setFeedbackByReviewId] = useState<Record<string, TradingAgentsReviewFeedbackSummary[]>>({});
  const [feedbackLoadingByReviewId, setFeedbackLoadingByReviewId] = useState<Record<string, boolean>>({});
  const [feedbackNotesByReviewId, setFeedbackNotesByReviewId] = useState<Record<string, string>>({});
  const [submittingFeedbackKey, setSubmittingFeedbackKey] = useState<string | null>(null);

  const visible = levelFilter === 'all'
    ? alerts
    : alerts.filter(a => normalizeLevel(a.level) === levelFilter);
  const reportViewerAlert = reportViewerAlertId
    ? alerts.find(item => item.id === reportViewerAlertId) ?? null
    : null;
  const reportViewerReview = reportViewerAlert ? getTradingAgentsReview(reportViewerAlert) : null;
  const reportViewerReviewId = getString(reportViewerReview?.review_id);
  const reportViewerFeedback = reportViewerReviewId ? feedbackByReviewId[reportViewerReviewId] ?? [] : [];
  const reportViewerLatestFeedback = reportViewerFeedback[0] ?? null;
  const reportViewerNotes = reportViewerReviewId ? feedbackNotesByReviewId[reportViewerReviewId] ?? '' : '';

  const ensureFeedbackLoaded = async (reviewId: string): Promise<void> => {
    const normalizedReviewId = reviewId.trim();
    if (!normalizedReviewId || feedbackLoadingByReviewId[normalizedReviewId] || feedbackByReviewId[normalizedReviewId]) {
      return;
    }

    setFeedbackLoadingByReviewId(current => ({ ...current, [normalizedReviewId]: true }));
    const items = await getTradingAgentsFeedbackFromServer(normalizedReviewId);
    setFeedbackByReviewId(current => (
      current[normalizedReviewId] ? current : { ...current, [normalizedReviewId]: items }
    ));
    setFeedbackLoadingByReviewId(current => {
      const next = { ...current };
      delete next[normalizedReviewId];
      return next;
    });
  };

  const openReportViewer = (alert: Alert, review: TradingAgentsReviewSummary | null, event?: React.MouseEvent): void => {
    event?.stopPropagation();
    setReportViewerAlertId(alert.id);
    const reviewId = getString(review?.review_id);
    if (reviewId) {
      void ensureFeedbackLoaded(reviewId);
    }
  };

  const handleToggleExpanded = (
    alert: Alert,
    review: TradingAgentsReviewSummary | null,
    event: React.MouseEvent,
  ): void => {
    event.stopPropagation();
    const nextExpanded = expandedAlertId === alert.id ? null : alert.id;
    setExpandedAlertId(nextExpanded);
    const reviewId = getString(review?.review_id);
    if (nextExpanded === alert.id && reviewId) {
      void ensureFeedbackLoaded(reviewId);
    }
  };

  const submitFeedback = async (
    feedbackType: TradingAgentsFeedbackType,
    alert: Alert,
    review: TradingAgentsReviewSummary | null,
    event?: React.MouseEvent,
  ): Promise<void> => {
    event?.stopPropagation();
    const reviewId = getString(review?.review_id);
    if (!reviewId) {
      message.error('TradingAgents review_id 缺失，无法提交反馈。');
      return;
    }

    const submissionKey = `${reviewId}:${feedbackType}`;
    setSubmittingFeedbackKey(submissionKey);
    const notes = (feedbackNotesByReviewId[reviewId] ?? '').trim();
    const saved = await submitTradingAgentsFeedbackToServer(reviewId, {
      signal_id: alert.id,
      symbol: alert.symbol,
      feedback_type: feedbackType,
      helpful: feedbackType !== 'ignore',
      notes: notes || undefined,
      source: 'stock.desktop',
    });
    setSubmittingFeedbackKey(current => current === submissionKey ? null : current);

    if (!saved) {
      message.error('提交研报反馈失败，请稍后再试。');
      return;
    }

    setFeedbackByReviewId(current => ({
      ...current,
      [reviewId]: [saved, ...(current[reviewId] ?? []).filter(item => item.feedback_id !== saved.feedback_id)],
    }));
    setFeedbackNotesByReviewId(current => ({ ...current, [reviewId]: '' }));
    message.success(`已记录为“${FEEDBACK_LABELS[feedbackType]}”`);
  };

  return (
    <div className="alert-overlay" onClick={onClose}>
      <div className="alert-panel alert-panel-enter" onClick={e => e.stopPropagation()}>
        <div className="alert-header">
          <Text strong style={{ color: '#183024' }}>
            通知提醒
            {unreadCount > 0 && <Badge count={unreadCount} style={{ marginLeft: 6 }} />}
          </Text>
          <Space>
            <Button
              type="text"
              size="small"
              icon={<CheckOutlined />}
              onClick={() => alertService.markAllAsRead()}
            >
              全部標為已讀
            </Button>
            <Button
              type="text"
              size="small"
              icon={<DeleteOutlined />}
              onClick={() => alertService.clearAlerts()}
            >
              清空
            </Button>
            <Button type="text" size="small" icon={<CloseOutlined />} onClick={onClose} />
          </Space>
        </div>

        <div style={{ display: 'flex', gap: 6, padding: '6px 12px', borderBottom: '1px solid var(--border)' }}>
          {(['all', 'L1', 'L2', 'L3', 'L4', 'L5'] as LevelFilter[]).map(lv => (
            <Button
              key={lv}
              size="small"
              type={levelFilter === lv ? 'primary' : 'text'}
              onClick={() => setLevelFilter(lv)}
              style={{ fontSize: 11, padding: '0 8px' }}
            >
              {lv === 'all' ? '全部' : lv}
            </Button>
          ))}
        </div>

        <div className="alert-list">
          {visible.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-icon">🔔</div>
              <Text style={{ color: '#7b9586', fontSize: 12 }}>目前沒有提醒</Text>
            </div>
          ) : visible.map(alert => {
            const normalizedLevel = normalizeLevel(alert.level);
            const alertDecision = getAlertDecision(alert);
            const expertSignals = getExpertSignals(alert);
            const tradingAgentsReview = getTradingAgentsReview(alert);
            const tradingAgentsRequest = getTradingAgentsRequest(alert);
            const availableSources = getAvailableSources(expertSignals, alertDecision);
            const sourceSummaries = [
              summarizeExpertSignal('Projection', expertSignals?.model_forecast),
              summarizeExpertSignal('Kronos', expertSignals?.kronos_signal),
              summarizeExpertSignal('FinGPT', expertSignals?.fingpt_signal),
              summarizeFactorSnapshot(expertSignals?.factor_snapshot),
            ].filter(Boolean) as string[];
            const preview = reportPreview(tradingAgentsReview);
            const reviewId = getString(tradingAgentsReview?.review_id);
            const feedbackItems = reviewId ? feedbackByReviewId[reviewId] ?? [] : [];
            const feedbackLoading = reviewId ? Boolean(feedbackLoadingByReviewId[reviewId]) : false;
            const latestFeedback = feedbackItems[0] ?? null;
            const expanded = expandedAlertId === alert.id;
            const hasDetails = Boolean(
              alertDecision
              || tradingAgentsRequest
              || tradingAgentsReview
              || sourceSummaries.length > 0
              || availableSources.length > 0,
            );

            return (
              <Card
                key={alert.id}
                className={`alert-item ${alert.read ? 'read' : 'unread'}`}
                onClick={() => alertService.markAsRead(alert.id)}
              >
                <div className="alert-header-row">
                  <span>{TYPE_ICON[alert.type]}</span>
                  <span className="alert-symbol">{alert.symbol}</span>
                  <Tag color={LEVEL_COLOR[normalizedLevel]} style={{ margin: 0, fontSize: 10 }}>
                    {LEVEL_LABEL[normalizedLevel]}
                  </Tag>
                  <span className="alert-time" title={new Date(alert.timestamp).toLocaleString()}>
                    {fmtRelative(alert.timestamp)}
                  </span>
                </div>

                <div className="alert-type">
                  {TYPE_LABEL[alert.type]}信號
                  · ${alert.price.toFixed(alert.price >= 100 ? 2 : 4)} · {alert.score} 分
                </div>

                <div style={{ color: '#688374', fontSize: 11, marginBottom: 4 }}>
                  {LEVEL_HINT[normalizedLevel]}
                </div>

                {(alert.strategyWindow || alert.marketRegime || alert.source) && (
                  <div style={{ color: '#7b9586', fontSize: 10, marginBottom: 4 }}>
                    {[alert.strategyWindow, alert.marketRegime, alert.source].filter(Boolean).join(' · ')}
                  </div>
                )}

                {(alert.takeProfit || alert.stopLoss) && (() => {
                  const isLong = alert.type === 'buy' || alert.type === 'bottom';
                  const upperVal = isLong ? alert.takeProfit : alert.stopLoss;
                  const lowerVal = isLong ? alert.stopLoss : alert.takeProfit;
                  const upperLabel = isLong ? '目標' : '風險';
                  const lowerLabel = isLong ? '停損' : '目標';
                  const fmt = (v: number) => `$${v.toFixed(v >= 100 ? 2 : 4)}`;
                  return (
                    <div style={{ display: 'flex', gap: 8, margin: '3px 0', fontSize: 11, flexWrap: 'wrap' }}>
                      {upperVal != null && upperVal > 0 && (
                        <span style={{ color: '#3fb950', fontWeight: 600 }}>
                          {upperLabel} {fmt(upperVal)}
                        </span>
                      )}
                      {lowerVal != null && lowerVal > 0 && (
                        <span style={{ color: '#f85149', fontWeight: 600 }}>
                          {lowerLabel} {fmt(lowerVal)}
                        </span>
                      )}
                      {alert.takeProfit && alert.stopLoss && (
                        <span style={{ color: '#7b9586', fontSize: 10 }}>
                          R:R {(Math.abs(alert.takeProfit - alert.price) / Math.abs(alert.stopLoss - alert.price)).toFixed(1)}:1
                        </span>
                      )}
                    </div>
                  );
                })()}

                <div className="alert-reasons">
                  {alert.reasons.slice(0, 3).map((r, i) =>
                    <span key={i} className="reason-tag ant-tag">{r}</span>
                  )}
                </div>

                {(alert.publishAllowed === false || alert.escalateAllowed) && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    {alert.publishAllowed === false && (
                      <Tag color="default" style={{ margin: 0, fontSize: 10 }}>未進發佈鏈</Tag>
                    )}
                    {alert.escalateAllowed && (
                      <Tag color="blue" style={{ margin: 0, fontSize: 10 }}>已進復核鏈</Tag>
                    )}
                  </div>
                )}

                {hasDetails && (
                  <div style={{ marginTop: 8 }}>
                    <Button
                      type="text"
                      size="small"
                      style={{ padding: 0, height: 'auto', fontSize: 11, color: '#1d5f4b' }}
                      onClick={event => handleToggleExpanded(alert, tradingAgentsReview, event)}
                    >
                      {expanded ? '收起解释层' : '查看解释层'}
                    </Button>
                  </div>
                )}

                {expanded && (
                  <div
                    style={{
                      marginTop: 8,
                      paddingTop: 8,
                      borderTop: '1px solid rgba(24, 48, 36, 0.08)',
                      display: 'grid',
                      gap: 8,
                    }}
                  >
                    {alertDecision && (
                      <div
                        style={{
                          background: '#f6fbf8',
                          borderRadius: 10,
                          padding: '8px 10px',
                          display: 'grid',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <Text strong style={{ color: '#183024', fontSize: 12 }}>MetaGate</Text>
                          {alertDecision.decision_level && (
                            <Tag color={LEVEL_COLOR[alertDecision.decision_level]} style={{ margin: 0, fontSize: 10 }}>
                              {LEVEL_LABEL[alertDecision.decision_level]}
                            </Tag>
                          )}
                          {alertDecision.degraded && (
                            <Tag color="gold" style={{ margin: 0, fontSize: 10 }}>Degraded</Tag>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', color: '#507060', fontSize: 11 }}>
                          {formatScore(alertDecision.composite_score) && (
                            <span>Composite {formatScore(alertDecision.composite_score)}</span>
                          )}
                          {formatScore(alertDecision.disagreement_score) && (
                            <span>分歧 {formatScore(alertDecision.disagreement_score)}</span>
                          )}
                          {formatPercent(alertDecision.calibrated_prob) && (
                            <span>校准概率 {formatPercent(alertDecision.calibrated_prob)}</span>
                          )}
                        </div>
                        {availableSources.length > 0 && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {availableSources.map(source => (
                              <Tag key={source} color="geekblue" style={{ margin: 0, fontSize: 10 }}>
                                {SOURCE_LABELS[source] ?? source}
                              </Tag>
                            ))}
                          </div>
                        )}
                        {getStringList(alertDecision.deferred_reasons).length > 0 && (
                          <Text style={{ color: '#688374', fontSize: 11 }}>
                            Deferred: {getStringList(alertDecision.deferred_reasons).join(' · ')}
                          </Text>
                        )}
                        {getStringList(alertDecision.suppressed_reasons).length > 0 && (
                          <Text style={{ color: '#8f5a3c', fontSize: 11 }}>
                            Suppressed: {getStringList(alertDecision.suppressed_reasons).join(' · ')}
                          </Text>
                        )}
                      </div>
                    )}

                    {sourceSummaries.length > 0 && (
                      <div style={{ display: 'grid', gap: 4 }}>
                        {sourceSummaries.map(summary => (
                          <Text key={summary} style={{ color: '#507060', fontSize: 11 }}>
                            {summary}
                          </Text>
                        ))}
                      </div>
                    )}

                    {tradingAgentsRequest && !tradingAgentsReview && (
                      <div
                        style={{
                          background: '#f8fbff',
                          borderRadius: 10,
                          padding: '8px 10px',
                          display: 'grid',
                          gap: 4,
                        }}
                      >
                        <Text strong style={{ color: '#183024', fontSize: 12 }}>TradingAgents 请求</Text>
                        <Text style={{ color: '#507060', fontSize: 11 }}>
                          {[
                            shortId(tradingAgentsRequest.request_id),
                            shortId(tradingAgentsRequest.job_id),
                            REVIEW_STATUS_LABELS[getString(tradingAgentsRequest.status) ?? ''] ?? getString(tradingAgentsRequest.status),
                          ].filter(Boolean).join(' · ')}
                        </Text>
                      </div>
                    )}

                    {tradingAgentsReview && (
                      <div
                        style={{
                          background: '#f8fbff',
                          borderRadius: 10,
                          padding: '8px 10px',
                          display: 'grid',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <Text strong style={{ color: '#183024', fontSize: 12 }}>TradingAgents 复核</Text>
                          {getString(tradingAgentsReview.final_action) && (
                            <Tag color="blue" style={{ margin: 0, fontSize: 10 }}>
                              {REVIEW_ACTION_LABELS[getString(tradingAgentsReview.final_action) ?? ''] ?? getString(tradingAgentsReview.final_action)}
                            </Tag>
                          )}
                          {formatPercent(tradingAgentsReview.confidence) && (
                            <Tag color="cyan" style={{ margin: 0, fontSize: 10 }}>
                              信心 {formatPercent(tradingAgentsReview.confidence)}
                            </Tag>
                          )}
                          {tradingAgentsReview.gate_adjustment?.action && (
                            <Tag color="purple" style={{ margin: 0, fontSize: 10 }}>
                              {tradingAgentsReview.gate_adjustment.action}
                              {typeof tradingAgentsReview.gate_adjustment.score_delta === 'number'
                                ? ` ${tradingAgentsReview.gate_adjustment.score_delta > 0 ? '+' : ''}${tradingAgentsReview.gate_adjustment.score_delta}`
                                : ''}
                            </Tag>
                          )}
                        </div>

                        {getString(tradingAgentsReview.thesis) && (
                          <Text style={{ color: '#183024', fontSize: 12 }}>
                            {tradingAgentsReview.thesis}
                          </Text>
                        )}

                        {getStringList(tradingAgentsReview.supporting_signals).length > 0 && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {getStringList(tradingAgentsReview.supporting_signals).map(item => (
                              <Tag key={item} color="green" style={{ margin: 0, fontSize: 10 }}>
                                {item}
                              </Tag>
                            ))}
                          </div>
                        )}

                        {getStringList(tradingAgentsReview.key_risks).length > 0 && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {getStringList(tradingAgentsReview.key_risks).map(item => (
                              <Tag key={item} color="volcano" style={{ margin: 0, fontSize: 10 }}>
                                {item}
                              </Tag>
                            ))}
                          </div>
                        )}

                        {(getString(tradingAgentsReview.valuation_view) || getString(tradingAgentsReview.timing_view)) && (
                          <div style={{ display: 'grid', gap: 3 }}>
                            {getString(tradingAgentsReview.valuation_view) && (
                              <Text style={{ color: '#507060', fontSize: 11 }}>
                                估值：{tradingAgentsReview.valuation_view}
                              </Text>
                            )}
                            {getString(tradingAgentsReview.timing_view) && (
                              <Text style={{ color: '#507060', fontSize: 11 }}>
                                时机：{tradingAgentsReview.timing_view}
                              </Text>
                            )}
                          </div>
                        )}

                        {preview && (
                          <pre
                            style={{
                              margin: 0,
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: '#eef4ff',
                              color: '#28465d',
                              fontSize: 11,
                              lineHeight: 1.45,
                              whiteSpace: 'pre-wrap',
                              maxHeight: 160,
                              overflow: 'auto',
                            }}
                          >
                            {preview}
                          </pre>
                        )}

                        {(latestFeedback || feedbackLoading) && (
                          <div
                            style={{
                              background: '#f6fbf8',
                              borderRadius: 8,
                              padding: '8px 10px',
                              display: 'grid',
                              gap: 4,
                            }}
                          >
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              <Text strong style={{ color: '#183024', fontSize: 11 }}>用户反馈</Text>
                              {latestFeedback && (
                                <Tag color={FEEDBACK_COLOR[latestFeedback.feedback_type]} style={{ margin: 0, fontSize: 10 }}>
                                  {FEEDBACK_LABELS[latestFeedback.feedback_type]}
                                </Tag>
                              )}
                              {latestFeedback?.helpful === true && (
                                <Tag color="green" style={{ margin: 0, fontSize: 10 }}>Helpful</Tag>
                              )}
                              {latestFeedback?.helpful === false && (
                                <Tag color="default" style={{ margin: 0, fontSize: 10 }}>Not Helpful</Tag>
                              )}
                            </div>
                            {feedbackLoading && (
                              <Text style={{ color: '#507060', fontSize: 11 }}>正在同步最近反馈…</Text>
                            )}
                            {latestFeedback?.notes && (
                              <Text style={{ color: '#507060', fontSize: 11 }}>
                                {latestFeedback.notes}
                              </Text>
                            )}
                            {formatSubmittedAt(latestFeedback?.submitted_at) && (
                              <Text style={{ color: '#7b9586', fontSize: 10 }}>
                                {formatSubmittedAt(latestFeedback?.submitted_at)}
                              </Text>
                            )}
                          </div>
                        )}

                        {reviewId && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <Button
                              size="small"
                              onClick={event => openReportViewer(alert, tradingAgentsReview, event)}
                            >
                              查看完整研报
                            </Button>
                            {FEEDBACK_TYPES.map(feedbackType => (
                              <Button
                                key={feedbackType}
                                size="small"
                                type={latestFeedback?.feedback_type === feedbackType ? 'primary' : 'default'}
                                loading={submittingFeedbackKey === `${reviewId}:${feedbackType}`}
                                onClick={event => {
                                  void submitFeedback(feedbackType, alert, tradingAgentsReview, event);
                                }}
                              >
                                {FEEDBACK_LABELS[feedbackType]}
                              </Button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>

        <Modal
          open={Boolean(reportViewerAlert && reportViewerReview)}
          title="TradingAgents 研报查看器"
          width={760}
          destroyOnClose
          onCancel={() => setReportViewerAlertId(null)}
          footer={[
            <Button key="close" onClick={() => setReportViewerAlertId(null)}>
              关闭
            </Button>,
            ...(
              reportViewerAlert && reportViewerReview && reportViewerReviewId
                ? FEEDBACK_TYPES.map(feedbackType => (
                  <Button
                    key={feedbackType}
                    type={feedbackType === 'follow' ? 'primary' : 'default'}
                    loading={submittingFeedbackKey === `${reportViewerReviewId}:${feedbackType}`}
                    onClick={() => {
                      void submitFeedback(feedbackType, reportViewerAlert, reportViewerReview);
                    }}
                  >
                    {FEEDBACK_LABELS[feedbackType]}
                  </Button>
                ))
                : []
            ),
          ]}
        >
          {reportViewerAlert && reportViewerReview && (
            <div style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Text strong style={{ color: '#183024' }}>
                  {reportViewerAlert.symbol}
                </Text>
                {getString(reportViewerReview.final_action) && (
                  <Tag color="blue" style={{ margin: 0 }}>
                    {REVIEW_ACTION_LABELS[getString(reportViewerReview.final_action) ?? ''] ?? getString(reportViewerReview.final_action)}
                  </Tag>
                )}
                {formatPercent(reportViewerReview.confidence) && (
                  <Tag color="cyan" style={{ margin: 0 }}>
                    信心 {formatPercent(reportViewerReview.confidence)}
                  </Tag>
                )}
                {reportViewerReviewId && (
                  <Tag color="default" style={{ margin: 0 }}>
                    {shortId(reportViewerReviewId)}
                  </Tag>
                )}
              </div>

              {getString(reportViewerReview.thesis) && (
                <Paragraph style={{ marginBottom: 0, color: '#183024' }}>
                  {reportViewerReview.thesis}
                </Paragraph>
              )}

              <div
                style={{
                  background: '#f8fbff',
                  borderRadius: 10,
                  padding: '10px 12px',
                  display: 'grid',
                  gap: 8,
                }}
              >
                <Text strong style={{ color: '#183024', fontSize: 12 }}>反馈接口</Text>
                {reportViewerLatestFeedback && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Tag color={FEEDBACK_COLOR[reportViewerLatestFeedback.feedback_type]} style={{ margin: 0 }}>
                      最近反馈：{FEEDBACK_LABELS[reportViewerLatestFeedback.feedback_type]}
                    </Tag>
                    {formatSubmittedAt(reportViewerLatestFeedback.submitted_at) && (
                      <Text style={{ color: '#688374', fontSize: 11 }}>
                        {formatSubmittedAt(reportViewerLatestFeedback.submitted_at)}
                      </Text>
                    )}
                  </div>
                )}
                {reportViewerLatestFeedback?.notes && (
                  <Text style={{ color: '#507060', fontSize: 11 }}>
                    {reportViewerLatestFeedback.notes}
                  </Text>
                )}
                <Input.TextArea
                  value={reportViewerNotes}
                  onChange={event => {
                    if (!reportViewerReviewId) return;
                    const nextValue = event.target.value;
                    setFeedbackNotesByReviewId(current => ({ ...current, [reportViewerReviewId]: nextValue }));
                  }}
                  rows={3}
                  maxLength={400}
                  placeholder="可选：补充你对这份研报的判断，比如要继续跟进、先观察，或为什么暂时忽略。"
                />
              </div>

              <div
                style={{
                  background: '#eef4ff',
                  borderRadius: 10,
                  padding: '10px 12px',
                  maxHeight: 420,
                  overflow: 'auto',
                }}
              >
                <Text strong style={{ color: '#183024', fontSize: 12 }}>完整研报</Text>
                <pre
                  style={{
                    margin: '10px 0 0',
                    color: '#28465d',
                    fontSize: 12,
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  }}
                >
                  {getString(reportViewerReview.report_markdown) ?? '当前没有返回 report_markdown。'}
                </pre>
              </div>
            </div>
          )}
        </Modal>
      </div>
    </div>
  );
};
