import { useState, useEffect } from 'react';
import { useTransport } from '../../../hooks/useTransport';
import { formatDepartureTime, formatTimeUntil, calculateDelay, formatDelay } from '../../../services/entur';
import { Circle } from '../../icons';

/**
 * Public transport departures from Entur API
 * Simple single-line display matching wireframe
 */
export function Transport() {
  const { departures, isLoading, error } = useTransport();
  const [currentTime, setCurrentTime] = useState(new Date());

  // Update current time every second for live countdown
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Filter to departures in the future AND not cancelled
  const futureDepartures = departures.filter(
    (d) => d.expectedTime > currentTime && !d.cancelled
  );
  const nextDeparture = futureDepartures[0];
  const upcomingDepartures = futureDepartures.slice(1, 3); // Next 2 after the first

  // Check if all departures are cancelled
  const cancelledCount = departures.filter(d => d.cancelled && d.expectedTime > currentTime).length;

  if (error && departures.length === 0) {
    return (
      <div className="box-border h-full w-full px-6 flex items-center">
        <span className="text-gray-500">Kunne ikke hente bussavganger</span>
      </div>
    );
  }

  if (isLoading && departures.length === 0) {
    return (
      <div className="box-border h-full w-full px-6 flex items-center gap-4">
        <span className="text-2xl font-bold text-gray-600 tabular-nums">--:--</span>
      </div>
    );
  }

  if (!nextDeparture) {
    // Check if we have cancelled departures
    if (cancelledCount > 0) {
      return (
        <div className="box-border h-full w-full px-6 flex items-center">
          <span className="text-red-500" style={{ fontSize: '1.8rem' }}>
            {cancelledCount === 1 ? '1 avlyst avgang' : `${cancelledCount} avlyste avganger`}
          </span>
        </div>
      );
    }
    return (
      <div className="box-border h-full w-full px-6 flex items-center gap-4">
        <span className="text-gray-500 text-lg">Ingen avganger</span>
      </div>
    );
  }

  return (
    <div className="box-border h-full w-full px-6 py-3 flex flex-col justify-center overflow-hidden bg-black/30 backdrop-blur border border-white/5 rounded-lg">
      {/* Main departure - horizontal, single line */}
      <div className="flex items-center gap-4 min-w-0 whitespace-nowrap">
        {/* Bus number */}
        <span className="flex-shrink-0 bg-blue-600 text-white px-4 py-1 rounded font-bold leading-tight" style={{ fontSize: '2.8rem' }}>
          {nextDeparture.line}
        </span>

        {/* Destination - truncates with ellipsis instead of wrapping */}
        <span className="flex-1 min-w-0 truncate font-semibold text-white" style={{ fontSize: '2.24rem' }}>
          {nextDeparture.destination}
        </span>

        {/* Departure time */}
        <span className="flex-shrink-0 font-bold tabular-nums text-white leading-none" style={{ fontSize: '3.5rem' }}>
          {formatDepartureTime(nextDeparture.expectedTime)}
        </span>

        {/* Time until + delay, stacked to save width */}
        <div className="flex-shrink-0 flex flex-col leading-tight" style={{ fontSize: '1.4rem' }}>
          <span className="text-gray-400">
            {formatTimeUntil(nextDeparture.expectedTime, currentTime)}
          </span>
          {(() => {
            const delay = calculateDelay(nextDeparture.scheduledTime, nextDeparture.expectedTime);
            if (delay === null || delay === 0) return null;
            return (
              <span className={`font-semibold ${delay > 0 ? 'text-orange-400' : 'text-green-400'}`}>
                {formatDelay(delay)}
              </span>
            );
          })()}
        </div>

        {/* Realtime indicator */}
        {nextDeparture.isRealtime && (
          <span className="flex-shrink-0 text-green-400 flex items-center gap-1" style={{ fontSize: '1.1rem' }}>
            <Circle size={10} fill="currentColor" />
            sanntid
          </span>
        )}
      </div>

      {/* Upcoming departures - single row with inline label */}
      {upcomingDepartures.length > 0 && (
        <div className="mt-2 pt-2 border-t border-gray-700 flex items-baseline gap-6 whitespace-nowrap">
          <span className="text-gray-500" style={{ fontSize: '1.2rem' }}>Deretter</span>
          {upcomingDepartures.map((dep, index) => {
            const delay = calculateDelay(dep.scheduledTime, dep.expectedTime);
            return (
              <div key={index} className="flex items-baseline gap-2">
                <span className="tabular-nums text-white font-semibold leading-tight" style={{ fontSize: '2.2rem' }}>
                  {formatDepartureTime(dep.expectedTime)}
                </span>
                {delay !== null && delay !== 0 && (
                  <span className={delay > 0 ? 'text-orange-400' : 'text-green-400'} style={{ fontSize: '1.2rem' }}>
                    {formatDelay(delay)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
