import { DutiesScreen as SharedDutiesScreen } from '@zolexora/fleet-mobile/screens/duties';
import { useAuth } from '../../src/context/AuthContext';
import { dutiesService } from '../../src/services/dutiesService';

export default function DutiesScreen() {
  const auth = useAuth();
  return <SharedDutiesScreen auth={auth} dutiesService={dutiesService} />;
}
