/**
 * In-memory cache for photo URLs
 *
 * iCloud asset URLs live 20 minutes, so the cache is driven by the URL expiry
 * (`urlsExpireAt`, local clock) instead of a fixed TTL:
 * - fresh until `refreshAt` = urlsExpireAt − 5 min, clamped to [now + 60 s, now + 45 min]
 *   and never later than `hardExpiry`
 * - stale after that: still served, while the caller starts a background refresh
 * - never served from `hardExpiry` = urlsExpireAt − 60 s on; callers must wait for a fetch
 * - never served for a different album URL than it was fetched from
 */

import type { CacheEntry, Photo } from './types.js';

const REFRESH_LEAD_MS = 5 * 60 * 1000;
export const HARD_EXPIRY_MARGIN_MS = 60 * 1000;
const MIN_REFRESH_DELAY_MS = 60 * 1000;
const MAX_REFRESH_DELAY_MS = 45 * 60 * 1000;

let cache: CacheEntry<Photo[]> | null = null;

/**
 * Get cached photos if their URLs are still usable.
 * Returns null if the cache is empty, holds another album, or the URLs are about to expire.
 */
export function getCachedPhotos(albumUrl: string): { photos: Photo[]; isStale: boolean } | null {
  if (!cache || cache.albumUrl !== albumUrl) {
    return null;
  }

  const now = Date.now();
  if (now >= cache.hardExpiry) {
    return null;
  }

  return { photos: cache.data, isStale: now >= cache.refreshAt };
}

/**
 * Store photos in cache
 * @param urlsExpireAt local-clock epoch ms at which the earliest URL expires
 * @param albumUrl album the photos were fetched from
 */
export function setCachedPhotos(photos: Photo[], urlsExpireAt: number, albumUrl: string): void {
  const now = Date.now();
  const hardExpiry = urlsExpireAt - HARD_EXPIRY_MARGIN_MS;
  const preferred = Math.min(
    Math.max(urlsExpireAt - REFRESH_LEAD_MS, now + MIN_REFRESH_DELAY_MS),
    now + MAX_REFRESH_DELAY_MS,
  );
  cache = {
    data: photos,
    albumUrl,
    timestamp: now,
    refreshAt: Math.min(preferred, hardExpiry),
    hardExpiry,
    urlsExpireAt,
  };
}

/**
 * Get cache metadata. Times are epoch ms (local clock), null with no cache.
 */
export function getCacheInfo(): {
  age: number | null;
  photoCount: number;
  refreshAt: number | null;
  urlsExpireAt: number | null;
} {
  if (!cache) {
    return { age: null, photoCount: 0, refreshAt: null, urlsExpireAt: null };
  }

  return {
    age: Math.floor((Date.now() - cache.timestamp) / 1000),
    photoCount: cache.data.length,
    refreshAt: cache.refreshAt,
    urlsExpireAt: cache.urlsExpireAt,
  };
}

/**
 * Clear the cache (useful for testing)
 */
export function clearCache(): void {
  cache = null;
}
