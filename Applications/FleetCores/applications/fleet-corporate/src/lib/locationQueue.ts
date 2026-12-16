import { ApiError, apiClient } from './api';
import { QueuedGpsPing, storage } from './storage';

async function sendPing(ping: QueuedGpsPing): Promise<void> {
  await apiClient(`/api/v1/trips/${ping.tripId}/events`, {
    method: 'POST',
    body: JSON.stringify({
      event_type: 'location_update',
      latitude: ping.latitude,
      longitude: ping.longitude,
      timestamp: ping.timestamp,
    }),
  });
}

/** Flush buffered offline pings FIFO and enqueue any pings that still fail. */
export async function deliverWithQueue(freshPings: QueuedGpsPing[]): Promise<void> {
  const pending = [...(await storage.getQueuedGpsPings()), ...freshPings];
  if (pending.length === 0) return;

  const remaining: QueuedGpsPing[] = [];
  for (let i = 0; i < pending.length; i += 1) {
    try {
      await sendPing(pending[i]);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 401 &&
        err.status !== 408 &&
        err.status !== 429
      ) {
        // Drop permanently rejected client pings instead of blocking newer pings.
        continue;
      }
      remaining.push(...pending.slice(i));
      break;
    }
  }
  await storage.setQueuedGpsPings(remaining);
}

export async function recordForegroundLocationPing(
  tripId: string,
  latitude: number,
  longitude: number,
): Promise<void> {
  await deliverWithQueue([
    { tripId, latitude, longitude, timestamp: new Date().toISOString() },
  ]);
}
