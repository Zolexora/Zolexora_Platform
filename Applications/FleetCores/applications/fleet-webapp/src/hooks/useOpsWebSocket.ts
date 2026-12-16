import { useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { getBusinessAccessToken, loadBusinessSession } from '@zolexora/auth-client/business-session';
import { useAuth } from '../features/auth/useAuth';
import { getApiBaseUrl } from '../lib/api';
import { AUTH_SERVICE_PUBLIC_URL } from '../lib/runtime';
import { getPersonalToken } from '../lib/session';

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

const PING_INTERVAL_MS = 30_000;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_CONSECUTIVE_AUTH_CLOSES = 3;

async function resolveWsToken(): Promise<string | null> {
  const authUrl = AUTH_SERVICE_PUBLIC_URL();
  if (authUrl && loadBusinessSession()) {
    const token = await getBusinessAccessToken(authUrl).catch(() => null);
    if (token) return token;
  }
  return getPersonalToken();
}

/**
 * Shared real-time WebSocket hook for `/ws/ops/{organisation_id}`.
 * Sends a fresh bearer token in the initial auth frame and invalidates matching queries on events.
 */
export function useOpsWebSocket({
  invalidateKeys = [],
  onEvent,
  enabled = true,
}: UseOpsWebSocketOptions = {}) {
  const queryClient = useQueryClient();
  const { authMe } = useAuth();
  const orgId = authMe?.organisation_id;
  const [wsConnected, setWsConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  const keysRef = useRef(invalidateKeys);

  onEventRef.current = onEvent;
  keysRef.current = invalidateKeys;

  useEffect(() => {
    if (!enabled || !orgId) return;

    let ws: WebSocket | null = null;
    let pingInterval: ReturnType<typeof setInterval> | undefined;
    let reconnectTimeout: ReturnType<typeof setTimeout> | undefined;
    let backoffMs = BASE_BACKOFF_MS;
    let consecutiveAuthCloses = 0;
    let disposed = false;

    const clearPing = () => {
      if (pingInterval) {
        clearInterval(pingInterval);
        pingInterval = undefined;
      }
    };

    const connectWebSocket = async () => {
      try {
        const token = await resolveWsToken();
        if (!token || disposed) return;

        const base = new URL(getApiBaseUrl() || window.location.origin, window.location.origin);
        base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = new WebSocket(`${base.origin}/ws/ops/${orgId}`);
        ws = socket;

        socket.onopen = () => {
          if (disposed) {
            socket.close();
            return;
          }
          backoffMs = BASE_BACKOFF_MS;
          socket.send(JSON.stringify({ type: 'auth', token }));
          clearPing();
          pingInterval = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send('ping');
            }
          }, PING_INTERVAL_MS);
        };

        socket.onmessage = (event) => {
          if (event.data === 'pong') return;
          try {
            const msg = JSON.parse(event.data) as OpsWebSocketMessage;
            if (msg?.type === 'auth_ok') {
              consecutiveAuthCloses = 0;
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

        socket.onclose = (ev) => {
          clearPing();
          setWsConnected(false);
          if (ws === socket) ws = null;
          if (disposed) return;

          if (ev.code === 1008) {
            consecutiveAuthCloses += 1;
            if (consecutiveAuthCloses >= MAX_CONSECUTIVE_AUTH_CLOSES) {
              return;
            }
          } else {
            consecutiveAuthCloses = 0;
          }

          const delay = backoffMs;
          backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
          reconnectTimeout = setTimeout(() => {
            void connectWebSocket();
          }, delay);
        };

        socket.onerror = () => {
          socket.close();
        };
      } catch {
        // Fallback silently to REST polling.
      }
    };

    void connectWebSocket();

    return () => {
      disposed = true;
      clearPing();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [enabled, orgId, queryClient]);

  return { wsConnected };
}
