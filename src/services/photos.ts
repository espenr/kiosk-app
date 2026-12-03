/**
 * Photos service for loading photo URLs from backend proxy
 *
 * The backend proxy fetches fresh URLs from the iCloud Shared Album API.
 * iCloud URLs expire, so the response says when to refetch (expiresAt) and
 * when the URLs stop working (urlsExpireAt).
 */

export interface Photo {
  /** Stable identity of the photo across URL renewals (missing from older backends) */
  id?: string;
  url: string;
}

export interface PhotosData {
  photos: Photo[];
  updatedAt: Date;
  cached?: boolean;
  /** When the backend plans its next refresh: refetch after this */
  expiresAt?: Date;
  /** Earliest expiry of the photo URLs in this list (local clock) */
  urlsExpireAt?: Date;
}

interface ApiPhoto {
  id?: unknown;
  url?: unknown;
}

interface ApiResponse {
  photos?: (ApiPhoto | null)[];
  cached?: boolean;
  expiresAt?: string;
  urlsExpireAt?: string;
  error?: string;
}

/** Each attempt is aborted after this long, so a hung request can't block refreshes */
const ATTEMPT_TIMEOUT = 15 * 1000;

/**
 * Fetch with exponential backoff retry logic.
 * maxRetries is the total number of attempts, so the defaults (3 attempts,
 * 2 s base) give 2 retries, waiting 2 s and then 4 s. Each attempt times out
 * after ATTEMPT_TIMEOUT.
 */
async function fetchWithRetry(
  url: string,
  maxRetries = 3,
  baseDelay = 2000
): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT);
    try {
      const response = await fetch(url, { signal: controller.signal });
      return response; // Success
    } catch (err) {
      lastError = err as Error;

      if (attempt < maxRetries - 1) {
        const delay = baseDelay * Math.pow(2, attempt); // 2s, then 4s (no wait after the last attempt)
        console.warn(
          `[Photos] Fetch failed (attempt ${attempt + 1}/${maxRetries}), retrying in ${delay}ms...`,
          err
        );
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError || new Error('Fetch failed after retries');
}

/**
 * Fetch photos from the backend proxy API.
 *
 * There is deliberately no static fallback: iCloud photo URLs expire, and a
 * list without expiry information would only yield dead URLs. On failure this
 * throws and the caller keeps showing what it already has.
 */
export async function fetchPhotos(): Promise<PhotosData> {
  const response = await fetchWithRetry('/api/photos', 3, 2000);

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  // Layer 1: Content-Type validation (prevent parsing HTML as JSON)
  const contentType = response.headers.get('content-type');
  if (!contentType || !contentType.includes('application/json')) {
    throw new Error(`Invalid response type: ${contentType || 'none'} (expected JSON)`);
  }

  // Layer 2: JSON parse error handling with detailed error message
  let data: ApiResponse;
  try {
    data = await response.clone().json();
  } catch (parseError) {
    const text = await response.text().catch(() => 'Unable to read response');
    const preview = text.substring(0, 100);
    throw new Error(`JSON parse error: ${(parseError as Error).message}. Response preview: ${preview}...`);
  }

  if (data.error) {
    throw new Error(data.error);
  }

  if (!Array.isArray(data.photos) || data.photos.length === 0) {
    throw new Error('Ingen bilder funnet i albumet');
  }

  // Layer 3: keep only entries with a usable URL; id is optional
  const validPhotos: Photo[] = [];
  for (const photo of data.photos) {
    if (
      photo !== null &&
      typeof photo === 'object' &&
      typeof photo.url === 'string' &&
      photo.url.length > 0
    ) {
      validPhotos.push(
        typeof photo.id === 'string' && photo.id.length > 0
          ? { id: photo.id, url: photo.url }
          : { url: photo.url }
      );
    }
  }

  if (validPhotos.length === 0) {
    throw new Error('Ingen gyldige bilde-URLer funnet');
  }

  return {
    photos: validPhotos,
    updatedAt: new Date(),
    cached: data.cached,
    expiresAt: parseDate(data.expiresAt),
    urlsExpireAt: parseDate(data.urlsExpireAt),
  };
}

/** Parse an ISO timestamp; undefined when missing or invalid. */
function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Preload an image to ensure smooth transitions
 * Returns a promise that resolves when the image is loaded
 * Logs image dimensions for quality monitoring
 */
export function preloadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      // Log actual loaded dimensions for debugging
      console.log(`[Photo] Loaded: ${img.naturalWidth}x${img.naturalHeight}px`);

      // Warn if image is lower resolution than display
      if (img.naturalWidth < 1080) {
        console.warn(
          `[Photo] Low resolution detected: ${img.naturalWidth}px width (display: 1080px). ` +
          `May appear blurry on TV.`
        );
      }

      resolve();
    };
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}
