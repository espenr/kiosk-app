/**
 * Shared types for the photo proxy server
 */

export interface Photo {
  /** iCloud photoGuid */
  id: string;
  url: string;
}

/** Result of one full iCloud fetch */
export interface PhotoFetchResult {
  photos: Photo[];
  /** Local-clock epoch ms at which the earliest of the returned URLs stops working */
  urlsExpireAt: number;
}

export interface PhotosResponse {
  photos: Photo[];
  cached: boolean;
  /** ISO time of the backend's next planned refresh */
  expiresAt: string;
  /** ISO time (local clock) at which the earliest returned URL expires */
  urlsExpireAt: string;
}

export interface HealthResponse {
  status: 'ok' | 'error';
  uptime: number;
  cacheAge: number | null;
  photoCount: number;
  /** ISO time (local clock) at which the cached URLs expire, or null with no cache */
  photosExpireAt: string | null;
}

export interface CacheEntry<T> {
  data: T;
  /** Album the entry was fetched from; another album URL is a cache miss */
  albumUrl: string;
  /** When the entry was stored (epoch ms) */
  timestamp: number;
  /** After this the entry is stale: still served, but a background refresh starts */
  refreshAt: number;
  /** After this the entry is never served (URLs are about to die) */
  hardExpiry: number;
  /** Local-clock expiry of the earliest URL in the entry */
  urlsExpireAt: number;
}

/** One size variant of a webstream photo. iCloud sends every number as a string. */
export interface ICloudDerivative {
  fileSize?: string;
  checksum?: string;
  width?: string;
  height?: string;
}

export interface ICloudWebstreamPhoto {
  photoGuid: string;
  batchGuid?: string;
  batchDateCreated?: string;
  dateCreated?: string;
  caption?: string;
  width?: string;
  height?: string;
  /** Present as "video" for videos only */
  mediaAssetType?: string;
  /** Keyed by size key (e.g. "PosterFrame" for a video's still image) */
  derivatives?: Record<string, ICloudDerivative>;
}

export interface ICloudWebstreamResponse {
  photos?: ICloudWebstreamPhoto[];
  'X-Apple-MMe-Host'?: string;
}

export interface ICloudAssetUrlItem {
  url_location: string;
  url_path: string;
  /** ISO time in iCloud's clock, e.g. "2026-12-03T21:19:17Z" */
  url_expiry?: string;
}

export interface ICloudAssetUrlsResponse {
  /** Keyed by derivative checksum */
  items?: Record<string, ICloudAssetUrlItem>;
}

/**
 * Admin authentication types
 */

export interface AuthData {
  pinHash: string; // scrypt hash of PIN (for verification)
  salt: string; // 32-byte salt for key derivation
  setupComplete: boolean;
  firstTimeCode?: string; // 6-char code during setup
  firstTimeCodeExpiry?: number; // Unix timestamp
}

export interface CalendarSource {
  id: string;
  name: string;
  color: string;
  icon?: string;
}

export interface KioskConfig {
  location: {
    latitude: number;
    longitude: number;
    stopPlaceIds: string[];
    stopPlaceName?: string;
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
    interval: number;
  };
  calendar: {
    serviceAccountKey?: string; // base64-encoded JSON key file
    calendars: CalendarSource[];
  };
  transport?: {
    // Missing = frontend default filter, null = explicitly turned off
    destinationFilter?: {
      mode: 'whitelist' | 'blacklist';
      destinations: string[];
    } | null;
  };
  lastModified?: number; // Unix timestamp (ms) for conflict detection
}

export interface AuthStatusResponse {
  setupComplete: boolean;
  authenticated?: boolean;
  requiresFirstTimeCode?: boolean;
  firstTimeCode?: string;
  codeExpired?: boolean;
}

export interface LoginRequest {
  pin: string;
}

export interface CompleteSetupRequest {
  code: string;
  pin: string;
  config: KioskConfig;
}

export interface UpdateConfigRequest {
  config: KioskConfig;
  pin: string;
}

export interface FactoryResetRequest {
  pin: string;
}

/**
 * Public config - safe to expose without authentication
 * Contains only non-sensitive data needed by the dashboard
 */
export interface PublicConfig {
  location: {
    latitude: number;
    longitude: number;
    stopPlaceIds: string[];
    stopPlaceName?: string;
  };
  apiKeys: {
    tibber: string; // Needed for dashboard electricity widget
  };
  electricity: {
    gridFee: {
      day: number;
      night: number;
    };
  };
  photos: {
    sharedAlbumUrl: string;
    interval: number;
  };
  calendar: {
    calendars: CalendarSource[]; // Calendar list is not sensitive (IDs are shareable)
    configured: boolean; // Whether service account is configured
  };
  transport?: {
    // Missing = frontend default filter, null = explicitly turned off
    destinationFilter?: {
      mode: 'whitelist' | 'blacklist';
      destinations: string[];
    } | null;
  };
  lastModified?: number; // Unix timestamp (ms) for SSE update detection
}
