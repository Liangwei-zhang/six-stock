import { useEffect } from 'react';

import type { SurfaceThemeId } from '../core/uiproTheme';
import { getSurfaceThemePreset } from '../core/uiproTheme';

export function useSurfaceTheme(surface: SurfaceThemeId, extraBodyClasses: string[] = []): void {
  const bodyClassNames = [getSurfaceThemePreset(surface).bodyClassName, ...extraBodyClasses].filter(Boolean);
  const signature = bodyClassNames.join('|');

  useEffect(() => {
    const previousSurface = document.documentElement.getAttribute('data-uipro-surface');
    const previousFlags = bodyClassNames.map((className) => ({
      className,
      existed: document.body.classList.contains(className),
    }));

    document.documentElement.setAttribute('data-uipro-surface', surface);
    bodyClassNames.forEach((className) => document.body.classList.add(className));

    return () => {
      previousFlags.forEach(({ className, existed }) => {
        if (!existed) {
          document.body.classList.remove(className);
        }
      });

      if (previousSurface === null) {
        document.documentElement.removeAttribute('data-uipro-surface');
      } else {
        document.documentElement.setAttribute('data-uipro-surface', previousSurface);
      }
    };
  }, [surface, signature]);
}