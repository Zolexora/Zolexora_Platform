import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { BookingsPage } from './BookingsPage';
import { DutiesPage } from '../duties/DutiesPage';
import { OperationsPage } from '../operations/OperationsPage';

type WorkspaceView = 'all' | 'bookings' | 'duties';

export function BookingsWorkspacePage() {
  const { isCommander, hasPermission } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const canManageBookings = isCommander || ['view', 'create', 'edit', 'confirm'].some((action) => hasPermission('operations', 'bookings', action));
  const canManageDuties = isCommander || ['view', 'create', 'edit', 'assign', 'complete'].some((action) => hasPermission('operations', 'duties', action)) || ['view', 'assign'].some((action) => hasPermission('operations', 'dispatch', action));
  const requestedView = searchParams.get('view');
  const preferredView: WorkspaceView = requestedView === 'duties' || searchParams.has('dutyId')
    ? 'duties'
    : requestedView === 'bookings'
      ? 'bookings'
      : 'all';
  const view: WorkspaceView = preferredView === 'bookings' && !canManageBookings
    ? (canManageDuties ? 'duties' : 'all')
    : preferredView === 'duties' && !canManageDuties
      ? (canManageBookings ? 'bookings' : 'all')
      : preferredView;
  const action = searchParams.get('action');
  const initialAction = action === 'create' || action === 'export' || action === 'import' || action === 'rosters' || action === 'edit' ? action : undefined;
  const initialBookingId = searchParams.get('bookingId');
  const initialBookingIds = (searchParams.get('bookingIds') ?? '').split(',').filter(Boolean);
  const showBookingModal = view === 'bookings' && (['create', 'export', 'import', 'rosters', 'edit'].includes(action ?? '') || Boolean(initialBookingId));
  const closeActionModal = () => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.delete('action');
    next.delete('bookingId');
    next.delete('bookingIds');
    next.set('view', 'all');
    return next;
  });
  return (
    <div className="space-y-4 px-[5px] py-3">
      {view === 'all' || showBookingModal
        ? <OperationsPage />
        : view === 'bookings'
          ? <BookingsPage initialAction={initialAction} initialBookingId={initialBookingId} />
          : <DutiesPage />}
      {showBookingModal && <BookingsPage modalOnly initialAction={initialAction} initialBookingId={initialBookingId} initialBookingIds={initialBookingIds} onActionClose={closeActionModal} />}
    </div>
  );
}
