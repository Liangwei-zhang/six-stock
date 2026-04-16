import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Typography, Form, Input, InputNumber, Button,
  message, Spin,
} from 'antd';
import { BellOutlined, DollarCircleOutlined, GlobalOutlined, HomeOutlined, LogoutOutlined, MobileOutlined, ReloadOutlined, SaveOutlined, UserOutlined } from '@ant-design/icons';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { BottomNav } from '../../../components/BottomNav';
import { normalizeLocale, translateText, useI18n } from '../../../i18n';
import { appRoute } from '../../../routes';
import {
  disableBrowserPush,
  getPushDiagnostics,
  listPushSubscriptions,
  registerBrowserPush,
  sendBrowserPushTest,
  type PushSubscriptionSummary,
} from '../../../services/pushSubscriptionService';
import {
  ensureSubscriberOfflineState,
  mergeSubscriberRemoteSnapshot,
  queueAccountDraftUpdate,
  type SubscriberOfflineState,
} from '../services/subscriberOfflineService';

const { Title, Text } = Typography;

interface AccountInfo {
  user: {
    name?: string | null;
    email: string;
    locale?: string;
    timezone?: string;
  };
  account: {
    totalCapital: number;
    currency: string;
  };
}

const CURRENCY_OPTIONS = [
  { label: 'USD - 美元', value: 'USD' },
  { label: 'CNY - 人民币', value: 'CNY' },
  { label: 'HKD - 港币', value: 'HKD' },
  { label: 'TWD - 新台币', value: 'TWD' },
  { label: 'JPY - 日元', value: 'JPY' },
  { label: 'EUR - 欧元', value: 'EUR' },
  { label: 'GBP - 英镑', value: 'GBP' },
];

const LANGUAGE_OPTIONS = [
  { label: '简体中文', value: 'zh-CN' },
  { label: '繁體中文', value: 'zh-TW' },
  { label: 'English', value: 'en-US' },
];

const TIME_ZONE_OPTIONS = [
  { label: '亚洲 · 上海 (Asia/Shanghai, UTC+8)', value: 'Asia/Shanghai' },
  { label: '亚洲 · 台北 (Asia/Taipei, UTC+8)', value: 'Asia/Taipei' },
  { label: '亚洲 · 香港 (Asia/Hong_Kong, UTC+8)', value: 'Asia/Hong_Kong' },
  { label: '亚洲 · 新加坡 (Asia/Singapore, UTC+8)', value: 'Asia/Singapore' },
  { label: '亚洲 · 东京 (Asia/Tokyo, UTC+9)', value: 'Asia/Tokyo' },
  { label: '亚洲 · 首尔 (Asia/Seoul, UTC+9)', value: 'Asia/Seoul' },
  { label: '北美 · 纽约 (America/New_York)', value: 'America/New_York' },
  { label: '北美 · 多伦多 (America/Toronto)', value: 'America/Toronto' },
  { label: '北美 · 芝加哥 (America/Chicago)', value: 'America/Chicago' },
  { label: '北美 · 埃德蒙顿 (America/Edmonton)', value: 'America/Edmonton' },
  { label: '北美 · 丹佛 (America/Denver)', value: 'America/Denver' },
  { label: '北美 · 洛杉矶 (America/Los_Angeles)', value: 'America/Los_Angeles' },
  { label: '北美 · 温哥华 (America/Vancouver)', value: 'America/Vancouver' },
];

export const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, logout, updateUser } = useAuth();
  const apiFetch = useApi();
  const { t, setLocale, formatCurrency, formatDate } = useI18n();
  const [form] = Form.useForm();
  const watchedName = Form.useWatch('name', form);
  const watchedCapital = Form.useWatch('total_capital', form);
  const watchedCurrency = Form.useWatch('currency', form);
  const watchedLocale = Form.useWatch('locale', form);
  const watchedTimezone = Form.useWatch('timezone', form);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pushLoading, setPushLoading] = useState(true);
  const [pushActionLoading, setPushActionLoading] = useState<'enable' | 'disable' | 'refresh' | 'test' | null>(null);
  const [pushSubscriptions, setPushSubscriptions] = useState<PushSubscriptionSummary[]>([]);
  const [pushDiagnostics, setPushDiagnostics] = useState(() => getPushDiagnostics());
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [usingLocalSnapshot, setUsingLocalSnapshot] = useState(false);

  const timeZoneLabel = TIME_ZONE_OPTIONS.find(option => option.value === watchedTimezone)?.label ?? String(watchedTimezone || 'Asia/Shanghai');
  const localeLabel = LANGUAGE_OPTIONS.find(option => option.value === watchedLocale)?.label ?? String(watchedLocale || 'zh-CN');
  const currentPushSubscription = pushSubscriptions.find(item => item.device_id === pushDiagnostics.deviceId) ?? null;
  const pushPermissionLabel = pushDiagnostics.permission === 'granted'
    ? '已授權'
    : pushDiagnostics.permission === 'denied'
      ? '已封鎖'
      : pushDiagnostics.permission === 'default'
        ? '待授權'
        : '不支援';
  const pushStatusNote = !pushDiagnostics.supported
    ? '目前瀏覽器或環境不支援推送通知，正式環境需使用 HTTPS，且裝置需支援 Service Worker。'
    : !pushDiagnostics.hasPublicKey
      ? '目前尚未配置 Web Push 公鑰，因此只能先保留站內通知與郵件兜底。'
      : currentPushSubscription
        ? '此裝置已和訂閱後端建立推送關聯。可以先發送測試推送驗證喚醒，再切到 active 模式交給 message worker 承接正式訊號。'
        : '此裝置尚未啟用推送；啟用後，桌面端產生的訊號就能逐步切到客戶端推送通道。';
  const settingsSnapshotCards = [
    {
      label: '偏好草稿',
      value: pendingSyncCount > 0 ? `${pendingSyncCount} 筆` : '已清空',
      note: pendingSyncCount > 0 ? '點擊底部同步後才會正式提交' : (usingLocalSnapshot ? '目前顯示本機快照' : '目前顯示遠端資料'),
      tone: pendingSyncCount > 0 ? 'warning' : 'info',
    },
    {
      label: '資金基準',
      value: formatCurrency(Number(watchedCapital || 0), watchedCurrency || 'USD', { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
      note: `${watchedCurrency || 'USD'} 結算 · ${watchedName || user?.name || '未命名帳戶'}`,
      tone: Number(watchedCapital || 0) > 0 ? 'success' : 'neutral',
    },
    {
      label: '語系 / 時區',
      value: localeLabel,
      note: timeZoneLabel,
      tone: 'neutral',
    },
    {
      label: '推送狀態',
      value: currentPushSubscription ? '已啟用' : '待啟用',
      note: `權限 ${pushPermissionLabel} · 連線 ${pushSubscriptions.length} 台裝置`,
      tone: currentPushSubscription ? 'success' : 'warning',
    },
  ] as const;

  const refreshPushDiagnostics = () => {
    setPushDiagnostics(getPushDiagnostics());
  };

  const loadPushSubscriptions = async (silent = false) => {
    setPushLoading(true);
    try {
      const rows = await listPushSubscriptions(apiFetch);
      setPushSubscriptions(Array.isArray(rows) ? rows : []);
    } catch {
      if (!silent) {
        message.error('載入推送裝置失敗');
      }
    } finally {
      setPushLoading(false);
    }
  };

  const resolvePushErrorMessage = (error: unknown): string => {
    if (!(error instanceof Error)) return '推送設定失敗';

    switch (error.message) {
      case 'PUSH_UNSUPPORTED':
        return '目前瀏覽器或環境不支援推送通知';
      case 'PUSH_PUBLIC_KEY_MISSING':
        return '尚未配置 Web Push 公鑰，暫時無法啟用推送';
      case 'PUSH_PERMISSION_DENIED':
        return '瀏覽器已拒絕通知權限，請先在瀏覽器設定中允許通知';
      case 'PUSH_DEVICE_ID_UNAVAILABLE':
        return '目前裝置無法建立推送識別碼';
      case 'web-push-not-configured':
        return '後端尚未配置 Web Push 金鑰，暫時無法發送測試推送';
      case 'push-test-delivery-failed':
        return '測試推送未送達，請檢查裝置綁定與瀏覽器通知設定';
      default:
        if (error.message.startsWith('push-provider-not-implemented:')) {
          return '目前只有 Web Push 已實作，這台裝置的 provider 尚未支援測試推送';
        }
        return error.message || '推送設定失敗';
    }
  };

  const applyOfflineState = (state: SubscriberOfflineState, options?: { useLocalSnapshot?: boolean }) => {
    const nextLocale = normalizeLocale(state.account.locale || 'en-US');
    updateUser({
      name: state.account.name ?? null,
      locale: nextLocale,
      timezone: state.account.timezone,
    });
    setLocale(nextLocale);
    form.setFieldsValue({
      name: state.account.name ?? '',
      total_capital: state.account.totalCapital,
      currency: state.account.currency,
      locale: nextLocale,
      timezone: state.account.timezone,
    });
    setPendingSyncCount(state.pending.length);
    setUsingLocalSnapshot(Boolean(options?.useLocalSnapshot) || state.pending.length > 0);
  };

  const loadAccountProfile = async (silent = false) => {
    if (!user?.id) return;
    if (!silent) {
      setLoading(true);
    }

    try {
      const data = await apiFetch<AccountInfo>('/api/account/profile');
      const merged = mergeSubscriberRemoteSnapshot(
        user.id,
        {
          account: {
            name: data.user?.name ?? null,
            email: data.user?.email ?? user.email,
            totalCapital: data.account?.totalCapital ?? 0,
            currency: data.account?.currency ?? 'USD',
            locale: normalizeLocale(data.user?.locale ?? 'en-US'),
            timezone: data.user?.timezone ?? 'Asia/Shanghai',
          },
        },
        {
          name: user.name,
          email: user.email,
          locale: user.locale,
          timezone: user.timezone,
        },
      );
      applyOfflineState(merged);
    } catch {
      const fallback = ensureSubscriberOfflineState(user.id, {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      });
      applyOfflineState(fallback, { useLocalSnapshot: true });
      if (!silent) {
        message.info('目前顯示本機帳戶草稿；需要時請點擊底部同步按鈕。');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    refreshPushDiagnostics();
    if (!user?.id) { navigate(appRoute('login')); return; }

    const localState = ensureSubscriberOfflineState(user.id, {
      name: user.name,
      email: user.email,
      locale: user.locale,
      timezone: user.timezone,
    });
    applyOfflineState(localState, { useLocalSnapshot: localState.pending.length > 0 || Number(localState.account.totalCapital) > 0 });
    setLoading(false);

    void loadAccountProfile();

    void loadPushSubscriptions(true);
  }, [user?.id]);

  const handleSave = async () => {
    let vals: {
      name?: string;
      total_capital: number;
      currency: string;
      locale: string;
      timezone: string;
    };
    try {
      vals = await form.validateFields();
    } catch {
      return;
    }
    if (!user?.id) return;

    if (Number(vals.total_capital) <= 0) {
      message.error('總資金必須大於 0');
      return;
    }

    setSaving(true);
    try {
      const nextLocale = normalizeLocale(vals.locale);
      const queued = queueAccountDraftUpdate(
        user.id,
        {
          name: vals.name || null,
          total_capital: Number(vals.total_capital),
          currency: vals.currency,
          locale: nextLocale,
          timezone: vals.timezone,
        },
        {
          name: user.name,
          email: user.email,
          locale: user.locale,
          timezone: user.timezone,
        },
      );
      applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
      message.success('設定已保存到本機草稿；點擊底部同步按鈕後才會提交。');
    } catch (err: any) {
      message.error(err.message || t('settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = () => {
    logout();
    navigate(appRoute('login'));
  };

  const handleEnablePush = async () => {
    setPushActionLoading('enable');
    try {
      const nextLocale = normalizeLocale(String(watchedLocale || user?.locale || 'zh-TW'));
      const nextTimezone = String(
        watchedTimezone
        || user?.timezone
        || Intl.DateTimeFormat().resolvedOptions().timeZone
        || 'Asia/Taipei'
      );

      await registerBrowserPush({
        apiFetch,
        locale: nextLocale,
        timezone: nextTimezone,
      });
      refreshPushDiagnostics();
      await loadPushSubscriptions(true);
      message.success('已啟用這台裝置的推送通知');
    } catch (error) {
      message.error(resolvePushErrorMessage(error));
    } finally {
      setPushActionLoading(null);
    }
  };

  const handleDisablePush = async () => {
    setPushActionLoading('disable');
    try {
      await disableBrowserPush({
        apiFetch,
        deviceId: currentPushSubscription?.device_id ?? pushDiagnostics.deviceId,
      });
      refreshPushDiagnostics();
      await loadPushSubscriptions(true);
      message.success('已停用這台裝置的推送通知');
    } catch (error) {
      message.error(resolvePushErrorMessage(error));
    } finally {
      setPushActionLoading(null);
    }
  };

  const handleTestPush = async () => {
    setPushActionLoading('test');
    try {
      await sendBrowserPushTest({
        apiFetch,
        deviceId: currentPushSubscription?.device_id ?? pushDiagnostics.deviceId,
      });
      refreshPushDiagnostics();
      await loadPushSubscriptions(true);
      message.success('測試推送已送出，若瀏覽器允許通知應會立即顯示');
    } catch (error) {
      message.error(resolvePushErrorMessage(error));
    } finally {
      setPushActionLoading(null);
    }
  };

  const handleRefreshPush = async () => {
    setPushActionLoading('refresh');
    refreshPushDiagnostics();
    await loadPushSubscriptions();
    setPushActionLoading(null);
  };

  if (loading) {
    return (
      <div className='mobile-shell'>
        <div className='mobile-shell__inner' style={{ minHeight: '60dvh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Spin size='large' />
        </div>
        <BottomNav />
      </div>
    );
  }

  return (
    <div className='mobile-shell'>
      <div className='mobile-shell__inner'>
        <section className='subscriber-hero'>
          <div className='subscriber-hero__header'>
            <div className='subscriber-hero__copy'>
              <div className='subscriber-hero__eyebrow'>帳戶控制台</div>
              <Title level={2} className='mobile-page-title subscriber-hero__title' style={{ margin: 0 }}>
                設定中心
              </Title>
              <div className='subscriber-pill-row'>
                <span className='subscriber-pill'>{watchedCurrency || 'USD'}</span>
                <span className='subscriber-pill'>{localeLabel}</span>
                <span className='subscriber-pill'>{timeZoneLabel}</span>
              </div>
            </div>
            <div className='subscriber-hero__actions'>
              <Button className='subscriber-utility-button' icon={<HomeOutlined />} onClick={() => navigate(appRoute())}>
                {t('settings.action.home')}
              </Button>
              <Button className='subscriber-utility-button' icon={<BellOutlined />} onClick={() => navigate(appRoute('notifications'))}>
                {t('settings.action.inbox')}
              </Button>
            </div>
          </div>

          <div className='subscriber-overview-card'>
            <div className='subscriber-overview-card__top'>
              <div>
                <div className='subscriber-metric-label'>目前總資金</div>
                <div className='subscriber-total-value'>
                  {formatCurrency(Number(watchedCapital || 0), watchedCurrency || 'USD', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </div>
              </div>
              <Button className='subscriber-secondary-button' icon={<SaveOutlined />} loading={saving} onClick={handleSave}>
                {t('settings.form.save')}
              </Button>
            </div>

            <div className='subscriber-overview-grid subscriber-overview-grid--profile'>
              <div className='subscriber-profile-panel'>
                <div className='subscriber-profile-avatar'><UserOutlined /></div>
                <div className='subscriber-profile-title'>{watchedName || user?.name || t('settings.noDisplayName')}</div>
                <div className='subscriber-profile-subtitle'>{user?.email ?? ''}</div>
              </div>

              <div className='subscriber-breakdown-list'>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#69c77f' }} />
                    <span>基礎幣別</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>{watchedCurrency || 'USD'}</strong>
                    <span>所有資金與配置視圖的結算基準</span>
                  </div>
                </div>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#8fcaf2' }} />
                    <span>介面語言</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>{localeLabel}</strong>
                    <span>控制頁面文字與帳戶顯示</span>
                  </div>
                </div>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#dbe8d7' }} />
                    <span>通知時區</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>{timeZoneLabel}</strong>
                    <span>提醒時間與報表時間軸顯示</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {pendingSyncCount > 0 || usingLocalSnapshot ? (
          <div className='mobile-info-banner' style={{ marginBottom: 16 }}>
            {pendingSyncCount > 0
              ? `目前有 ${pendingSyncCount} 筆帳戶設定本機變更待同步；點擊底部同步按鈕後才會送出。`
              : '目前顯示最近一次保存的本機帳戶快照。'}
          </div>
        ) : null}

        <div className='subscriber-snapshot-grid'>
          {settingsSnapshotCards.map(card => (
            <article key={card.label} className={`subscriber-snapshot-card is-${card.tone}`}>
              <div className='subscriber-snapshot-card__eyebrow'>{card.label}</div>
              <div className='subscriber-snapshot-card__value'>{card.value}</div>
              <div className='subscriber-snapshot-card__note'>{card.note}</div>
            </article>
          ))}
        </div>

        <section className='subscriber-surface'>
          <div className='subscriber-section-head'>
            <div>
              <div className='subscriber-section-title'>偏好設定</div>
              <div className='subscriber-section-note'>更新顯示名稱、可投入資金、幣別與時區，首頁與持倉視圖會同步反映。</div>
            </div>
            <span className='subscriber-record-pill'>帳戶偏好</span>
          </div>
          <Form form={form} layout='vertical'>
            <Form.Item name='name' label={<span style={{ color: '#52525b' }}>{t('settings.form.displayName')}</span>}>
              <Input placeholder={t('settings.form.optional')} style={{ background: '#ffffff', borderColor: 'rgba(15, 23, 42, 0.08)', color: '#0f172a' }} />
            </Form.Item>

            <Text className='mobile-form-footnote'>快速帶入常用資金規模</Text>
            <div className='mobile-quick-picks'>
              {[20000, 50000, 100000].map(amount => (
                <Button key={amount} className='mobile-quick-pick' onClick={() => form.setFieldValue('total_capital', amount)}>
                  <DollarCircleOutlined /> {formatCurrency(amount, watchedCurrency || 'USD', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </Button>
              ))}
            </div>

            <Form.Item
              name='total_capital'
              label={<span style={{ color: '#52525b' }}>{t('settings.form.totalCapital')}</span>}
              rules={[
                { required: true, message: t('settings.form.totalCapitalRequired') },
                { type: 'number', min: 1, message: '總資金必須大於 0' },
              ]}
            >
              <InputNumber min={1} step={1000} prefix='$' style={{ width: '100%' }} placeholder='50000' />
            </Form.Item>

            <Text className='mobile-form-footnote'>{t('settings.form.totalCapitalFootnote')}</Text>

            <Form.Item name='currency' label={<span style={{ color: '#52525b' }}>{t('settings.form.currency')}</span>}>
              <select className='subscriber-native-select'>
                {CURRENCY_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </Form.Item>

            <Form.Item name='locale' label={<span style={{ color: '#52525b' }}>{t('settings.form.language')}</span>}>
              <select className='subscriber-native-select'>
                {LANGUAGE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </Form.Item>

            <Form.Item name='timezone' label={<span style={{ color: '#52525b' }}>{t('settings.form.timeZone')}</span>}>
              <select className='subscriber-native-select'>
                {TIME_ZONE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </Form.Item>

            <Button type='primary' block icon={<SaveOutlined />} loading={saving} onClick={handleSave} style={{ marginTop: 8 }}>
              {t('settings.form.save')}
            </Button>
          </Form>
        </section>

        <section className='subscriber-surface'>
          <div className='subscriber-section-head'>
            <div>
              <div className='subscriber-section-title'>裝置推送</div>
              <div className='subscriber-section-note'>這一區負責管理目前裝置是否接收即時推送，用來承接後續的推送主通道。</div>
            </div>
            <span className='subscriber-record-pill'>推送入口</span>
          </div>

          {pushLoading ? (
            <div style={{ minHeight: 88, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Spin size='small' />
            </div>
          ) : (
            <>
              <div className='subscriber-card-pills' style={{ marginTop: 16, marginBottom: 16 }}>
                <span className='subscriber-pill'><BellOutlined /> 權限 {pushPermissionLabel}</span>
                <span className='subscriber-pill'><MobileOutlined /> 目前裝置 {currentPushSubscription ? '已啟用' : '未啟用'}</span>
                <span className='subscriber-pill'><GlobalOutlined /> 已連線裝置 {pushSubscriptions.length}</span>
              </div>

              <div className='subscriber-breakdown-list'>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#69c77f' }} />
                    <span>目前裝置</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>{currentPushSubscription ? '已與後端綁定' : '尚未綁定'}</strong>
                    <span>{pushDiagnostics.deviceId ?? '尚未建立裝置識別碼'}</span>
                  </div>
                </div>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#8fcaf2' }} />
                    <span>最近同步</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>
                      {currentPushSubscription
                        ? formatDate(currentPushSubscription.last_seen_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                        : '尚未同步'}
                    </strong>
                    <span>{currentPushSubscription ? '以目前裝置為準' : '啟用推送後會開始回寫最後活躍時間'}</span>
                  </div>
                </div>
                <div className='subscriber-breakdown-item'>
                  <div className='subscriber-breakdown-item__label'>
                    <span className='subscriber-breakdown-dot' style={{ background: '#dbe8d7' }} />
                    <span>推送通道</span>
                  </div>
                  <div className='subscriber-breakdown-item__value'>
                    <strong>{currentPushSubscription?.provider ?? 'webpush（待啟用）'}</strong>
                    <span>目前先接 Web Push；後續可擴展到 App Push / FCM / APNs</span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 20 }}>
                <Button
                  type='primary'
                  icon={<BellOutlined />}
                  loading={pushActionLoading === 'enable'}
                  disabled={!pushDiagnostics.supported || !pushDiagnostics.hasPublicKey || Boolean(currentPushSubscription)}
                  onClick={handleEnablePush}
                >
                  啟用這台裝置的推送
                </Button>
                <Button
                  icon={<BellOutlined />}
                  loading={pushActionLoading === 'test'}
                  disabled={!currentPushSubscription}
                  onClick={() => void handleTestPush()}
                >
                  發送測試推送
                </Button>
                <Button
                  icon={<MobileOutlined />}
                  loading={pushActionLoading === 'disable'}
                  disabled={!currentPushSubscription}
                  onClick={handleDisablePush}
                >
                  停用這台裝置的推送
                </Button>
                <Button
                  icon={<ReloadOutlined />}
                  loading={pushActionLoading === 'refresh'}
                  onClick={() => void handleRefreshPush()}
                >
                  重新整理推送狀態
                </Button>
              </div>

              <Text className='mobile-form-footnote' style={{ display: 'block', marginTop: 14 }}>
                {pushStatusNote}
              </Text>
            </>
          )}
        </section>

        <section className='subscriber-surface'>
          <div className='subscriber-section-head'>
            <div>
              <div className='subscriber-section-title'>安全與登出</div>
              <div className='subscriber-section-note'>切換裝置或結束共用工作區時，直接在這裡安全登出。</div>
            </div>
            <span className='subscriber-record-pill'>即時動作</span>
          </div>

          <div className='subscriber-card-pills' style={{ marginTop: 16, marginBottom: 16 }}>
            <span className='subscriber-pill'><GlobalOutlined /> 語言與時區會影響時間顯示</span>
            <span className='subscriber-pill'><DollarCircleOutlined /> 資金只影響建議與配置，不改變券商餘額</span>
          </div>

          <Button danger block icon={<LogoutOutlined />} onClick={handleLogout}>
            {t('settings.signOut')}
          </Button>
        </section>

      </div>

      <BottomNav />
    </div>
  );
};
