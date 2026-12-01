import { useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { apiClient, getApiBaseUrl } from '../lib/api';
import { getSessionToken } from '../lib/session';

export interface OpsWebSocketMessage {
  type?: string;
  event?: string;
  data?: Record<string, unknown>;
}

interface UseOpsWebSocketOptions {
  invalidateKeys?: QueryKey[];
  onEvent?: (msg: OpsWebSocketMessage) => void;
  enabled?: boolean;
}

/**
 * Shared real-time WebSocket hook for `/ws/ops/{organisation_id}`.
 * Sends the bearer token in the initial auth frame and invalidates matching queries on events.
 */
export function useOpsWebSocket({
  invalidateKeys = [],
  onEvent,
  enabled = true,
}: UseOpsWebSocketOptions = {}) {
  const queryClient = useQueryClient();
  const [wsConnected, setWsConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  const keysRef = useRef(invalidateKeys);

  onEventRef.current = onEvent;
  keysRef.current = invalidateKeys;

  useEffect(() => {
    if (!enabled) return;

    let ws: WebSocket | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const connectWebSocket = async () => {
      try {
        const authMe = await apiClient<{ organisation_id: string }>('/api/v1/auth/me');
        if (!authMe.organisation_id || disposed) return;

        const token = getSessionToken();
        if (!token || disposed) return;

        const base = new URL(getApiBaseUrl() || window.location.origin, window.location.origin);
        base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${base.origin}/ws/ops/${authMe.organisation_id}`);

        ws.onopen = () => {
          ws?.send(JSON.stringify({ type: 'auth', token }));
        };

        ws.onmessage = (event) => {
          if (event.data === 'pong') return;
          try {
            const msg = JSON.parse(event.data) as OpsWebSocketMessage;
            if (msg?.type === 'auth_ok') {
              setWsConnected(true);
              return;
            }
            onEventRef.current?.(msg);
          } catch {
            // Non-JSON payload still triggers query invalidation below.
          }
          keysRef.current.forEach((queryKey) => {
            queryClient.invalidateQueries({ queryKey });
          });
        };

        ws.onclose = () => {
          setWsConnected(false);
          if (!disposed) {
            reconnectTimeout = setTimeout(connectWebSocket, 5000);
          }
        };

        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        // Fallback silently to REST polling.
      }
    };

    connectWebSocket();

    return () => {
      disposed = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      ws?.close();
    };
  }, [enabled, queryClient]);

  return { wsConnected };
}
