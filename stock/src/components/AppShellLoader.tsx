import React from 'react';
import { Spin, Typography } from 'antd';

import { getSurfaceLoaderTheme, type SurfaceThemeId } from '../core/uiproTheme';

const { Text, Title } = Typography;

interface Props {
  title: string;
  subtitle: string;
  variant?: SurfaceThemeId;
}

export const AppShellLoader: React.FC<Props> = ({
  title,
  subtitle,
  variant = 'desktop',
}) => {
  const loaderTheme = getSurfaceLoaderTheme(variant);
  const shellStyle: React.CSSProperties = {
    minHeight: variant === 'mobile' ? '100dvh' : '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: variant === 'mobile' ? '24px 18px' : '32px',
    background: loaderTheme.shellBackground,
  };
  const cardStyle: React.CSSProperties = {
    width: '100%',
    maxWidth: '440px',
    padding: '30px 26px',
    borderRadius: variant === 'mobile' ? '30px' : '28px',
    border: `1px solid ${loaderTheme.borderColor}`,
    background: loaderTheme.cardBackground,
    boxShadow:
      variant === 'desktop'
        ? '0 28px 68px rgba(2, 12, 24, 0.34)'
        : variant === 'admin'
          ? '0 24px 56px rgba(70, 54, 40, 0.12)'
          : '0 28px 72px rgba(101, 139, 113, 0.16)',
    textAlign: 'center',
  };

  return (
    <div style={shellStyle}>
      <div style={cardStyle}>
      <div
        style={{
          width: 64,
          height: 64,
          margin: '0 auto 18px',
          display: 'grid',
          placeItems: 'center',
          borderRadius: 20,
          background: loaderTheme.accentBackground,
          border: `1px solid ${loaderTheme.borderColor}`,
        }}
      >
        <Spin size="large" />
      </div>
      <Title level={4} style={{ margin: 0, color: loaderTheme.titleColor }}>
        {title}
      </Title>
      <Text style={{ display: 'block', marginTop: 10, color: loaderTheme.subtitleColor, lineHeight: 1.7 }}>
        {subtitle}
      </Text>
      </div>
    </div>
  );
};
