import { useLocalSearchParams } from 'expo-router';
import { CompleteTripScreen as SharedCompleteTripScreen } from '@zolexora/fleet-mobile/screens/complete-trip';
import { isConflictError, isRateLimitError } from '../../../src/lib/api';
import { dutiesService } from '../../../src/services/dutiesService';
import { useDriverLocation } from '../../../src/lib/useDriverLocation';

export default function CompleteTripScreen() {
  const { trip_id: tripId, duty_id: dutyId } = useLocalSearchParams<{ trip_id: string; duty_id?: string }>();
  const location = useDriverLocation(tripId);
  return <SharedCompleteTripScreen tripId={tripId} dutyId={dutyId} dutiesService={dutiesService} location={location} isConflictError={isConflictError} isRateLimitError={isRateLimitError} />;
}
