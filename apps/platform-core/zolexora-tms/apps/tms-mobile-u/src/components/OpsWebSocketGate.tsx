/**
 * OpsWebSocketGate – connects real-time trip/booking WebSocket updates
 * and registers push notification tokens while authenticated.
 */

import { useAuth } from '../context/AuthContext';
import { useOpsWebSocket } from '../lib/useOpsWebSocket';
import { usePushNotifications } from '../lib/usePushNotifications';

export function OpsWebSocketGate() {
  const { organisation, isAuthenticated } = useAuth();
  const orgId = isAuthenticated ? organisation?.id : null;
  useOpsWebSocket(orgId);
  usePushNotifications(isAuthenticated);
  return null;
}
