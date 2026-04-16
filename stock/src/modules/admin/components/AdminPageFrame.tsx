import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { AdminSecondaryNav } from './AdminConsoleNav';
import type { AdminSecondaryNavItem } from './AdminConsoleNav';

interface AdminPageFrameProps {
  eyebrow: string;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  metrics?: React.ReactNode;
  secondaryNav?: AdminSecondaryNavItem[];
  children: React.ReactNode;
}

export const AdminPageFrame: React.FC<AdminPageFrameProps> = ({
  eyebrow,
  title,
  subtitle,
  actions,
  metrics,
  secondaryNav,
  children,
}) => {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (!hash) return;
    const targetId = hash.slice(1);
    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(targetId);
      if (el) {
        const headerOffset = 96;
        const elementPosition = el.getBoundingClientRect().top;
        const offsetPosition = elementPosition + window.pageYOffset - headerOffset;
        window.scrollTo({
          top: offsetPosition,
          behavior: 'smooth'
        });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pathname, hash]);

  return (
    <div className="admin-console-page admin-page-shell">
      <div className="admin-page-shell__header">
        <div className="admin-frame__header-shell admin-page-shell__hero">
          <div className="admin-page-shell__hero-grid">
            <div className="admin-page-shell__hero-main">
              <h6 className="admin-frame__eyebrow">{eyebrow}</h6>
              <h1 className="admin-frame__title">{title}</h1>
              {subtitle ? <p className="admin-frame__subtitle">{subtitle}</p> : null}
            </div>
            <div className="admin-page-shell__hero-actions admin-frame__actions admin-frame__actions--toolbar">
              {actions}
            </div>
          </div>

          {secondaryNav && secondaryNav.length > 0 ? (
            <div className="admin-frame__section-nav admin-page-shell__section-nav">
              <AdminSecondaryNav items={secondaryNav} variant="pills" eyebrow={null} />
            </div>
          ) : null}

          {metrics ? (
            <div className="admin-frame__metrics admin-page-shell__metrics">
              {metrics}
            </div>
          ) : null}
        </div>
      </div>

      <section className="admin-frame__content">
        {children}
      </section>
    </div>
  );
};
