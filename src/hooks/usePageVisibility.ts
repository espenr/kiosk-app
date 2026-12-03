import { useEffect, useRef } from 'react';

export interface PageVisibilityOptions {
  /** Called when the page becomes visible; receives how long it was hidden (ms). */
  onVisible?: (hiddenForMs: number) => void;
  onHidden?: () => void;
  /** If set, reload the page when it becomes visible after being hidden longer than this. */
  reloadAfterHiddenMs?: number;
}

/**
 * Hook to detect page visibility changes (tab focus, screen wake, etc.)
 */
export function usePageVisibility(options: PageVisibilityOptions = {}) {
  const hiddenAtRef = useRef<number | null>(document.hidden ? Date.now() : null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const handleVisibilityChange = () => {
      const { onVisible, onHidden, reloadAfterHiddenMs } = optionsRef.current;

      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        console.log('[PageVisibility] Page hidden');
        onHidden?.();
        return;
      }

      const hiddenForMs = hiddenAtRef.current === null ? 0 : Date.now() - hiddenAtRef.current;
      hiddenAtRef.current = null;
      console.log(`[PageVisibility] Page visible (was hidden for ${Math.round(hiddenForMs / 1000)}s)`);
      onVisible?.(hiddenForMs);

      if (reloadAfterHiddenMs !== undefined && hiddenForMs > reloadAfterHiddenMs) {
        console.warn('[PageVisibility] Hidden longer than reload threshold, reloading page for fresh start');
        setTimeout(() => window.location.reload(), 1000);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);
}
