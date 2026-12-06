import { useConnectivity } from '@/hooks/useConnectivity';
import { Wifi, WifiOff } from '@/components/icons';

function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  return `${Math.floor(minutes / 60)} t ${minutes % 60} min`;
}

/**
 * Small, calm pill shown under the date (over the photo) while offline.
 * Rendered by Header so it stays outside the dashboard's flex layout.
 */
export function ConnectivityWarning() {
  const { status, downtimeDuration } = useConnectivity();

  if (status === 'online') {
    return null;
  }

  const isReconnecting = status === 'reconnecting';

  return (
    <div
      className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-black/50 backdrop-blur-sm text-white text-2xl font-semibold animate-photo-fade-in"
      style={{ textShadow: '1px 1px 2px rgba(0,0,0,0.8)' }}
    >
      {isReconnecting ? (
        <Wifi size={28} className="text-green-400" />
      ) : (
        <WifiOff size={28} className="text-amber-400" />
      )}
      <span>
        {isReconnecting ? 'Tilkoblet igjen' : 'Ingen internett'}
        {!isReconnecting && downtimeDuration > 0 && ` · ${formatDuration(downtimeDuration)}`}
      </span>
    </div>
  );
}
