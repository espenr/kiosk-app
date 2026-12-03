/**
 * iCloud Shared Album API integration
 *
 * Fetches photo URLs from iCloud's undocumented SharedStreams API:
 * webstream (photo metadata) → webasseturls (signed asset URLs).
 *
 * The asset URLs are short-lived (20 min). fetchPhotosFromICloud returns the
 * earliest URL expiry converted to the local clock, so the cache can refresh
 * before any URL dies.
 */

import type {
  Photo,
  PhotoFetchResult,
  ICloudWebstreamResponse,
  ICloudWebstreamPhoto,
  ICloudAssetUrlsResponse,
  ICloudAssetUrlItem,
} from './types.js';

// The webstream call takes ~17 s from the Pi (measured 2026-12-03); webasseturls ~5 s.
const FETCH_TIMEOUT_MS = 50_000;
const MIN_URL_LIFETIME_MS = 2 * 60 * 1000;
const MAX_URL_LIFETIME_MS = 30 * 60 * 1000;
/** Observed iCloud URL lifetime; caps the expiry when there is no Date header */
const NOMINAL_URL_LIFETIME_MS = 20 * 60 * 1000;
const FALLBACK_URL_LIFETIME_MS = 15 * 60 * 1000;

/**
 * Calculate partition from first character of token
 * Apple encodes the partition in base36: A=10, B=11, ..., Z=35, 0-9=0-9
 */
function calculatePartition(token: string): number {
  const firstChar = token.charAt(0);

  if (/[0-9]/.test(firstChar)) {
    return parseInt(firstChar, 10);
  } else if (/[A-Z]/i.test(firstChar)) {
    const upper = firstChar.toUpperCase();
    return upper.charCodeAt(0) - 55; // A=10, B=11, etc.
  }

  return 1;
}

/**
 * Extract token from iCloud shared album URL
 */
export function extractToken(albumUrl: string): string {
  const match = albumUrl.match(/#(.+)$/);
  if (!match) {
    throw new Error('Could not extract token from album URL');
  }
  return match[1];
}

/**
 * Compute when the URLs expire on the LOCAL clock.
 *
 * @param expiries URL expiry times in iCloud's clock (epoch ms; non-finite values are ignored)
 * @param serverDateMs iCloud's `Date` header of the webasseturls response, or null if missing
 * @param receivedAtLocalMs local time the webasseturls response arrived
 *
 * The earliest expiry is shifted by the offset between iCloud's clock and ours.
 * Plausibility is judged on the lifetime iCloud issued (expiry − Date header,
 * or expiry − receivedAt without the header). Over 30 min, or (without the
 * header only) 2 min or less, it is treated as nonsense and replaced by
 * receivedAt + 15 min. A plausible expiry
 * is returned as-is even if it is already close or past by now; the caller
 * decides whether the URLs are still worth serving.
 */
export function computeUrlsExpireAt(
  expiries: number[],
  serverDateMs: number | null,
  receivedAtLocalMs: number,
): number {
  const fallback = receivedAtLocalMs + FALLBACK_URL_LIFETIME_MS;
  const valid = expiries.filter((e) => Number.isFinite(e));
  if (valid.length === 0) {
    console.warn('[Photo] No usable URL expiry from iCloud; assuming 15 min');
    return fallback;
  }

  const earliest = Math.min(...valid);
  const hasServerDate = serverDateMs !== null && Number.isFinite(serverDateMs);
  const issuedLifetime = earliest - (hasServerDate ? serverDateMs : receivedAtLocalMs);
  // With iCloud's Date header a short (even negative) lifetime is real: return
  // it so the caller rejects the URLs. Without it, a short one may be clock skew.
  const tooShort = !hasServerDate && issuedLifetime <= MIN_URL_LIFETIME_MS;
  if (tooShort || issuedLifetime > MAX_URL_LIFETIME_MS) {
    console.warn(
      `[Photo] Implausible issued URL lifetime ${Math.round(issuedLifetime / 1000)} s; assuming 15 min`,
    );
    return fallback;
  }

  return hasServerDate
    ? receivedAtLocalMs + issuedLifetime
    : Math.min(earliest, receivedAtLocalMs + NOMINAL_URL_LIFETIME_MS);
}

/** Expiry of one asset URL in iCloud's clock (epoch ms), or NaN if unknown */
function itemExpiry(item: ICloudAssetUrlItem): number {
  const fromField = item.url_expiry ? Date.parse(item.url_expiry) : NaN;
  if (Number.isFinite(fromField)) return fromField;

  const match = item.url_path.match(/[?&]e=(\d+)/);
  return match ? parseInt(match[1], 10) * 1000 : NaN;
}

function toUrl(item: ICloudAssetUrlItem): string {
  return `https://${item.url_location}${item.url_path}`;
}

/** Read JPEG dimensions by downloading the image. Slow: only for the fallback path. */
async function getImageDimensions(url: string): Promise<{ width: number; height: number } | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();

    // Parse JPEG dimensions from buffer (quick check without full decode)
    const view = new DataView(buffer);

    // JPEG magic number check
    if (view.getUint16(0) !== 0xFFD8) return null;

    // Scan for SOF (Start of Frame) marker
    let offset = 2;
    while (offset < view.byteLength - 10) {
      const marker = view.getUint16(offset);

      // SOF markers (0xFFC0-0xFFC3, 0xFFC5-0xFFC7, 0xFFC9-0xFFCB, 0xFFCD-0xFFCF)
      if ((marker >= 0xFFC0 && marker <= 0xFFC3) ||
          (marker >= 0xFFC5 && marker <= 0xFFC7) ||
          (marker >= 0xFFC9 && marker <= 0xFFCB) ||
          (marker >= 0xFFCD && marker <= 0xFFCF)) {
        const height = view.getUint16(offset + 5);
        const width = view.getUint16(offset + 7);
        return { width, height };
      }

      // Skip to next marker
      const length = view.getUint16(offset + 2);
      offset += length + 2;
    }

    return null;
  } catch {
    return null;
  }
}

interface Candidate {
  checksum: string;
  item: ICloudAssetUrlItem;
}

/** A photo whose best derivative must be found by downloading the candidates */
interface ProbeJob {
  index: number;
  id: string;
  candidates: Candidate[];
}

/**
 * Pick the derivative for one webstream photo from its metadata.
 * Returns the chosen candidate, a list to probe when the metadata has no
 * usable dimensions, or null when nothing of it is in `items`.
 */
function selectFromMetadata(
  photo: ICloudWebstreamPhoto,
  items: Record<string, ICloudAssetUrlItem>,
): Candidate | Candidate[] | null {
  const derivatives = photo.derivatives ?? {};

  if (photo.mediaAssetType === 'video') {
    const checksum = derivatives.PosterFrame?.checksum;
    return checksum && items[checksum] ? { checksum, item: items[checksum] } : null;
  }

  const candidates: Candidate[] = [];
  let best: Candidate | null = null;
  let bestArea = 0;
  for (const derivative of Object.values(derivatives)) {
    const checksum = derivative.checksum;
    if (!checksum || !items[checksum]) continue;
    const candidate = { checksum, item: items[checksum] };
    candidates.push(candidate);

    const area = parseInt(derivative.width ?? '', 10) * parseInt(derivative.height ?? '', 10);
    if (Number.isFinite(area) && area > bestArea) {
      bestArea = area;
      best = candidate;
    }
  }

  if (best) return best;
  if (candidates.length === 0) return null;
  return candidates.length === 1 ? candidates[0] : candidates;
}

/**
 * Fetch photos from iCloud Shared Album
 */
export async function fetchPhotosFromICloud(albumUrl: string): Promise<PhotoFetchResult> {
  const token = extractToken(albumUrl);
  const partition = calculatePartition(token);

  // Clamp to reasonable range
  const clampedPartition = Math.max(1, Math.min(99, partition));

  let baseUrl = `https://p${clampedPartition}-sharedstreams.icloud.com/${token}/sharedstreams`;

  const postJson = (url: string, body: unknown): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

  // Step 1: Get photo metadata from webstream
  // HTTP 330 carries a redirect to another partition in the JSON body
  const assertWebstreamStatus = (res: Response): void => {
    if (!res.ok && res.status !== 330) {
      throw new Error(`iCloud webstream returned HTTP ${res.status}`);
    }
  };

  let webstreamResponse = await postJson(`${baseUrl}/webstream`, { streamCtag: null });
  assertWebstreamStatus(webstreamResponse);
  let webstreamData = (await webstreamResponse.json()) as ICloudWebstreamResponse;

  // Check if we got a redirect to a different partition (HTTP 330)
  if (webstreamData['X-Apple-MMe-Host']) {
    const newHost = webstreamData['X-Apple-MMe-Host'];
    baseUrl = `https://${newHost}/${token}/sharedstreams`;

    // Retry with correct host
    webstreamResponse = await postJson(`${baseUrl}/webstream`, { streamCtag: null });
    assertWebstreamStatus(webstreamResponse);
    webstreamData = (await webstreamResponse.json()) as ICloudWebstreamResponse;
  }

  // Only an explicit `photos: []` is a genuinely empty album; anything else
  // (e.g. error JSON with HTTP 200) fails the fetch and keeps the old cache
  if (!Array.isArray(webstreamData.photos)) {
    throw new Error('iCloud webstream response has no photos array');
  }
  const streamPhotos = webstreamData.photos;
  if (streamPhotos.length === 0) {
    return { photos: [], urlsExpireAt: Date.now() + FALLBACK_URL_LIFETIME_MS };
  }

  // Step 2: Get download URLs for photos
  const urlsResponse = await postJson(`${baseUrl}/webasseturls`, {
    photoGuids: streamPhotos.map((p) => p.photoGuid),
  });
  const receivedAtLocal = Date.now();
  if (!urlsResponse.ok) {
    throw new Error(`iCloud webasseturls returned HTTP ${urlsResponse.status}`);
  }
  const serverDate = Date.parse(urlsResponse.headers.get('date') ?? '');
  const urlsData = (await urlsResponse.json()) as ICloudAssetUrlsResponse;

  const items = urlsData.items;
  if (!items) {
    throw new Error('No items in webasseturls response');
  }

  // Step 3: one photo per photoGuid, derivative chosen from webstream metadata
  const slots: Array<Photo | null> = new Array(streamPhotos.length).fill(null);
  const selected: Candidate[] = [];
  const probeJobs: ProbeJob[] = [];
  const referenced = new Set<string>();
  let skipped = 0;

  streamPhotos.forEach((photo, index) => {
    for (const d of Object.values(photo.derivatives ?? {})) {
      if (d.checksum) referenced.add(d.checksum);
    }
    const choice = selectFromMetadata(photo, items);
    if (choice === null) {
      skipped++;
    } else if (Array.isArray(choice)) {
      probeJobs.push({ index, id: photo.photoGuid, candidates: choice });
    } else {
      slots[index] = { id: photo.photoGuid, url: toUrl(choice.item) };
      selected.push(choice);
    }
  });

  // Assets the webstream doesn't describe (e.g. the video half of a Live Photo)
  // can't be tied to a photoGuid, so they are left out.
  const unreferenced = Object.keys(items).filter((checksum) => !referenced.has(checksum)).length;
  if (unreferenced > 0) {
    console.log(`[Photo] Ignored ${unreferenced} asset URLs not referenced by any webstream photo`);
  }

  // Fallback: download candidates to read JPEG dimensions, with limited concurrency
  if (probeJobs.length > 0) {
    console.log(`[Photo] Probing image dimensions for ${probeJobs.length} photos without usable metadata`);
    const CONCURRENCY = 8;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < probeJobs.length) {
        const job = probeJobs[next++];
        let best = job.candidates[0];
        if (job.candidates.length > 1) {
          const dims = await Promise.all(job.candidates.map((c) => getImageDimensions(toUrl(c.item))));
          let bestArea = 0;
          dims.forEach((dim, i) => {
            if (dim && dim.width * dim.height > bestArea) {
              bestArea = dim.width * dim.height;
              best = job.candidates[i];
            }
          });
        }
        slots[job.index] = { id: job.id, url: toUrl(best.item) };
        selected.push(best);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, probeJobs.length) }, worker));
  }

  const photos = slots.filter((p): p is Photo => p !== null);

  // The webstream listed photos but none got a usable URL (e.g. webasseturls
  // answered 200 with empty or mismatched items). Treat it as a failed fetch so
  // the old cache is kept, instead of replacing a good list with an empty one.
  if (photos.length === 0) {
    throw new Error('iCloud webasseturls returned no usable items');
  }

  const urlsExpireAt = computeUrlsExpireAt(
    selected.map((c) => itemExpiry(c.item)),
    Number.isFinite(serverDate) ? serverDate : null,
    receivedAtLocal,
  );

  console.log(
    `[Photo] Selected ${photos.length} of ${streamPhotos.length} photos ` +
      `(${probeJobs.length} probed, ${skipped} skipped); ` +
      `URLs live ${Math.round((urlsExpireAt - Date.now()) / 1000)} s`,
  );

  return { photos, urlsExpireAt };
}
