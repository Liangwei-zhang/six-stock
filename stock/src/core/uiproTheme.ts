import type { ThemeConfig } from 'antd';
import { theme } from 'antd';

export type SurfaceThemeId = 'desktop' | 'mobile' | 'admin';

interface LoaderTheme {
  shellBackground: string;
  cardBackground: string;
  borderColor: string;
  accentBackground: string;
  titleColor: string;
  subtitleColor: string;
}

interface SurfaceThemePreset {
  id: SurfaceThemeId;
  label: string;
  uiUxProMaxStyle: string;
  uiUxProMaxPattern: string;
  bodyClassName: string;
  loader: LoaderTheme;
  antdTheme: ThemeConfig;
}

const uiProSansFont =
  "'Sora', 'Instrument Sans', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif";

const desktopTheme: SurfaceThemePreset = {
  id: 'desktop',
  label: 'Signal Atlas Desktop',
  uiUxProMaxStyle: 'Broadcast Deck + Signal Atlas Editorial',
  uiUxProMaxPattern: 'Hero masthead with deep command rails and ranked evidence panels',
  bodyClassName: 'surface-desktop',
  loader: {
    shellBackground:
      'radial-gradient(circle at 10% 12%, rgba(255, 138, 76, 0.18), transparent 28%), radial-gradient(circle at 84% 10%, rgba(92, 168, 255, 0.18), transparent 24%), linear-gradient(180deg, #060b12 0%, #09111b 52%, #0b1622 100%)',
    cardBackground:
      'linear-gradient(180deg, rgba(13, 20, 31, 0.96), rgba(17, 28, 43, 0.94))',
    borderColor: 'rgba(92, 168, 255, 0.20)',
    accentBackground: 'rgba(92, 168, 255, 0.12)',
    titleColor: '#f7f3eb',
    subtitleColor: '#9aaac0',
  },
  antdTheme: {
    algorithm: theme.darkAlgorithm,
    token: {
      colorPrimary: '#5ca8ff',
      colorInfo: '#5ca8ff',
      colorSuccess: '#79f0c7',
      colorWarning: '#ffb067',
      colorError: '#ff7a78',
      colorBgBase: '#060b12',
      colorBgContainer: '#0f1825',
      colorBgElevated: '#162233',
      colorText: '#f7f3eb',
      colorTextSecondary: '#9aaac0',
      colorBorder: 'rgba(92, 168, 255, 0.18)',
      borderRadius: 16,
      borderRadiusLG: 24,
      boxShadowSecondary: '0 28px 64px rgba(1, 6, 12, 0.46)',
      fontFamily: uiProSansFont,
    },
    components: {
      Button: {
        controlHeightLG: 46,
        borderRadiusLG: 14,
        fontWeight: 600,
      },
      Card: {
        borderRadiusLG: 20,
      },
      Input: {
        borderRadiusLG: 14,
      },
      Select: {
        borderRadiusLG: 14,
      },
      Layout: {
        headerBg: '#081320',
        bodyBg: '#05111c',
        siderBg: '#081320',
      },
    },
  },
};

const mobileTheme: SurfaceThemePreset = {
  id: 'mobile',
  label: 'Signal Atlas Mobile',
  uiUxProMaxStyle: 'Editorial Ledger + Premium Field Journal',
  uiUxProMaxPattern: 'Warm paper surfaces with decisive action bars and layered metrics',
  bodyClassName: 'surface-mobile',
  loader: {
    shellBackground:
      'radial-gradient(circle at 12% 12%, rgba(199, 116, 68, 0.18), transparent 28%), radial-gradient(circle at 82% 12%, rgba(46, 111, 206, 0.14), transparent 24%), linear-gradient(180deg, #faf3ea 0%, #f3ede3 58%, #ece5d9 100%)',
    cardBackground:
      'linear-gradient(180deg, rgba(255, 251, 244, 0.98), rgba(248, 241, 232, 0.96))',
    borderColor: 'rgba(46, 111, 206, 0.14)',
    accentBackground: 'rgba(199, 116, 68, 0.12)',
    titleColor: '#1f2730',
    subtitleColor: '#5f6571',
  },
  antdTheme: {
    algorithm: theme.defaultAlgorithm,
    token: {
      colorPrimary: '#2e6fce',
      colorInfo: '#2e6fce',
      colorSuccess: '#3f9b7a',
      colorWarning: '#d28a4c',
      colorError: '#cf6666',
      colorBgBase: '#f3ede3',
      colorBgContainer: '#fffaf2',
      colorBgElevated: '#ffffff',
      colorText: '#1f2730',
      colorTextSecondary: '#5f6571',
      colorBorder: 'rgba(46, 111, 206, 0.14)',
      borderRadius: 20,
      borderRadiusLG: 28,
      boxShadowSecondary: '0 22px 54px rgba(39, 49, 61, 0.12)',
      fontFamily: uiProSansFont,
    },
    components: {
      Button: {
        controlHeightLG: 48,
        borderRadiusLG: 18,
        fontWeight: 700,
      },
      Input: {
        controlHeightLG: 48,
        borderRadiusLG: 18,
      },
      InputNumber: {
        controlHeightLG: 48,
        borderRadiusLG: 18,
      },
      Select: {
        controlHeightLG: 48,
        borderRadiusLG: 18,
      },
      Modal: {
        borderRadiusLG: 28,
      },
      Card: {
        borderRadiusLG: 24,
      },
    },
  },
};

const adminTheme: SurfaceThemePreset = {
  id: 'admin',
  label: 'Signal Atlas Admin',
  uiUxProMaxStyle: 'Control Gazette + Studio Operations Wall',
  uiUxProMaxPattern: 'Dark navigation spine with paper analytics sheets and signal ribbons',
  bodyClassName: 'surface-admin',
  loader: {
    shellBackground:
      'radial-gradient(circle at 10% 10%, rgba(199, 116, 68, 0.14), transparent 24%), radial-gradient(circle at 88% 10%, rgba(46, 111, 206, 0.12), transparent 22%), linear-gradient(180deg, #f4eee4 0%, #efe8dd 58%, #e6ddcf 100%)',
    cardBackground:
      'linear-gradient(180deg, rgba(255, 250, 242, 0.98), rgba(245, 237, 226, 0.96))',
    borderColor: 'rgba(46, 111, 206, 0.16)',
    accentBackground: 'rgba(199, 116, 68, 0.12)',
    titleColor: '#1d2128',
    subtitleColor: '#5f5a52',
  },
  antdTheme: {
    algorithm: theme.defaultAlgorithm,
    token: {
      colorPrimary: '#2e6fce',
      colorInfo: '#2e6fce',
      colorSuccess: '#4f8c6a',
      colorWarning: '#cb7b43',
      colorError: '#ad3b3b',
      colorBgBase: '#f4eee4',
      colorBgContainer: '#fffaf2',
      colorBgElevated: '#ffffff',
      colorText: '#1d2128',
      colorTextSecondary: '#5f5a52',
      colorBorder: '#e2d7c8',
      borderRadius: 14,
      borderRadiusLG: 20,
      boxShadowSecondary: '0 20px 44px rgba(48, 40, 31, 0.10)',
      fontFamily: uiProSansFont,
    },
    components: {
      Button: {
        controlHeightLG: 44,
        borderRadiusLG: 14,
        fontWeight: 600,
      },
      Card: {
        borderRadiusLG: 18,
      },
      Layout: {
        headerBg: '#fbfaf6',
        bodyBg: '#f6f2ea',
        siderBg: '#161513',
      },
      Input: {
        borderRadiusLG: 14,
      },
      Select: {
        borderRadiusLG: 14,
      },
    },
  },
};

export const surfaceThemePresets: Record<SurfaceThemeId, SurfaceThemePreset> = {
  desktop: desktopTheme,
  mobile: mobileTheme,
  admin: adminTheme,
};

export function getSurfaceThemePreset(surface: SurfaceThemeId): SurfaceThemePreset {
  return surfaceThemePresets[surface];
}

export function getSurfaceAntdTheme(surface: SurfaceThemeId): ThemeConfig {
  return surfaceThemePresets[surface].antdTheme;
}

export function getSurfaceLoaderTheme(surface: SurfaceThemeId): LoaderTheme {
  return surfaceThemePresets[surface].loader;
}
