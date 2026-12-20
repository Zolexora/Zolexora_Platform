import { OpsToastBanner as SharedOpsToastBanner } from '@zolexora/fleet-mobile/components/OpsToastBanner';
import { onOpsToast } from '../lib/useOpsWebSocket';

export function OpsToastBanner() {
  return <SharedOpsToastBanner subscribe={onOpsToast} />;
}
