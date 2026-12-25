import { useSearchParams } from 'react-router-dom';
import { BookingsPage } from './BookingsPage';
import { OperationsPage } from '../operations/OperationsPage';

const MODAL_ACTIONS = new Set(['create', 'export', 'import', 'rosters', 'edit']);

export function BookingsWorkspacePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const action = searchParams.get('action');
  const initialAction = action && MODAL_ACTIONS.has(action)
    ? (action as 'create' | 'export' | 'import' | 'rosters' | 'edit')
    : undefined;
  const initialBookingIds = (searchParams.get('bookingIds') ?? '').split(',').filter(Boolean);
  const showBookingModal = Boolean(initialAction);

  const closeActionModal = () => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.delete('action');
    next.delete('bookingIds');
    next.delete('view');
    return next;
  });

  return (
    <div className="space-y-4 px-[5px] py-3">
      <OperationsPage />
      {showBookingModal && (
        <BookingsPage
          modalOnly
          initialAction={initialAction}
          initialBookingIds={initialBookingIds}
          onActionClose={closeActionModal}
        />
      )}
    </div>
  );
}
