import React, { createContext, useContext, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
}

type InstallPromptOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface InstallEnvironment {
  browserLabel: string;
  isIos: boolean;
  isAndroid: boolean;
  isSafari: boolean;
  isChrome: boolean;
  isFirefox: boolean;
}

interface InstallPromptContextValue extends InstallEnvironment {
  isInstalled: boolean;
  canPrompt: boolean;
  supportsInstall: boolean;
  promptInstall: () => Promise<InstallPromptOutcome>;
}

type StandaloneNavigator = Navigator & {
  standalone?: boolean;
};

export function detectInstallEnvironment(userAgent: string): InstallEnvironment {
  const ua = userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isFirefox = /Firefox|FxiOS/i.test(ua);
  const isEdge = /Edg/i.test(ua);
  const isOpera = /OPR|Opera/i.test(ua);
  const isChrome = /Chrome|CriOS/i.test(ua) && !isFirefox && !isEdge && !isOpera;
  const isSafari = /Safari/i.test(ua) && !isChrome && !isFirefox && !isEdge && !isOpera;

  let browserLabel = '目前瀏覽器';
  if (isIos && isSafari) browserLabel = 'iPhone Safari';
  else if (isIos && isChrome) browserLabel = 'iPhone Chrome';
  else if (isIos && isFirefox) browserLabel = 'iPhone Firefox';
  else if (isFirefox) browserLabel = 'Firefox';
  else if (isChrome) browserLabel = 'Chrome';
  else if (isSafari) browserLabel = 'Safari';
  else if (isAndroid) browserLabel = 'Android 瀏覽器';

  return {
    browserLabel,
    isIos,
    isAndroid,
    isSafari,
    isChrome,
    isFirefox,
  };
}

const defaultEnvironment = detectInstallEnvironment('');

const InstallPromptContext = createContext<InstallPromptContextValue>({
  ...defaultEnvironment,
  isInstalled: false,
  canPrompt: false,
  supportsInstall: false,
  promptInstall: async () => 'unavailable',
});

function resolveInstalledState(): boolean {
  if (typeof window === 'undefined') return false;
  const standaloneNavigator = navigator as StandaloneNavigator;
  return window.matchMedia('(display-mode: standalone)').matches || Boolean(standaloneNavigator.standalone);
}

export function InstallPromptProvider({ children }: { children: React.ReactNode }) {
  const [environment, setEnvironment] = useState<InstallEnvironment>(() => detectInstallEnvironment(typeof navigator === 'undefined' ? '' : navigator.userAgent));
  const [isInstalled, setIsInstalled] = useState(() => resolveInstalledState());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    setEnvironment(detectInstallEnvironment(navigator.userAgent));

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleStandaloneChange = () => {
      const nextInstalled = resolveInstalledState();
      setIsInstalled(nextInstalled);
      if (nextInstalled) {
        setDeferredPrompt(null);
      }
    };

    const handleBeforeInstallPrompt = (event: Event) => {
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt as EventListener);
    window.addEventListener('appinstalled', handleAppInstalled);

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleStandaloneChange);
    } else {
      mediaQuery.addListener(handleStandaloneChange);
    }

    if (window.isSecureContext && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then(existing => existing ?? navigator.serviceWorker.register('/push-sw.js'))
        .catch(() => undefined);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt as EventListener);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', handleStandaloneChange);
      } else {
        mediaQuery.removeListener(handleStandaloneChange);
      }
    };
  }, []);

  const promptInstall = async (): Promise<InstallPromptOutcome> => {
    if (!deferredPrompt) return 'unavailable';

    const promptEvent = deferredPrompt;
    setDeferredPrompt(null);
    await promptEvent.prompt();

    try {
      const choice = await promptEvent.userChoice;
      return choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch {
      return 'dismissed';
    }
  };

  return (
    <InstallPromptContext.Provider
      value={{
        ...environment,
        isInstalled,
        canPrompt: Boolean(deferredPrompt),
        supportsInstall: isInstalled || Boolean(deferredPrompt) || environment.isIos || environment.isAndroid,
        promptInstall,
      }}
    >
      {children}
    </InstallPromptContext.Provider>
  );
}

export function useInstallPrompt(): InstallPromptContextValue {
  return useContext(InstallPromptContext);
}