import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, Compass, ExternalLink, LocateFixed } from 'lucide-react';
import { apiClient } from '../lib/api';
import type { TripEvent } from '../types';

interface TripLiveMapCardProps {
  tripId: string;
  tripNumber?: string;
  compact?: boolean;
  refetchIntervalMs?: number | false;
}

/**
 * Shared live OpenStreetMap + GPS/milestone timeline panel for an active or completed trip.
 */
export function TripLiveMapCard({
  tripId,
  tripNumber,
  compact = false,
  refetchIntervalMs = 10_000,
}: TripLiveMapCardProps) {
  const { data: events = [], isLoading } = useQuery({
    queryKey: ['trip-events', tripId],
    queryFn: () => apiClient<TripEvent[]>(`/api/v1/trips/${tripId}/events?limit=100`),
    enabled: Boolean(tripId),
    refetchInterval: refetchIntervalMs && refetchIntervalMs > 0 ? refetchIntervalMs : false,
  });

  const latestCoordsEvent = useMemo(
    () => events.find((ev) => ev.latitude != null && ev.longitude != null) || null,
    [events],
  );

  const hasCoords = latestCoordsEvent?.latitude != null && latestCoordsEvent?.longitude != null;
  const lat = latestCoordsEvent?.latitude ?? 0;
  const lng = latestCoordsEvent?.longitude ?? 0;
  const osmBbox = `${lng - 0.015}%2C${lat - 0.012}%2C${lng + 0.015}%2C${lat + 0.012}`;
  const osmUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${osmBbox}&layer=mapnik&marker=${lat}%2C${lng}`;
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

  return (
    <div className="space-y-4">
      {hasCoords ? (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60">
          <iframe
            title={`Live GPS for ${tripNumber || tripId}`}
            src={osmUrl}
            className={`${compact ? 'h-56' : 'h-72'} w-full border-0`}
            loading="lazy"
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-slate-950/60 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-slate-300">
              <LocateFixed className="h-4 w-4 text-emerald-400" />
              <span className="font-mono">{lat.toFixed(5)}, {lng.toFixed(5)}</span>
              <span className="text-slate-400">
                · {new Date(latestCoordsEvent!.timestamp).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
              </span>
            </div>
            <a
              href={gmapsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-semibold text-cyan-400 hover:underline"
            >
              Open in Google Maps
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-6 text-center space-y-2">
          <Compass className="mx-auto h-7 w-7 text-slate-500" />
          <p className="text-sm font-medium text-slate-300">No GPS coordinates recorded yet for this trip</p>
          <p className="text-xs text-slate-400">
            Coordinates appear automatically as the driver app or GPS hardware sends location pings.
          </p>
        </div>
      )}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            GPS &amp; Milestone Timeline ({events.length})
          </h4>
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
            <Clock className="h-3 w-3" /> Live WS / 10s sync
          </span>
        </div>

        {isLoading ? (
          <p className="py-3 text-xs text-slate-400">Loading tracking events...</p>
        ) : events.length === 0 ? (
          <p className="py-3 text-xs text-slate-400">No milestones or GPS pings recorded yet.</p>
        ) : (
          <div className={`${compact ? 'max-h-44' : 'max-h-64'} divide-y divide-slate-800/70 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/50`}>
            {events.map((ev) => (
              <div key={ev.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                      {ev.event_type}
                    </span>
                    {ev.latitude != null && ev.longitude != null && (
                      <span className="font-mono text-slate-300">
                        {ev.latitude.toFixed(5)}, {ev.longitude.toFixed(5)}
                      </span>
                    )}
                  </div>
                  {ev.notes && <p className="text-slate-400">{ev.notes}</p>}
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-500">
                  {new Date(ev.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
