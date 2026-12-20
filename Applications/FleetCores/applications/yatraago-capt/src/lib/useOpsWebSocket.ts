import { useOpsWebSocket as useSharedOpsWebSocket, onOpsToast } from '@zolexora/fleet-mobile/lib/useOpsWebSocket';
import { authApi } from './authApi';
import { config } from './config';

export { onOpsToast };

export function useOpsWebSocket(orgId: string | null | undefined) {
  useSharedOpsWebSocket(orgId, () => authApi.getValidAccessToken(), () => config.apiBaseUrl());
}
