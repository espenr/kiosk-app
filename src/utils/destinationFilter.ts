import type { Departure } from '../services/entur';

export interface DestinationFilter {
  mode: 'whitelist' | 'blacklist';
  destinations: string[]; // Destination names to filter (case-insensitive substring match)
}

/**
 * Default filter for Planetringen: hide buses heading away from town.
 *
 * A blacklist on purpose. AtB renames the inbound destination when a route is
 * diverted (e.g. "Nidarvoll via Brattøra" instead of "Strindheim"), and the
 * old whitelist then hid every bus to town. A blacklist fails open: an
 * unexpected destination shows one bus too many instead of none.
 * A possible next step is filtering on quay or direction instead of text
 * (NSR:Quay:71139 is the inbound quay at Planetringen).
 */
export const DEFAULT_DESTINATION_FILTER: DestinationFilter = {
  mode: 'blacklist',
  destinations: ['Vikhammeråsen'],
};

/**
 * The filter that actually applies:
 * - `undefined` (never configured) → the default
 * - `null` (explicitly turned off in admin) → no filter
 * - anything else → that filter
 */
export function effectiveDestinationFilter(
  filter: DestinationFilter | null | undefined
): DestinationFilter | null {
  if (filter === undefined) return DEFAULT_DESTINATION_FILTER;
  return filter;
}

/**
 * Filter departures by destination. Applies exactly the filter it is given:
 * callers pass the effective one (see effectiveDestinationFilter).
 * No filter or an empty destination list → no filtering.
 */
export function applyDestinationFilter(
  departures: Departure[],
  filter: DestinationFilter | null | undefined
): Departure[] {
  if (!filter || filter.destinations.length === 0) {
    return departures;
  }

  return departures.filter(departure => {
    const matchesFilter = filter.destinations.some(dest =>
      departure.destination.toLowerCase().includes(dest.toLowerCase())
    );

    return filter.mode === 'whitelist' ? matchesFilter : !matchesFilter;
  });
}
