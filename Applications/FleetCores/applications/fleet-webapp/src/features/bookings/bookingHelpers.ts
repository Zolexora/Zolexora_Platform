import type {
  Booking,
  BookingCreate,
  BookingOperationalStatus,
  BookingServiceType,
} from '../../types';

// ── Helpers ──────────────────────────────────────────────────────────────────

export function toLocalDateTimeInput(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function isIstNightShift(dtStr?: string): boolean {
  if (!dtStr) return false;
  const d = new Date(dtStr);
  if (Number.isNaN(d.getTime())) return false;
  const istMinutes = d.getUTCHours() * 60 + d.getUTCMinutes() + 330;
  const istHour = Math.floor((istMinutes % 1440) / 60);
  return istHour >= 20 || istHour < 6;
}

export function getPassengerSummary(b: Booking): { leadName?: string; count: number } {
  const pax = b.route_info?.passengers;
  if (Array.isArray(pax) && pax.length > 0) {
    return { leadName: pax[0]?.name, count: pax.length };
  }
  return {
    leadName: undefined,
    count: Number(b.route_info?.count || 0),
  };
}

export function getCargoSummary(b: Booking): { label?: string; totalWeight: number; itemCount: number } {
  const items = b.route_info?.cargo_items;
  if (Array.isArray(items) && items.length > 0) {
    const label = items.map((i) => i.material).filter(Boolean).join(', ');
    const totalWeight = items.reduce((acc, i) => acc + (Number(i.weight_kg) || 0), 0);
    return { label, totalWeight, itemCount: items.length };
  }
  return {
    label: b.route_info?.material,
    totalWeight: Number(b.route_info?.weight_kg || 0),
    itemCount: b.route_info?.material ? 1 : 0,
  };
}

export function bookingStatusClass(status: BookingOperationalStatus): string {
  switch (status) {
    case 'DRAFT':       return 'bg-slate-800 text-slate-400 border border-slate-700';
    case 'REQUESTED':   return 'bg-amber-500/10 text-amber-300 border border-amber-500/30';
    case 'CONFIRMED':   return 'bg-silver-900/60 text-silver-300 border border-silver-700/30';
    case 'IN_PROGRESS': return 'bg-navy-900/40 text-silver-400 border border-navy-600/20';
    case 'COMPLETED':   return 'bg-blue-500/10 text-blue-400 border border-blue-500/20';
    case 'CANCELLED':   return 'bg-rose-500/10 text-rose-400 border border-rose-500/20';
    case 'TEMPLATE':    return 'bg-indigo-500/10 text-indigo-300 border border-indigo-500/30';
    default:            return 'bg-slate-700/20 text-slate-400';
  }
}

export function reqStatusClass(status: string): string {
  switch (status) {
    case 'CONFIRMED': return 'bg-silver-900/60 text-silver-300 border border-silver-700/30';
    case 'REQUESTED': return 'bg-navy-800/40 text-silver-400 border border-navy-600/20';
    case 'DRAFT':     return 'bg-slate-800 text-slate-400 border border-slate-700';
    default:          return 'bg-rose-500/10 text-rose-400 border border-rose-500/20';
  }
}

export function sourceBadgeClass(source: string): string {
  switch (source) {
    case 'BULK_CSV': return 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30';
    case 'ROSTER':   return 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30';
    default:         return 'bg-slate-800 text-slate-300 border-slate-700';
  }
}

// ── Empty booking form ───────────────────────────────────────────────────────

export function createEmptyRequest(
  defaultServiceType: BookingServiceType = 'PASSENGER',
  initialStatus: 'DRAFT' | 'REQUESTED' = 'DRAFT',
): BookingCreate {
  return {
    customer_id: '',
    booking_type: '',
    service_type: defaultServiceType,
    duty_start_time: '',
    duty_end_time: '',
    route_info: {
      route_code: '',
      start_odometer: '',
      end_odometer: '',
      passengers: [{ name: '', gender: '', phone: '', email: '', employee_id: '', boarding_pin: '', pickup_address: '', drop_address: '' }],
      cargo_items: [{ material: '', weight_kg: '', quantity: '', notes: '', pickup_address: '', drop_address: '' }],
    },
    vehicle_requirements: {
      vehicle_type: '',
      min_capacity: '',
      body_type: '',
      vehicle_registration_number: '',
      vehicle_owner: '',
      ac_required: false,
      notes: '',
    },
    driver_requirements: {
      license_class: '',
      language: '',
      uniform_required: false,
      badge_required: false,
      notes: '',
    },
    stops: [],
    eway_bill_number: '',
    eway_bill_valid_until: '',
    escort_required: undefined,
    escort_guard_name: '',
    boarding_pin: '',
    operational_instructions: '',
    status: initialStatus,
  };
}

// ── Status filter tabs ───────────────────────────────────────────────────────

export type BookingTab = 'bookings' | 'requests';
export type StatusFilter = 'ALL' | BookingOperationalStatus;
export type BookingCreationAction = 'request' | 'bulk';
export interface BookingPageResponse {
  items: Booking[];
  total: number;
  status_counts: Partial<Record<BookingOperationalStatus, number>>;
}
export const BOOKINGS_PAGE_SIZE = 100;
export interface BookingRateCardVersion {
  id: string;
  version_number: number;
  effective_from: string;
  effective_to?: string | null;
}

export interface BookingRateCard {
  id: string;
  name: string;
  customer_id: string | null;
  service_type: string;
  is_active: boolean;
  currency: string;
  versions: BookingRateCardVersion[];
}

export interface BookingRateCardOption extends BookingRateCardVersion {
  cardName: string;
  currency: string;
}

export function isEffectiveRateCardVersion(version: BookingRateCardVersion, at = new Date()): boolean {
  const effectiveFrom = new Date(version.effective_from);
  const effectiveTo = version.effective_to ? new Date(version.effective_to) : null;
  return !Number.isNaN(effectiveFrom.getTime()) && effectiveFrom <= at && (!effectiveTo || effectiveTo > at);
}

export function getSelectableRateCardVersions(
  rateCards: BookingRateCard[],
  customerId?: string,
  serviceCode?: string,
): BookingRateCardOption[] {
  if (!customerId || !serviceCode) return [];
  return rateCards
    .filter((card) => card.is_active && card.customer_id === customerId && card.service_type === serviceCode)
    .flatMap((card) =>
      card.versions
        .filter((version) => isEffectiveRateCardVersion(version))
        .map((version) => ({ ...version, cardName: card.name, currency: card.currency })),
    );
}

export const STATUS_FILTERS: { label: string; value: StatusFilter }[] = [
  { label: 'All', value: 'ALL' },
  { label: 'Confirmed', value: 'CONFIRMED' },
  { label: 'In Progress', value: 'IN_PROGRESS' },
  { label: 'Completed', value: 'COMPLETED' },
  { label: 'Cancelled', value: 'CANCELLED' },
];

export function parseExportDate(value: string): string | null {
  if (!value.trim()) return '';
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function formatExportDateInput(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
}
