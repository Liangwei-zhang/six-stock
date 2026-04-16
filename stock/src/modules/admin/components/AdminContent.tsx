import React from 'react';
import { Drawer, Empty, Spin } from 'antd';
import { CloseOutlined } from '@ant-design/icons';

type AdminMetricTone = 'default' | 'success' | 'warning' | 'danger' | 'info';

function joinClassNames(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export interface AdminMetricItem {
  key?: string;
  label: React.ReactNode;
  value: React.ReactNode;
  note?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: AdminMetricTone;
}

interface AdminMetricGridProps {
  items: AdminMetricItem[];
  compact?: boolean;
  className?: string;
}

export const AdminMetricGrid: React.FC<AdminMetricGridProps> = ({
  items,
  compact = false,
  className,
}) => {
  if (items.length === 0) return null;

  return (
    <div className={joinClassNames('admin-metric-grid', compact && 'admin-metric-grid--compact', className)}>
      {items.map((item, index) => {
        const toneClass = item.tone && item.tone !== 'default' ? `is-${item.tone}` : 'is-default';

        return (
          <article key={item.key ?? String(index)} className={joinClassNames('admin-metric-card', toneClass)}>
            {item.icon ? <span className="admin-metric-card__icon">{item.icon}</span> : null}
            <div className="admin-metric-card__main">
              <div className="admin-metric-card__label">{item.label}</div>
              <div className="admin-metric-card__value">{item.value}</div>
              {item.note ? <div className="admin-metric-card__note">{item.note}</div> : null}
              {item.action ? <div className="admin-metric-card__action">{item.action}</div> : null}
            </div>
          </article>
        );
      })}
    </div>
  );
};

interface AdminPanelSectionProps {
  sectionId?: string;
  title: React.ReactNode;
  note?: React.ReactNode;
  eyebrow?: React.ReactNode;
  actions?: React.ReactNode;
  chips?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

export const AdminPanelSection: React.FC<AdminPanelSectionProps> = ({
  sectionId,
  title,
  note,
  eyebrow,
  actions,
  chips,
  className,
  bodyClassName,
  children,
}) => (
  <section id={sectionId} className={joinClassNames('admin-panel-section card admin-shell-card', sectionId && 'admin-section-anchor', className)}>
    <header className="admin-panel-section__header card-header">
      <div className="admin-panel-section__head">
        {eyebrow ? <div className="admin-panel-section__eyebrow">{eyebrow}</div> : null}
        <h2 className="admin-panel-section__title card-title">{title}</h2>
        {note ? <p className="admin-panel-section__note card-subtitle">{note}</p> : null}
      </div>
      {(actions || chips) && (
        <div className="admin-panel-section__aside">
          {chips}
          {actions}
        </div>
      )}
    </header>
    <div className={joinClassNames('admin-panel-section__body card-body', bodyClassName)}>
      {children}
    </div>
  </section>
);

interface AdminEmptyStateProps {
  title?: React.ReactNode;
  description: React.ReactNode;
  compact?: boolean;
}

export const AdminEmptyState: React.FC<AdminEmptyStateProps> = ({
  title = '暫無內容',
  description,
  compact = false,
}) => (
  <div className={joinClassNames('admin-empty-state', compact && 'admin-empty-state--compact')}>
    <div className="admin-empty-state__title">{title}</div>
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description} />
  </div>
);

interface AdminLoadingStateProps {
  tip?: React.ReactNode;
  compact?: boolean;
}

export const AdminLoadingState: React.FC<AdminLoadingStateProps> = ({
  tip,
  compact = false,
}) => (
  <div className={joinClassNames('admin-loading-state', compact && 'admin-loading-state--compact')}>
    <Spin size={compact ? 'small' : 'default'} />
    {tip ? <div className="admin-loading-state__tip">{tip}</div> : null}
  </div>
);

interface AdminFilterBarProps {
  children: React.ReactNode;
  summary?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const AdminFilterBar: React.FC<AdminFilterBarProps> = ({
  children,
  summary,
  actions,
  className,
}) => (
  <div className={joinClassNames('admin-filter-bar', className)}>
    <div className="admin-filter-bar__controls">{children}</div>
    {summary || actions ? (
      <div className="admin-filter-bar__footer">
        {summary ? <div className="admin-filter-bar__summary">{summary}</div> : null}
        {actions ? <div className="admin-filter-bar__actions">{actions}</div> : null}
      </div>
    ) : null}
  </div>
);

interface AdminInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  width?: number;
  children: React.ReactNode;
}

export const AdminInspectorDrawer: React.FC<AdminInspectorDrawerProps> = ({
  open,
  onClose,
  eyebrow,
  title,
  subtitle,
  actions,
  width = 620,
  children,
}) => (
  <Drawer
    open={open}
    onClose={onClose}
    width={width}
    title={null}
    closable={false}
    rootClassName="admin-inspector-drawer"
    styles={{
      header: { display: 'none' },
      body: { padding: 0 },
    }}
  >
    <div className="admin-inspector-drawer__hero">
      <div className="admin-inspector-drawer__copy">
        {eyebrow ? <div className="admin-inspector-drawer__eyebrow">{eyebrow}</div> : null}
        <div className="admin-inspector-drawer__title">{title}</div>
        {subtitle ? <div className="admin-inspector-drawer__subtitle">{subtitle}</div> : null}
      </div>

      <div className="admin-inspector-drawer__actions">
        {actions}
        <button
          type="button"
          className="admin-inspector-drawer__close"
          onClick={onClose}
          aria-label="關閉側邊詳情"
        >
          <CloseOutlined />
        </button>
      </div>
    </div>

    <div className="admin-inspector-drawer__body">
      {children}
    </div>
  </Drawer>
);

export default AdminMetricGrid;