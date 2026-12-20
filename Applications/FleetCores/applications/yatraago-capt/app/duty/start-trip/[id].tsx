import { useLocalSearchParams } from 'expo-router';
import { StartTripScreen as SharedStartTripScreen } from '@zolexora/fleet-mobile/screens/start-trip';
import { dutiesService } from '../../../src/services/dutiesService';
import { useDriverLocation } from '../../../src/lib/useDriverLocation';

export default function StartTripScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const location = useDriverLocation(null);
  return <SharedStartTripScreen dutyId={id} dutiesService={dutiesService} location={location} />;
}
