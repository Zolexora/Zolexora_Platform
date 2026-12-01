import { DutiesPage } from '../duties/DutiesPage';

/** Client trip-tracking view — reuses DutiesPage in real-time client tracking mode. */
export function ClientDutiesPage() {
  return <DutiesPage clientPortal />;
}
