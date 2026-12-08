import { useEffect } from 'react';

/**
 * Keeps root visual-viewport CSS custom properties synced for mobile overlays:
 * - `--cedar-vvh`: current visual viewport height in `px`
 * - `--cedar-kb-inset`: virtual keyboard inset (`max(0, innerHeight - vvh - offsetTop)`) in `px`
 *
 * Safe no-op in SSR, jsdom, and engines without `window.visualViewport`.
 */
export function useVisualViewportCssVars(): void {
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      !window.visualViewport
    ) {
      return undefined;
    }

    const viewport = window.visualViewport;
    const rootStyle = document.documentElement.style;
    let frameId: number | null = null;
    let lastVvh = '';
    let lastKbInset = '';

    const sync = () => {
      const vvhPx = Math.max(0, Math.round(viewport.height));
      const kbInsetPx = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
      );
      const nextVvh = `${vvhPx}px`;
      const nextKbInset = `${kbInsetPx}px`;

      if (nextVvh !== lastVvh) {
        lastVvh = nextVvh;
        rootStyle.setProperty('--cedar-vvh', nextVvh);
      }
      if (nextKbInset !== lastKbInset) {
        lastKbInset = nextKbInset;
        rootStyle.setProperty('--cedar-kb-inset', nextKbInset);
      }
    };

    const scheduleSync = () => {
      if (frameId !== null) {
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        sync();
      });
    };

    sync();
    viewport.addEventListener('resize', scheduleSync);
    viewport.addEventListener('scroll', scheduleSync);
    window.addEventListener('resize', scheduleSync);

    return () => {
      viewport.removeEventListener('resize', scheduleSync);
      viewport.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', scheduleSync);
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      rootStyle.removeProperty('--cedar-vvh');
      rootStyle.removeProperty('--cedar-kb-inset');
    };
  }, []);
}
