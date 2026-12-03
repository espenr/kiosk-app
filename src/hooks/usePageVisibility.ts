import { useEffect, useRef } from 'react';

export interface PageVisibilityOptions {
  /** If set, reload the page when it becomes visible after being hidden longer than this. */
  reloadAfterHiddenMs?: number;
}

/**
 * Reloads the page after it has been hidden for a long time (background tab, browser
 * window minimised). On the Pi this never fires: CEC standby only switches the TV
 * panel off, so the page is never hidden.
 */
export function usePageVisibility(options: PageVisibilityOptions = {}) {
  const hiddenAtRef = useRef<number | null>(document.hidden ? Date.now() : null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const handleVisibilityChange = () => {
      const { reloadAfterHiddenMs } = optionsRef.current;

      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        console.log('[PageVisibility] Page hidden');
        return;
      }

      const hiddenForMs = hiddenAtRef.current === null ? 0 : Date.now() - hiddenAtRef.current;
      hiddenAtRef.current = null;
      console.log(`[PageVisibility] Page visible (was hidden for ${Math.round(hiddenForMs / 1000)}s)`);

      if (reloadAfterHiddenMs !== undefined && hiddenForMs > reloadAfterHiddenMs) {
        console.warn('[PageVisibility] Hidden longer than reload threshold, reloading page for fresh start');
        setTimeout(() => window.location.reload(), 1000);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);
}
