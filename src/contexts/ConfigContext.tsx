import { createContext, ReactNode, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { STORAGE_KEYS, loadFromStorage, saveToStorage } from '../utils/storage';
import { getConfig, getPublicConfig, autoSaveConfig } from '../services/auth';
import { invalidateCalendarCache } from '../hooks/useCalendar';
import { useConfigUpdates } from '../hooks/useConfigUpdates';
import { defaultConfig, mergeWithDefaults, mergeServerConfig } from '../utils/configMerge';
import type { KioskConfig } from '../utils/configMerge';

// Types live in utils/configMerge.ts (pure module); re-exported for existing import sites
export type { KioskConfig, CalendarSource } from '../utils/configMerge';

interface ConfigContextType {
  config: KioskConfig;
  updateConfig: (updates: Partial<KioskConfig>) => void;
  updateLocation: (location: Partial<KioskConfig['location']>) => void;
  updateApiKeys: (apiKeys: Partial<KioskConfig['apiKeys']>) => void;
  updateElectricity: (electricity: Partial<KioskConfig['electricity']>) => void;
  updatePhotos: (photos: Partial<KioskConfig['photos']>) => void;
  updateCalendar: (calendar: Partial<KioskConfig['calendar']>) => void;
  updateTransport: (transport: Partial<KioskConfig['transport']>) => void;
  isConfigured: boolean;
  isServerBacked: boolean;
  /** force: sync even while isDirty, e.g. right after a successful PIN save */
  syncWithServer: (options?: { force?: boolean }) => Promise<void>;
  setIsDirty: (dirty: boolean) => void; // Blocks auto-save during user editing
}

const ConfigContext = createContext<ConfigContextType>({
  config: defaultConfig,
  updateConfig: () => {},
  updateLocation: () => {},
  updateApiKeys: () => {},
  updateElectricity: () => {},
  updatePhotos: () => {},
  updateCalendar: () => {},
  updateTransport: () => {},
  isConfigured: false,
  isServerBacked: false,
  syncWithServer: async () => {},
  setIsDirty: () => {},
});

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<KioskConfig>(() => {
    const stored = loadFromStorage<Partial<KioskConfig>>(STORAGE_KEYS.CONFIG, {});
    return mergeWithDefaults(stored);
  });

  const [isServerBacked, setIsServerBacked] = useState(false);
  const [isDirty, setIsDirty] = useState(false); // Blocks auto-save during user editing
  const autoSaveTimeoutRef = useRef<number | null>(null);
  const isServerUpdateRef = useRef(false); // Prevents auto-save loop from server updates
  // lastModified of the last public config applied on the dashboard. mergeWithDefaults
  // drops lastModified, so without this every SSE event and poll looked like a change
  // and reloaded the config (and refetched Entur) every 10 s. It is kept out of `config`
  // on purpose: auto-save skips a config without lastModified, and only an authenticated
  // config (with its secrets) may carry one.
  const serverTimestampRef = useRef(0);
  const [currentPath, setCurrentPath] = useState(window.location.pathname);

  // Track route changes for SSE enablement
  useEffect(() => {
    const handleLocationChange = () => {
      setCurrentPath(window.location.pathname);
    };

    // Listen for popstate (browser back/forward buttons)
    window.addEventListener('popstate', handleLocationChange);

    // Listen for pushState/replaceState (programmatic navigation)
    const originalPushState = window.history.pushState;
    const originalReplaceState = window.history.replaceState;

    window.history.pushState = function (...args) {
      originalPushState.apply(this, args);
      handleLocationChange();
    };

    window.history.replaceState = function (...args) {
      originalReplaceState.apply(this, args);
      handleLocationChange();
    };

    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      window.history.pushState = originalPushState;
      window.history.replaceState = originalReplaceState;
    };
  }, []);

  // Determine if we're on a dashboard route (not admin)
  const isAdminRoute = useMemo(() => currentPath.startsWith('/admin'), [currentPath]);

  // Handle SSE config update notifications
  const handleConfigUpdate = useCallback(async (serverTimestamp: number) => {
    const currentTimestamp = serverTimestampRef.current;

    // Reload on any change. Not only on a newer timestamp: the Pi has no RTC, so a save
    // made before NTP sync after a power cut can carry an older one
    if (serverTimestamp === currentTimestamp) {
      console.log('[ConfigContext] Ignoring SSE update (timestamp unchanged)', {
        current: currentTimestamp,
        server: serverTimestamp,
      });
      return;
    }

    console.log('[ConfigContext] Config updated on server, reloading via SSE', {
      current: currentTimestamp,
      server: serverTimestamp,
    });

    try {
      const publicConfig = await getPublicConfig();
      // A late event (e.g. after a reconnect catch-up already applied this config)
      // must not reload and refetch for nothing
      if ((publicConfig.lastModified || 0) === serverTimestampRef.current) return;
      const stored = loadFromStorage<Partial<KioskConfig>>(STORAGE_KEYS.CONFIG, {});

      // Server calendar and transport override localStorage
      const merged = mergeServerConfig(stored, publicConfig);

      // Mark this as a server update to prevent auto-save loop
      // Flag will be reset by auto-save useEffect when it sees this update
      isServerUpdateRef.current = true;
      setConfig(merged);
      serverTimestampRef.current = publicConfig.lastModified || 0;

      // Invalidate calendar cache to force re-fetch with new credentials
      invalidateCalendarCache();
    } catch (err) {
      console.error('[ConfigContext] Failed to reload config after SSE update:', err);
    }
  }, []);

  // Enable SSE only on dashboard routes (not admin)
  const sseEnabled = !isAdminRoute && isServerBacked;

  useEffect(() => {
    console.log('[ConfigContext] SSE status:', {
      enabled: sseEnabled,
      isAdminRoute,
      isServerBacked,
      currentPath,
    });
  }, [sseEnabled, isAdminRoute, isServerBacked, currentPath]);

  const { connected: sseConnected } = useConfigUpdates({
    onUpdate: handleConfigUpdate,
    enabled: sseEnabled,
  });

  // Try to load from server on mount
  useEffect(() => {
    const loadFromServer = async () => {
      const currentPath = window.location.pathname;
      const isAdminRoute = currentPath.startsWith('/admin');

      // Routes that don't require authentication
      const publicAdminRoutes = ['/admin/login', '/admin/setup', '/admin/recovery'];
      const isPublicAdminRoute = publicAdminRoutes.some(route => currentPath.startsWith(route));

      // Only try authenticated config on admin routes
      if (isAdminRoute) {
        try {
          const serverConfig = await getConfig();
          console.log('[ConfigContext] Loaded config from server (authenticated)');
          isServerUpdateRef.current = true; // Prevent auto-save on initial load
          setConfig(serverConfig);
          setIsServerBacked(true);
          return; // Success, no need for fallback
        } catch {
          // Auth failed on admin route
          console.log('[ConfigContext] Auth failed on admin route');

          // Redirect to login if on a protected admin route
          if (!isPublicAdminRoute) {
            console.log('[ConfigContext] Redirecting to login (session expired)');
            window.location.href = '/admin/login';
            return;
          }

          // Public admin routes (login, setup, recovery) can continue to load public config
          console.log('[ConfigContext] On public admin route, falling back to public config');
        }
      }

      // For dashboard or if admin auth failed, load public config
      try {
        const publicConfig = await getPublicConfig();
        console.log('[ConfigContext] Loaded public config from server');
        // Merge public config with localStorage for missing fields
        const stored = loadFromStorage<Partial<KioskConfig>>(STORAGE_KEYS.CONFIG, {});

        // CRITICAL: Server calendar and transport override localStorage
        // This fixes the bug where calendar colors would revert after page reload
        // and a stale bus filter in localStorage beat the default
        const merged = mergeServerConfig(stored, publicConfig);

        // Compare timestamps for migration from localStorage → server
        const storedTimestamp = stored.lastModified || 0;
        const serverTimestamp = (publicConfig as Partial<KioskConfig>).lastModified || 0;

        if (storedTimestamp > serverTimestamp && Object.keys(stored).length > 0) {
          console.log('[ConfigContext] localStorage is newer than server, may need migration', {
            stored: storedTimestamp,
            server: serverTimestamp,
          });
          // Note: Migration will happen when user next saves in admin view
        }

        // Mark this as a server update to prevent auto-save loop
        isServerUpdateRef.current = true;
        setConfig(merged);
        serverTimestampRef.current = publicConfig.lastModified || 0;
        setIsServerBacked(true);

        // Reset flag after state update
        setTimeout(() => {
          isServerUpdateRef.current = false;
        }, 100);
      } catch {
        // Server not available - fall back to localStorage
        console.log('[ConfigContext] Server unavailable, using localStorage fallback');
        setIsServerBacked(false);
      }
    };

    loadFromServer();
  }, []);

  // Polling fallback on the dashboard: runs every 10 s only while SSE is not
  // connected. When SSE (re)connects, check once to catch updates missed meanwhile.
  useEffect(() => {
    // Only on dashboard, not in admin
    if (isAdminRoute || !isServerBacked) {
      return;
    }

    const pollInterval = 10000; // 10 seconds

    const pollForUpdates = async () => {
      try {
        const publicConfig = await getPublicConfig();
        const serverTimestamp = (publicConfig as Partial<KioskConfig>).lastModified || 0;
        const currentTimestamp = serverTimestampRef.current;
        const needsUpdate = serverTimestamp !== currentTimestamp;

        console.log('[ConfigContext] Polling for updates', {
          current: currentTimestamp,
          server: serverTimestamp,
          needsUpdate,
        });

        // If the server config changed (see the SSE handler for why not only "newer"), update
        if (needsUpdate) {
          console.log('[ConfigContext] Config updated on server, reloading');
          const stored = loadFromStorage<Partial<KioskConfig>>(STORAGE_KEYS.CONFIG, {});

          // Server calendar and transport override localStorage (same as initial load)
          const merged = mergeServerConfig(stored, publicConfig);

          // Mark this as a server update to prevent auto-save loop
          // Flag will be reset by auto-save useEffect when it sees this update
          isServerUpdateRef.current = true;
          setConfig(merged);
          serverTimestampRef.current = serverTimestamp;

          // Invalidate calendar cache to force re-fetch with new credentials
          invalidateCalendarCache();
        }
      } catch (err) {
        console.error('[ConfigContext] Poll failed:', err);
      }
    };

    if (sseConnected) {
      pollForUpdates();
      return;
    }

    console.log('[ConfigContext] SSE not connected, polling every 10 s as fallback');
    const intervalId = setInterval(pollForUpdates, pollInterval);
    return () => clearInterval(intervalId);
  }, [isAdminRoute, isServerBacked, sseConnected]);

  // Save to localStorage when config changes (fallback only)
  useEffect(() => {
    if (!isServerBacked) {
      saveToStorage(STORAGE_KEYS.CONFIG, config);
    }
  }, [config, isServerBacked]);

  // Auto-save to server when config changes (debounced, respects dirty flag)
  useEffect(() => {
    // Skip if this config change came from a server update (SSE or polling)
    if (isServerUpdateRef.current) {
      isServerUpdateRef.current = false; // Reset flag for next change
      return;
    }

    // Only auto-save in admin view, not on dashboard
    if (!isAdminRoute) {
      return;
    }

    // Only auto-save if server-backed, not during user editing, and not on initial mount
    if (!isServerBacked || isDirty) {
      return;
    }

    // Skip if this is the initial default config (no timestamp yet)
    if (!config.lastModified) {
      return;
    }

    // Clear existing timeout
    if (autoSaveTimeoutRef.current !== null) {
      window.clearTimeout(autoSaveTimeoutRef.current);
    }

    // Debounce auto-save by 1 second
    autoSaveTimeoutRef.current = window.setTimeout(() => {
      autoSaveConfig(config)
        .then((updatedConfig) => {
          console.log('[ConfigContext] Auto-saved config to server', {
            timestamp: updatedConfig.lastModified,
          });
          // Update local config with server's timestamp
          // Mark as server update to prevent auto-save loop
          isServerUpdateRef.current = true;
          setConfig(updatedConfig);
        })
        .catch((err) => {
          console.error('[ConfigContext] Auto-save failed:', err);
          // Fall back to localStorage on error
          setIsServerBacked(false);
        });
    }, 1000);

    // Cleanup timeout on unmount
    return () => {
      if (autoSaveTimeoutRef.current !== null) {
        window.clearTimeout(autoSaveTimeoutRef.current);
      }
    };
  }, [config, isServerBacked, isDirty, isAdminRoute]);

  const updateConfig = (updates: Partial<KioskConfig>) => {
    setConfig(prev => ({ ...prev, ...updates }));
  };

  const updateLocation = (location: Partial<KioskConfig['location']>) => {
    setConfig(prev => ({
      ...prev,
      location: { ...prev.location, ...location },
    }));
  };

  const updateApiKeys = (apiKeys: Partial<KioskConfig['apiKeys']>) => {
    setConfig(prev => ({
      ...prev,
      apiKeys: { ...prev.apiKeys, ...apiKeys },
    }));
  };

  const updateElectricity = (electricity: Partial<KioskConfig['electricity']>) => {
    setConfig(prev => ({
      ...prev,
      electricity: { ...prev.electricity, ...electricity },
    }));
  };

  const updatePhotos = (photos: Partial<KioskConfig['photos']>) => {
    setConfig(prev => ({
      ...prev,
      photos: { ...prev.photos, ...photos },
    }));
  };

  const updateCalendar = (calendar: Partial<KioskConfig['calendar']>) => {
    setConfig(prev => ({
      ...prev,
      calendar: { ...prev.calendar, ...calendar },
    }));
  };

  const updateTransport = (transport: Partial<KioskConfig['transport']>) => {
    setConfig(prev => ({
      ...prev,
      transport: { ...prev.transport, ...transport },
    }));
  };

  // Sync config from server (respects dirty flag to avoid overwriting user edits)
  const syncWithServer = async ({ force = false }: { force?: boolean } = {}) => {
    // Block sync during user editing to prevent race conditions
    if (isDirty && !force) {
      console.log('[ConfigContext] Skipping sync (user is editing)');
      return;
    }

    try {
      const serverConfig = await getConfig();

      // Compare timestamps for conflict detection
      const currentTimestamp = config.lastModified || 0;
      const serverTimestamp = serverConfig.lastModified || 0;

      if (currentTimestamp > serverTimestamp) {
        // Local config is newer - log conflict but allow override
        console.warn('[ConfigContext] Local config is newer than server', {
          local: currentTimestamp,
          server: serverTimestamp,
          diff: currentTimestamp - serverTimestamp,
        });
        // Still use server config since syncWithServer was explicitly called
      } else if (serverTimestamp > currentTimestamp) {
        console.log('[ConfigContext] Server config is newer', {
          local: currentTimestamp,
          server: serverTimestamp,
          diff: serverTimestamp - currentTimestamp,
        });
      }

      console.log('[ConfigContext] Synced config from server');

      // Invalidate calendar cache when config changes
      invalidateCalendarCache();

      // Mark as server update to prevent auto-save loop
      isServerUpdateRef.current = true;
      setConfig(serverConfig);
      setIsServerBacked(true);
    } catch (err) {
      console.error('[ConfigContext] Failed to sync with server:', err);
      // Keep current config and fallback to localStorage
      setIsServerBacked(false);
    }
  };

  // Check if minimum required settings are configured
  const isConfigured = config.location.stopPlaceIds.length > 0;

  return (
    <ConfigContext.Provider
      value={{
        config,
        updateConfig,
        updateLocation,
        updateApiKeys,
        updateElectricity,
        updatePhotos,
        updateCalendar,
        updateTransport,
        isConfigured,
        isServerBacked,
        syncWithServer,
        setIsDirty,
      }}
    >
      {children}
    </ConfigContext.Provider>
  );
}

export const useConfig = () => useContext(ConfigContext);
