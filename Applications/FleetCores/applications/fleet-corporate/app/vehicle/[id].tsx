import { useLocalSearchParams } from 'expo-router';
import { VehicleDetailScreen as SharedVehicleDetailScreen } from '@zolexora/fleet-mobile/screens/vehicle-detail';
import { apiClient } from '../../src/lib/api';
import { dutiesService } from '../../src/services/dutiesService';

export default function VehicleDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <SharedVehicleDetailScreen id={id} apiClient={apiClient} dutiesService={dutiesService} />;
}
