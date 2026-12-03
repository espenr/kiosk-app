import { useState, useEffect, useRef } from 'react';
import { usePhotos } from '../../../hooks/usePhotos';
import { useConfig } from '../../../contexts/ConfigContext';

interface DisplayedPhoto {
  /** Photo identity: id, or url when the backend sends no id */
  key: string;
  /** The URL this layer was first shown with (already decoded) */
  url: string;
  /** Unique per layer; the DOM key, so a layer keeps its node from current to previous */
  layerId: number;
}

/** Identifies one load of one layer: layer id plus URL */
function loadToken(photo: DisplayedPhoto): string {
  return `${photo.layerId}|${photo.url}`;
}

/**
 * Photo slideshow with crossfade transitions
 * Displays photos from iCloud Shared Album
 */
export function PhotoSlideshow() {
  const { photos, currentPhoto, currentIndex, isLoading, error, isConfigured, reportBrokenImage } =
    usePhotos();
  const { config } = useConfig();
  const hasAlbumUrl = Boolean(config.photos?.sharedAlbumUrl);

  // Track the previous photo for crossfade effect. A layer is identified by the
  // photo's identity (id, or url when the backend sends no id), not its URL:
  // iCloud URLs are renewed, and the image already decoded keeps showing.
  const [displayedPhotos, setDisplayedPhotos] = useState<{
    current: DisplayedPhoto | null;
    previous: DisplayedPhoto | null;
  }>({ current: null, previous: null });

  // Key of the current layer whose foreground image failed to load
  const [brokenKey, setBrokenKey] = useState<string | null>(null);
  // loadToken of the current layer once its foreground has fired onLoad. Until
  // then the layer is invisible, so a failing image never paints a broken icon.
  const [loadedToken, setLoadedToken] = useState<string | null>(null);
  const loadedTokenRef = useRef<string | null>(null);
  const nextLayerIdRef = useRef(0);

  // Track current aspect ratio to prevent layout shift
  const [currentAspect, setCurrentAspect] = useState<string>('9/16'); // Default portrait

  const currentKey = currentPhoto ? currentPhoto.id ?? currentPhoto.url : null;
  const currentUrl = currentPhoto?.url ?? null;

  // Crossfade only when the photo itself changes, not when its URL is renewed.
  // A layer that never rendered (broken or still loading) does not become the
  // fading-out layer; the last photo that did render stays underneath instead.
  useEffect(() => {
    if (!currentKey || !currentUrl) return;
    setDisplayedPhotos((prev) => {
      if (prev.current?.key === currentKey) return prev;
      const rendered = prev.current !== null && loadToken(prev.current) === loadedTokenRef.current;
      return {
        current: { key: currentKey, url: currentUrl, layerId: nextLayerIdRef.current++ },
        previous: rendered ? prev.current : prev.previous,
      };
    });
    setBrokenKey((prev) => (prev === currentKey ? prev : null));
  }, [currentKey, currentUrl]);

  // A broken current photo that gets a renewed URL (e.g. a one-photo album,
  // where the slideshow never moves on) is retried under the new URL
  const displayedUrl = displayedPhotos.current?.url ?? null;
  useEffect(() => {
    if (!currentKey || !currentUrl || brokenKey !== currentKey) return;
    if (displayedUrl === currentUrl) return;
    setDisplayedPhotos((prev) =>
      prev.current?.key === currentKey
        ? { ...prev, current: { ...prev.current, url: currentUrl } }
        : prev
    );
    setBrokenKey(null);
  }, [brokenKey, currentKey, currentUrl, displayedUrl]);

  // Loading state
  if (isLoading && !isConfigured) {
    return (
      <div className="h-full w-full bg-gray-900 flex items-center justify-center">
        <div className="text-center text-gray-500">
          <div className="animate-pulse text-4xl mb-2">...</div>
          <div className="text-sm">Laster bilder</div>
        </div>
      </div>
    );
  }

  // Error or not configured state. A failed refresh keeps showing the
  // photos already loaded; the error screen is only for having none.
  if (!isConfigured) {
    return (
      <div className="h-full w-full bg-gray-900 flex items-center justify-center">
        <div className="text-center text-gray-500 px-4">
          <div className="text-5xl mb-4 opacity-50">
            <svg
              className="w-16 h-16 mx-auto"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
          </div>
          <div className="text-sm">
            {error || 'Ingen bilder konfigurert'}
          </div>
          {!hasAlbumUrl && (
            <div className="text-xs mt-2 opacity-70">
              Sett iCloud Shared Album URL under Photo Slideshow i /admin
            </div>
          )}
        </div>
      </div>
    );
  }

  /**
   * Renders a photo with blurred background and sharp foreground using native img tags
   * @param photo - The layer to render
   * @param isCurrent - Track load/error of the foreground (current layer only)
   * @returns Two-layer structure (blur + sharp)
   */
  function renderPhotoLayers(photo: DisplayedPhoto, isCurrent: boolean) {
    const { url } = photo;
    const handleImageLoad = (e: Event) => {
      const img = e.target as HTMLImageElement;
      const aspect = `${img.naturalWidth}/${img.naturalHeight}`;
      setCurrentAspect(aspect);
      if (isCurrent) {
        loadedTokenRef.current = loadToken(photo);
        setLoadedToken(loadedTokenRef.current);
      }
    };

    return (
      <>
        {/* Blurred background layer - fills space with same image */}
        <img
          src={url}
          alt=""
          className="absolute inset-0 w-full h-full object-cover blur-photo-bg photo-layer"
          loading="eager"
          decoding="async"
        />
        {/* Sharp foreground layer - preserves aspect ratio, top-aligned.
            Empty alt keeps a failed image from rendering text; the broken icon
            is kept off screen by the container's invisible/hidden classes. */}
        <img
          src={url}
          alt=""
          style={{ aspectRatio: currentAspect }}
          className="absolute inset-0 w-full h-full object-contain object-top photo-layer"
          loading="eager"
          decoding="async"
          onLoad={handleImageLoad}
          onError={isCurrent ? handleCurrentError : undefined}
        />
      </>
    );
  }

  const { current, previous } = displayedPhotos;
  const currentBroken = current !== null && brokenKey === current.key;
  const currentLoaded = current !== null && loadedToken === loadToken(current);
  // Crossfade only once the new photo has loaded: until then (or if it breaks)
  // the previous photo stays at full opacity underneath
  const currentClasses = currentBroken
    ? ' hidden'
    : currentLoaded
      ? ' animate-photo-fade-in'
      : ' invisible';
  const previousClasses = currentLoaded ? ' animate-photo-fade-out' : '';

  const handleCurrentError = () => {
    if (!current) return;
    console.warn('[Photos] Displayed image failed to load, hiding it');
    setBrokenKey(current.key);
    reportBrokenImage(current.url);
  };

  return (
    <div className="relative h-full w-full bg-gray-900 overflow-hidden photo-slideshow-root">
      {/* Previous photo (fading out). Keyed by layer id like the current layer,
          so Preact moves the existing DOM node instead of creating a new <img>
          (which would request the possibly expired URL again). */}
      {previous && (
        <div key={previous.layerId} className={`absolute inset-0 photo-container${previousClasses}`}>
          {renderPhotoLayers(previous, false)}
        </div>
      )}

      {/* Current photo: invisible until loaded, then fades in; hidden with its
          blurred background if it broke */}
      {current && (
        <div
          key={current.layerId}
          className={`absolute inset-0 photo-container${currentClasses}`}
        >
          {renderPhotoLayers(current, true)}
        </div>
      )}

      {/* Photo number indicator */}
      {photos.length > 0 && currentIndex >= 0 && (
        <div
          className="fixed top-16 left-4 bg-black/70 text-white text-base font-semibold px-2.5 py-1.5 rounded-md shadow-lg"
          style={{ zIndex: 99999 }}
        >
          #{currentIndex + 1}
        </div>
      )}
    </div>
  );
}
