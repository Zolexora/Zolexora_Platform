import { useCallback } from 'react';
import { OfflineBanner as SharedOfflineBanner } from '@zolexora/fleet-mobile/components/OfflineBanner';
import { storage } from '../lib/storage';

export function OfflineBanner() {
  const getQueuedCount = useCallback(async () => (await storage.getQueuedGpsPings()).length, []);
  return <SharedOfflineBanner getQueuedCount={getQueuedCount} />;
}
