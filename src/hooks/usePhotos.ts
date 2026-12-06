import { useState, useEffect, useCallback, useRef } from 'react';
import { useConfig } from '../contexts/ConfigContext';
import { fetchPhotos, preloadImage, Photo, PhotosData } from '../services/photos';

export interface UsePhotosResult {
  photos: Photo[];
  currentPhoto: Photo | null;
  currentIndex: number;
  isLoading: boolean;
  error: string | null;
  isConfigured: boolean;
  next: () => void;
  previous: () => void;
  goTo: (index: number) => void;
  /**
   * Report that a displayed photo failed to load: its URL no longer counts as
   * loaded, and the list is refetched (throttled)
   */
  reportBrokenImage: (url?: string) => void;
}

// Refetch 30 s after the backend's planned refresh (expiresAt), clamped to 30 s – 10 min,
// and never later than the moment the list's URLs stop being trusted
const REFRESH_MARGIN = 30 * 1000;
const MIN_REFRESH_DELAY = 30 * 1000;
const MAX_REFRESH_DELAY = 10 * 60 * 1000;
// Retry failed fetches after 60 seconds. Until the first list has arrived (e.g.
// right after boot) the first few retries come after 10 s, so the slideshow isn't
// left empty for minutes; the cap keeps a permanent failure from polling every 10 s
const ERROR_RETRY_DELAY = 60 * 1000;
const STARTUP_ERROR_RETRY_DELAY = 10 * 1000;
const STARTUP_FAST_RETRIES = 6;
// A list's URLs are trusted until 60 s before the earliest URL expiry
const URL_EXPIRY_MARGIN = 60 * 1000;
// Trust period when the backend doesn't say when its URLs expire
const FALLBACK_LIST_LIFETIME = 15 * 60 * 1000;
// A fetch still running after this long is considered hung and no longer blocks new ones
const FETCH_WATCHDOG = 2 * 60 * 1000;
// A broken image forces a refetch at most this often
const BROKEN_IMAGE_THROTTLE = 30 * 1000;
// How many photos ahead (or behind) next()/previous() look for one that has loaded
const MAX_CANDIDATES = 3;
// Failed preloads allowed per list before waiting for the next list (all URLs dead)
const MAX_FAILURES_PER_LIST = 2 * MAX_CANDIDATES;

let cachedPhotos: PhotosData | null = null;
// Consecutive failed fetches before the first list arrived
let startupFailures = 0;
// performance.now() of the last forced refetch (monotonic: the Pi has no RTC)
let lastBrokenReportAt = -Infinity;

/** Wall-clock time (ms) until which a list's URLs are trusted */
function listValidUntil(data: PhotosData): number {
  return data.urlsExpireAt
    ? data.urlsExpireAt.getTime() - URL_EXPIRY_MARGIN
    : data.updatedAt.getTime() + FALLBACK_LIST_LIFETIME;
}

function isCacheValid(): boolean {
  return cachedPhotos !== null && Date.now() < listValidUntil(cachedPhotos);
}

/** Delay until the next refetch for a list (expiresAt and urlsExpireAt are wall-clock) */
function refreshDelay(data: PhotosData): number {
  const planned = data.expiresAt
    ? Math.min(MAX_REFRESH_DELAY, data.expiresAt.getTime() - Date.now() + REFRESH_MARGIN)
    : MAX_REFRESH_DELAY;
  const untilInvalid = listValidUntil(data) - Date.now();
  return Math.max(MIN_REFRESH_DELAY, Math.min(planned, untilInvalid));
}

/** Identity of a photo across URL renewals; the URL when the backend sends no id */
function photoKey(photo: Photo): string {
  return photo.id ?? photo.url;
}

/**
 * Hook to manage photo slideshow state.
 *
 * Loads photos from /api/photos and only ever shows a photo whose URL has been
 * preloaded successfully. iCloud URLs expire, so the list is refetched shortly
 * after the backend's planned refresh, and whenever an image fails to load.
 */
export function usePhotos(): UsePhotosResult {
  const { config } = useConfig();
  const interval = config.photos.interval || 30; // seconds

  const [photos, setPhotos] = useState<Photo[]>(() =>
    isCacheValid() && cachedPhotos ? cachedPhotos.photos : []
  );
  const [currentIndex, setCurrentIndex] = useState(-1); // -1: nothing loaded to show yet
  const [isLoading, setIsLoading] = useState(() => !isCacheValid());
  const [error, setError] = useState<string | null>(null);

  // Mutable mirrors of state for use inside async callbacks
  const photosRef = useRef<Photo[]>(photos);
  const indexRef = useRef(-1);
  const startIndexRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  // Wall-clock time until which the current list's URLs are trusted
  const listValidUntilRef = useRef(0);

  // Preload bookkeeping, keyed by URL
  const loadedRef = useRef<Set<string>>(new Set());
  const failedRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<Map<string, Promise<boolean>>>(new Map());
  // Failed preloads of URLs in the current list
  const failuresRef = useRef(0);

  // Fetch scheduling
  const inFlightRef = useRef(false);
  const fetchStartedAtRef = useRef(0); // performance.now()
  const fetchGenerationRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredReportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Throttled forced refetch (reportBrokenImage); a ref breaks the cycle
  // preload failure → refetch → new list → preload
  const requestRefetchRef = useRef<() => void>(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (deferredReportTimerRef.current) clearTimeout(deferredReportTimerRef.current);
      refreshTimerRef.current = null;
      deferredReportTimerRef.current = null;
    };
  }, []);

  const setIndex = useCallback((index: number) => {
    indexRef.current = index;
    if (mountedRef.current) setCurrentIndex(index);
  }, []);

  /** Preload a URL once; resolves true when it loaded, false when it failed. */
  const ensureLoaded = useCallback((url: string): Promise<boolean> => {
    if (loadedRef.current.has(url)) return Promise.resolve(true);
    if (failedRef.current.has(url)) return Promise.resolve(false);
    const pending = pendingRef.current.get(url);
    if (pending) return pending;
    // Too many failures in this list: wait for the next one
    if (failuresRef.current >= MAX_FAILURES_PER_LIST) return Promise.resolve(false);

    const promise = preloadImage(url).then(
      () => {
        pendingRef.current.delete(url);
        loadedRef.current.add(url);
        return true;
      },
      () => {
        pendingRef.current.delete(url);
        failedRef.current.add(url);
        // Only a URL from the current list says anything about the list
        if (photosRef.current.some((photo) => photo.url === url)) {
          failuresRef.current++;
          console.warn('[Photos] Preload failed, the URL has probably expired');
          requestRefetchRef.current();
        }
        return false;
      }
    );
    pendingRef.current.set(url, promise);
    return promise;
  }, []);

  /** False once the current list's URLs may have expired: then nothing counts as loaded */
  const isListUsable = useCallback(() => Date.now() < listValidUntilRef.current, []);

  /**
   * While nothing is shown, show the first photo that loads, starting at
   * startIndexRef and preloading up to MAX_CANDIDATES photos at a time.
   */
  const showFirstLoaded = useCallback(
    function showFirst() {
      if (!mountedRef.current || indexRef.current !== -1) return;
      const list = photosRef.current;
      if (list.length === 0) return;
      if (!isListUsable()) {
        requestRefetchRef.current();
        return;
      }
      const start = (startIndexRef.current ?? 0) % list.length;
      if (failuresRef.current >= MAX_FAILURES_PER_LIST) {
        // Give up on this list, but let the next one continue past the photos
        // already tried instead of retrying the same dead ones
        let k = 0;
        while (k < list.length && failedRef.current.has(list[(start + k) % list.length].url)) k++;
        startIndexRef.current = (start + k) % list.length;
        return;
      }

      let candidates = 0;
      for (let k = 0; k < list.length && candidates < MAX_CANDIDATES; k++) {
        const index = (start + k) % list.length;
        const url = list[index].url;
        if (failedRef.current.has(url)) continue;
        if (loadedRef.current.has(url)) {
          setIndex(index);
          return;
        }
        candidates++;
        void ensureLoaded(url).then(() => showFirst());
      }
    },
    [ensureLoaded, isListUsable, setIndex]
  );

  /** Install a new photo list, keeping the current photo by identity. */
  const applyPhotos = useCallback(
    (data: PhotosData) => {
      const list = data.photos;
      const previousList = photosRef.current;
      const previousIndex = indexRef.current;
      const currentPhoto = previousIndex >= 0 ? previousList[previousIndex] : undefined;

      // Forget URLs that are gone; give failed ones another chance
      const urls = new Set(list.map((photo) => photo.url));
      for (const url of loadedRef.current) {
        if (!urls.has(url)) loadedRef.current.delete(url);
      }
      for (const url of pendingRef.current.keys()) {
        if (!urls.has(url)) pendingRef.current.delete(url);
      }
      failedRef.current.clear();
      failuresRef.current = 0;
      listValidUntilRef.current = listValidUntil(data);

      photosRef.current = list;
      setPhotos(list);

      if (list.length === 0) {
        setIndex(-1);
        return;
      }

      if (!currentPhoto) {
        // Nothing shown yet: start at a random position
        if (startIndexRef.current === null) {
          startIndexRef.current = Math.floor(Math.random() * list.length);
        }
        setIndex(-1);
        showFirstLoaded();
        return;
      }

      // Same photo, possibly under a renewed URL. The slideshow keeps showing
      // the image it already decoded until it moves on to another photo.
      const key = photoKey(currentPhoto);
      const sameIndex = list.findIndex((photo) => photoKey(photo) === key);
      if (sameIndex >= 0) {
        setIndex(sameIndex);
        return;
      }

      // The current photo is gone: stay near the old position, but only show
      // a photo once it has loaded. Until then the old image stays on screen.
      const clamped = previousIndex >= list.length ? 0 : previousIndex;
      if (loadedRef.current.has(list[clamped].url)) {
        setIndex(clamped);
        return;
      }
      startIndexRef.current = clamped;
      setIndex(-1);
      showFirstLoaded();
    },
    [setIndex, showFirstLoaded]
  );

  const fetchData = useCallback(
    async function load(force: boolean) {
      if (!mountedRef.current) return;
      // Never overlap fetches; the running one schedules the next refresh.
      // A fetch that has hung past the watchdog no longer blocks.
      if (inFlightRef.current) {
        if (performance.now() - fetchStartedAtRef.current < FETCH_WATCHDOG) return;
        console.warn('[Photos] Previous fetch appears hung, starting a new one');
      }

      const schedule = (delay: number) => {
        if (!mountedRef.current) return;
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = setTimeout(() => {
          refreshTimerRef.current = null;
          void load(true);
        }, delay);
      };

      if (!force && isCacheValid() && cachedPhotos) {
        applyPhotos(cachedPhotos);
        setIsLoading(false);
        schedule(refreshDelay(cachedPhotos));
        return;
      }

      const generation = ++fetchGenerationRef.current;
      inFlightRef.current = true;
      fetchStartedAtRef.current = performance.now();
      setIsLoading(true);
      // Watchdog: if this fetch never settles, the timer starts a new one
      schedule(FETCH_WATCHDOG + 1000);
      try {
        const data = await fetchPhotos();
        if (generation !== fetchGenerationRef.current) return; // superseded
        cachedPhotos = data;
        startupFailures = 0;
        if (!mountedRef.current) return;

        applyPhotos(data);
        setError((previous) => {
          if (previous !== null) console.log('[Photos] Automatically recovered from error');
          return null;
        });
        schedule(refreshDelay(data));
      } catch (err) {
        if (generation !== fetchGenerationRef.current) return; // superseded
        console.error('[Photos] Fetch error (will retry):', err);
        if (!mountedRef.current) return;
        // Keep showing the photos already loaded; only the list is stale
        setError(err instanceof Error ? err.message : 'Kunne ikke hente bilder');
        if (cachedPhotos === null) startupFailures++;
        const fast = cachedPhotos === null && startupFailures <= STARTUP_FAST_RETRIES;
        schedule(fast ? STARTUP_ERROR_RETRY_DELAY : ERROR_RETRY_DELAY);
      } finally {
        if (generation === fetchGenerationRef.current) {
          inFlightRef.current = false;
          if (mountedRef.current) setIsLoading(false);
        }
      }
    },
    [applyPhotos]
  );

  const requestRefetch = useCallback(
    function report() {
      if (!mountedRef.current) return;
      const wait = lastBrokenReportAt + BROKEN_IMAGE_THROTTLE - performance.now();
      if (wait > 0) {
        // Throttled: refetch once the window has passed instead of dropping it
        if (!deferredReportTimerRef.current) {
          deferredReportTimerRef.current = setTimeout(() => {
            deferredReportTimerRef.current = null;
            report();
          }, wait);
        }
        return;
      }
      lastBrokenReportAt = performance.now();
      console.warn('[Photos] Broken image or expired list, refetching the photo list');
      void fetchData(true);
    },
    [fetchData]
  );
  requestRefetchRef.current = requestRefetch;

  const reportBrokenImage = useCallback(
    (url?: string) => {
      if (url) {
        // Never step back onto a URL that failed on screen
        loadedRef.current.delete(url);
        failedRef.current.add(url);
      }
      requestRefetch();
    },
    [requestRefetch]
  );

  // Initial fetch (uses the module cache while its URLs are still valid)
  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  // Navigation: only move to a photo that has loaded; otherwise preload and stay
  const step = useCallback(
    (direction: 1 | -1) => {
      const list = photosRef.current;
      const current = indexRef.current;
      if (list.length <= 1 || current < 0) return;
      if (!isListUsable()) {
        // URLs may have expired: keep the photo on screen until a new list arrives
        requestRefetchRef.current();
        return;
      }

      // Look at up to MAX_CANDIDATES photos that haven't failed, skipping failed ones
      let candidates = 0;
      for (let k = 1; k < list.length && candidates < MAX_CANDIDATES; k++) {
        const index = (((current + direction * k) % list.length) + list.length) % list.length;
        const url = list[index].url;
        if (failedRef.current.has(url)) continue;
        if (loadedRef.current.has(url)) {
          setIndex(index);
          return;
        }
        candidates++;
        void ensureLoaded(url);
      }
      // Nothing loaded yet: stay on the current photo and retry on the next tick
    },
    [ensureLoaded, isListUsable, setIndex]
  );

  const next = useCallback(() => step(1), [step]);
  const previous = useCallback(() => step(-1), [step]);

  const goTo = useCallback(
    (index: number) => {
      const list = photosRef.current;
      if (index < 0 || index >= list.length) return;
      if (!isListUsable()) {
        requestRefetchRef.current();
        return;
      }
      const url = list[index].url;
      void ensureLoaded(url).then((ok) => {
        if (ok && isListUsable() && photosRef.current[index]?.url === url) setIndex(index);
      });
    },
    [ensureLoaded, isListUsable, setIndex]
  );

  // Preload the next photo so the slideshow can advance on the next tick
  useEffect(() => {
    if (currentIndex < 0 || photos.length <= 1 || !isListUsable()) return;
    void ensureLoaded(photos[(currentIndex + 1) % photos.length].url);
  }, [currentIndex, photos, ensureLoaded, isListUsable]);

  // Auto-advance slideshow
  const hasCurrent = currentIndex >= 0;
  useEffect(() => {
    if (photos.length <= 1 || !hasCurrent) return;
    const timer = setInterval(next, interval * 1000);
    return () => clearInterval(timer);
  }, [photos.length, interval, next, hasCurrent]);

  const isConfigured = photos.length > 0;
  const currentPhoto = hasCurrent ? photos[currentIndex] ?? null : null;

  return {
    photos,
    currentPhoto,
    currentIndex,
    isLoading,
    error,
    isConfigured,
    next,
    previous,
    goTo,
    reportBrokenImage,
  };
}
