import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Tag, message } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { AdminEmptyState, AdminLoadingState, AdminMetricGrid, AdminPanelSection } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { appRoute } from '../../../routes';

interface AcceptanceCheck {
  key: string;
  title: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  blocking: boolean;
}

interface AcceptanceStatusResponse {
  generatedAt: string;
  overall: 'pass' | 'warn' | 'fail';
  launchBlocked: boolean;
  blockers: AcceptanceCheck[];
  checks: AcceptanceCheck[];
  metrics: {
    pendingEmails: number;
    failedEmails: number;
    pendingTrades: number;
    rankingAgeHours: number | null;
    signalAgeHours: number | null;
    anomalies24h: number;
  };
}

interface AcceptanceReportResponse {
  filename: string;
  reportMarkdown: string;
  status: {
    generatedAt: string;
    overall: 'pass' | 'warn' | 'fail';
    launchBlocked: boolean;
    blockers: AcceptanceCheck[];
  };
}

function statusColor(status: AcceptanceCheck['status'] | AcceptanceStatusResponse['overall']): string {
  if (status === 'pass') return 'green';
  if (status === 'warn') return 'gold';
  return 'red';
}

function statusLabel(status: AcceptanceCheck['status'] | AcceptanceStatusResponse['overall']): string {
  if (status === 'pass') return '通过';
  if (status === 'warn') return '注意';
  return '失败';
}

export default function AdminAcceptancePage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState<AcceptanceStatusResponse | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const next = await apiFetch<AcceptanceStatusResponse>('/admin-api/acceptance/status');
      setData(next);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载验收状态失败');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  const exportReport = async () => {
    setExporting(true);
    try {
      const report = await apiFetch<AcceptanceReportResponse>('/admin-api/acceptance/report');
      const blob = new Blob([report.reportMarkdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = report.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      message.success('验收报告已导出');
    } catch (err: any) {
      message.error(err.message || '导出验收报告失败');
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    void load();
  }, [user, navigate]);

  const passCount = data?.checks.filter(check => check.status === 'pass').length ?? 0;
  const warnCount = data?.checks.filter(check => check.status === 'warn').length ?? 0;
  const failCount = data?.checks.filter(check => check.status === 'fail').length ?? 0;
  const acceptanceBandItems = data ? [
    {
      label: '上線決策',
      value: data.launchBlocked ? '先解阻塞' : '可進簽核',
      note: data.launchBlocked ? `仍有 ${data.blockers.length} 條阻塞項` : '阻塞項已清空，可進入最終確認。',
      tone: data.launchBlocked ? 'danger' : 'success',
    },
    {
      label: '檢查拆解',
      value: `${passCount} / ${warnCount} / ${failCount}`,
      note: '依序代表通過、注意、失敗。',
      tone: failCount > 0 ? 'danger' : warnCount > 0 ? 'warning' : 'info',
    },
    {
      label: '資料新鮮度',
      value: data.metrics.signalAgeHours === null ? '無資料' : `${data.metrics.signalAgeHours.toFixed(1)}h`,
      note: data.metrics.rankingAgeHours === null ? '排名快照無資料' : `排名 ${data.metrics.rankingAgeHours.toFixed(1)}h`,
      tone: data.metrics.signalAgeHours !== null && data.metrics.signalAgeHours > 24 ? 'warning' : 'info',
    },
    {
      label: '執行壓力',
      value: `${data.metrics.pendingTrades} / ${data.metrics.pendingEmails}`,
      note: `待確認交易 / 待發郵件，異常 ${data.metrics.anomalies24h} 筆`,
      tone: data.metrics.pendingTrades > 0 || data.metrics.pendingEmails > 0 ? 'warning' : 'success',
    },
  ] as const : [];

  return (
    <AdminPageFrame
      eyebrow="验收"
      title="上线验收"
      subtitle="集中查看上线前的运行检查、阻塞项与健康状态，避免带着明显风险直接发布。"
      secondaryNav={[
        { key: 'acceptance-summary', label: '验收摘要', description: '整体状态与核心指标', targetId: 'acceptance-summary' },
        { key: 'acceptance-blockers', label: '阻塞项目', description: '上线前必须清空的风险', targetId: 'acceptance-blockers' },
        { key: 'acceptance-all-checks', label: '全部检查', description: '完整健康度与注意项清单', targetId: 'acceptance-all-checks' },
      ]}
      actions={(
        <>
          <Button type="primary" icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void exportReport()}>
            导出报告
          </Button>
        </>
      )}
      metrics={data ? (
        <AdminMetricGrid
          compact
          className="admin-kpi-row--hero"
          items={[
            {
              key: 'overall',
              label: '整体状态',
              value: statusLabel(data.overall),
              note: `生成于 ${new Date(data.generatedAt).toLocaleTimeString()}`,
              tone: data.overall === 'pass' ? 'success' : data.overall === 'warn' ? 'warning' : 'danger',
            },
            {
              key: 'launch-blocked',
              label: '上线门槛',
              value: data.launchBlocked ? '已阻塞' : '可上线',
              note: `阻塞项 ${data.blockers.length} 条`,
              tone: data.launchBlocked ? 'danger' : 'success',
            },
            {
              key: 'pending-trades',
              label: '待确认交易',
              value: data.metrics.pendingTrades,
              note: `待发邮件 ${data.metrics.pendingEmails}`,
              tone: data.metrics.pendingTrades > 0 ? 'warning' : 'default',
            },
            {
              key: 'anomalies',
              label: '24h 异常',
              value: data.metrics.anomalies24h,
              note: data.metrics.signalAgeHours === null
                ? '讯号更新时间无数据'
                : `最新讯号 ${data.metrics.signalAgeHours.toFixed(1)} 小时前`,
              tone: data.metrics.anomalies24h > 0 ? 'warning' : 'default',
            },
          ]}
        />
      ) : null}
    >
      {loading ? (
        <AdminLoadingState tip="加载验收状态中" />
      ) : !data ? null : (
        <div className="admin-section-stack">
          <div className="admin-layout">
            <AdminPanelSection
              sectionId="acceptance-summary"
              title="验收摘要"
              note={`生成时间：${new Date(data.generatedAt).toLocaleString()}`}
              chips={(
                <>
                  <Tag color={statusColor(data.overall)}>{statusLabel(data.overall)}</Tag>
                  <Tag color={data.launchBlocked ? 'red' : 'green'}>
                    {data.launchBlocked ? '已阻塞' : '可上线'}
                  </Tag>
                </>
              )}
            >
              <div className="admin-executive-band">
                {acceptanceBandItems.map(item => (
                  <article key={item.label} className={`admin-executive-band__item is-${item.tone}`}>
                    <div className="admin-executive-band__eyebrow">{item.label}</div>
                    <div className="admin-executive-band__value">{item.value}</div>
                    <div className="admin-executive-band__note">{item.note}</div>
                  </article>
                ))}
              </div>

              <AdminMetricGrid
                items={[
                  {
                    key: 'pending-emails',
                    label: '待发邮件',
                    value: data.metrics.pendingEmails,
                    note: data.metrics.failedEmails > 0 ? `失败邮件 ${data.metrics.failedEmails}` : '邮件队列正常',
                    tone: data.metrics.failedEmails > 0 ? 'warning' : 'default',
                  },
                  {
                    key: 'pending-trades',
                    label: '待确认交易',
                    value: data.metrics.pendingTrades,
                    note: data.metrics.pendingTrades > 0 ? '上线前应确认人工处理状态' : '交易待确认项目为 0',
                    tone: data.metrics.pendingTrades > 0 ? 'warning' : 'success',
                  },
                  {
                    key: 'ranking-age',
                    label: '排名数据新鲜度',
                    value: data.metrics.rankingAgeHours === null ? '无数据' : `${data.metrics.rankingAgeHours.toFixed(1)}h`,
                    note: '用来确认策略排名快照是否过旧',
                    tone: data.metrics.rankingAgeHours !== null && data.metrics.rankingAgeHours > 24 ? 'warning' : 'default',
                  },
                  {
                    key: 'signal-age',
                    label: '讯号数据新鲜度',
                    value: data.metrics.signalAgeHours === null ? '无数据' : `${data.metrics.signalAgeHours.toFixed(1)}h`,
                    note: `24h OHLCV 异常 ${data.metrics.anomalies24h}`,
                    tone: data.metrics.anomalies24h > 0 ? 'warning' : 'default',
                  },
                ]}
              />
            </AdminPanelSection>

            <AdminPanelSection
              sectionId="acceptance-blockers"
              title="阻塞项目"
              note="这些项目若未清空，代表目前不适合直接发布。"
            >
              {data.blockers.length === 0 ? (
                <AdminEmptyState compact description="目前没有阻塞项目。" />
              ) : (
                <div className="admin-list-block">
                  {data.blockers.map((check) => (
                    <div key={check.key} className="admin-list-item admin-list-item--spotlight">
                      <div className="admin-list-item__header">
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__title">{check.title}</div>
                          <div className="admin-list-item__subtitle">{check.detail}</div>
                        </div>
                        <div className="admin-list-item__aside">
                          <Tag color={statusColor(check.status)}>{statusLabel(check.status)}</Tag>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanelSection>
          </div>

          <AdminPanelSection
            sectionId="acceptance-all-checks"
            title="全部检查项目"
            note="阻塞解除后，仍应回头查看所有注意与通过项，确认没有遗漏风险。"
          >
            <div className="admin-list-block">
              {data.checks.map((check) => (
                <div key={check.key} className="admin-list-item">
                  <div className="admin-list-item__header">
                    <div className="admin-list-item__copy">
                      <div className="admin-list-item__title">
                        {check.title}
                        {check.blocking ? '（阻塞）' : ''}
                      </div>
                      <div className="admin-list-item__subtitle">{check.detail}</div>
                    </div>
                    <div className="admin-list-item__aside">
                      <Tag color={statusColor(check.status)}>{statusLabel(check.status)}</Tag>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </AdminPanelSection>
        </div>
      )}
    </AdminPageFrame>
  );
}
