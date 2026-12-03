import { BookingsPage } from '../bookings/BookingsPage';

/** Client view of bookings — reuses the shared BookingsPage component. */
export function ClientBookingsPage() {
  return <BookingsPage initialStatus="REQUESTED" />;
}
