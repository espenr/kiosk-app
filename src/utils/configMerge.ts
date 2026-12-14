import { DEFAULT_DESTINATION_FILTER } from './destinationFilter';
import type { DestinationFilter } from './destinationFilter';

// Kiosk configuration for API integrations and settings
export interface KioskConfig {
  location: {
    latitude: number;
    longitude: number;
    stopPlaceIds: string[]; // Entur stop IDs (NSR:StopPlace:xxxxx)
    stopPlaceName?: string; // Cached stop name for display
  };
  apiKeys: {
    tibber: string;
  };
  electricity: {
    gridFee: {
      day: number;   // Day rate (06:00-22:00) in kr/kWh
      night: number; // Night rate (22:00-06:00) in kr/kWh
    };
  };
  photos: {
    sharedAlbumUrl: string;
    interval: number; // seconds between slides
  };
  calendar: {
    serviceAccountKey?: string; // base64-encoded JSON key (only in authenticated config)
    calendars: CalendarSource[];
    configured?: boolean; // Whether service account is configured (from public config)
  };
  transport?: {
    // Missing = DEFAULT_DESTINATION_FILTER, null = explicitly turned off
    destinationFilter?: DestinationFilter | null;
  };
  lastModified?: number; // Unix timestamp (ms) for conflict detection
}

// Individual calendar source (one per family member)
export interface CalendarSource {
  id: string;           // Google Calendar ID (email or group ID)
  name: string;         // Display name (e.g., "Pappa", "Mamma", "Emma", "Noah")
  color: string;        // Hex color (e.g., "#4285f4")
  icon?: string;        // Optional emoji icon (e.g., "👨", "👩", "👧", "👦")
}

// Default configuration (Trondheim area - Planetringen)
export const defaultConfig: KioskConfig = {
  location: {
    latitude: 63.4325,
    longitude: 10.6379,
    stopPlaceIds: [
      'NSR:StopPlace:41589', // Planetringen
    ],
  },
  apiKeys: {
    tibber: '',
  },
  electricity: {
    gridFee: {
      day: 0.3604,   // Tensio Malvik day rate (06:00-22:00)
      night: 0.2292, // Tensio Malvik night rate (22:00-06:00)
    },
  },
  photos: {
    sharedAlbumUrl: '',
    interval: 30,
  },
  calendar: {
    serviceAccountKey: undefined,
    calendars: [],
    configured: false,
  },
  transport: {
    destinationFilter: DEFAULT_DESTINATION_FILTER, // see destinationFilter.ts
  },
};

// Remove undefined values from an object (shallow)
export function removeUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined)
  ) as Partial<T>;
}

// Deep merge stored config with defaults to ensure all nested properties exist
// Filters out undefined values so they don't overwrite defaults
// (null is kept: transport.destinationFilter = null means "filter off")
export function mergeWithDefaults(stored: Partial<KioskConfig>): KioskConfig {
  const merged = {
    location: {
      ...defaultConfig.location,
      ...(stored.location ? removeUndefined(stored.location) : {}),
    },
    apiKeys: {
      ...defaultConfig.apiKeys,
      ...(stored.apiKeys ? removeUndefined(stored.apiKeys) : {}),
    },
    electricity: {
      ...defaultConfig.electricity,
      ...(stored.electricity ? removeUndefined(stored.electricity) : {}),
    },
    photos: {
      ...defaultConfig.photos,
      ...(stored.photos ? removeUndefined(stored.photos) : {}),
    },
    calendar: {
      ...defaultConfig.calendar,
      ...(stored.calendar ? removeUndefined(stored.calendar) : {}),
      // calendars array is already included in the spread above - no override needed
    },
    transport: {
      ...defaultConfig.transport,
      ...(stored.transport ? removeUndefined(stored.transport) : {}),
    },
  };

  // Migration: If old config has multiple stops, use first one
  if (merged.location.stopPlaceIds.length > 1) {
    console.log('[ConfigContext] Migrating to single stop from', merged.location.stopPlaceIds.length, 'stops');
    merged.location.stopPlaceIds = [merged.location.stopPlaceIds[0]];
  }

  // Migration: Convert old single gridFee to day/night structure
  const oldGridFee = (stored.electricity as { gridFee?: unknown } | undefined)?.gridFee;
  if (typeof oldGridFee === 'number') {
    console.log('[ConfigContext] Migrating single gridFee', oldGridFee, 'to day/night structure');
    merged.electricity.gridFee = {
      day: oldGridFee,
      night: oldGridFee * 0.636, // Estimate night rate as ~63.6% of day rate (based on Tensio rates)
    };
  }

  return merged;
}

/**
 * Merge config from the server (/api/config/public) with localStorage.
 *
 * The server wins for every key it sends. `calendar` and `transport` come
 * only from the server: if the server has none, the default applies, never a
 * stale copy in localStorage (that once kept calendar colours from updating
 * and an old bus filter alive after the default changed).
 */
export function mergeServerConfig(
  stored: Partial<KioskConfig>,
  serverConfig: Partial<KioskConfig>
): KioskConfig {
  return mergeWithDefaults({
    ...stored,
    ...serverConfig,
    calendar: serverConfig.calendar ?? defaultConfig.calendar,
    transport: serverConfig.transport,
  });
}
