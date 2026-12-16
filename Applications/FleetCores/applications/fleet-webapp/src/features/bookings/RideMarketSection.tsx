import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Navigation, Send, X } from 'lucide-react';
import { apiClient } from '../../lib/api';
import type { Booking } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';
import { getRouteAddresses } from './exportBookingsCsv';

export interface RideRequestRow {
  id: string;
  request_number: string;
  kind: string;
  status: string;
  requester_name?: string | null;
  requester_phone?: string | null;
  captain_name?: string | null;
  captain_phone?: string | null;
  vehicle_category: string;
  pickup_address: string;
  drop_address: string;
  duty_start_time?: string | null;
  offered_fare?: number | null;
  booking_id?: string | null;
  booking_number?: string | null;
  notes?: string | null;
}

export function YatraaGoIntakePanel() {
  const queryClient = useQueryClient();

  const { data: openYatraago = [], isLoading } = useQuery({
    queryKey: ['yatraago-requests', 'OPEN'],
    queryFn: () => apiClient<RideRequestRow[]>('/api/v1/bookings/yatraago-requests?status=OPEN'),
    refetchInterval: 20_000,
  });

  const { data: captainDispatches = [] } = useQuery({
    queryKey: ['captain-market-corp'],
    queryFn: () => apiClient<RideRequestRow[]>('/api/v1/captain-market/requests?tab=all&kind=CORPORATE_CAPTAIN_REQUEST'),
    refetchInterval: 20_000,
  });

  const takeMutation = useMutation({
    mutationFn: (requestId: string) =>
      apiClient<{ booking_number: string }>(`/api/v1/bookings/yatraago-requests/${requestId}/take`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      toast.success(`Claimed as requested booking ${res.booking_number}`);
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['yatraago-requests'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (!isLoading && openYatraago.length === 0 && captainDispatches.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      {openYatraago.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Navigation className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                Incoming YatraaGo Ride Requests ({openYatraago.length})
              </h3>
            </div>
            <span className="text-xs text-slate-400">Take a ride to create a Requested booking</span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {openYatraago.map((r) => (
              <div key={r.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-emerald-400">{r.request_number}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{r.vehicle_category}</span>
                    {r.requester_name && <span className="text-slate-300">{r.requester_name}</span>}
                    {r.offered_fare ? <span className="text-amber-300">Rs {r.offered_fare}</span> : null}
                  </div>
                  <div className="text-sm text-white truncate mt-0.5">
                    {r.pickup_address} {'->'} {r.drop_address}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => takeMutation.mutate(r.id)}
                  disabled={takeMutation.isPending}
                  className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                >
                  Take as Booking
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {captainDispatches.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-2">
          <div className="flex items-center gap-2">
            <Send className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">
              Individual Captain Requests ({captainDispatches.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-800/70">
            {captainDispatches.slice(0, 8).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-sky-300 mr-2">{r.request_number}</span>
                  {r.booking_number && <span className="text-slate-400 mr-2">[{r.booking_number}]</span>}
                  <span className="text-slate-200">{r.pickup_address} {'->'} {r.drop_address}</span>
                </div>
                <div className="flex items-center gap-2">
                  {r.captain_name && <span className="text-slate-300">Captain: {r.captain_name}</span>}
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 font-semibold text-slate-200">{r.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function RequestCaptainModal({
  booking,
  onClose,
}: {
  booking: Booking | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [vehicleCategory, setVehicleCategory] = useState('SEDAN');
  const [offeredFare, setOfferedFare] = useState('');
  const [notes, setNotes] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      apiClient<RideRequestRow>('/api/v1/captain-market/requests', {
        method: 'POST',
        body: JSON.stringify({
          booking_id: booking?.id,
          vehicle_category: vehicleCategory,
          offered_fare: offeredFare.trim() ? Number(offeredFare) : undefined,
          notes: notes.trim() || undefined,
        }),
      }),
    onSuccess: (res) => {
      toast.success(`Captain request ${res.request_number} published to YatraaGo Captain`);
      queryClient.invalidateQueries({ queryKey: ['captain-market-corp'] });
      onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (!booking) return null;
  const { pickup: rawPickup, drop: rawDrop } = getRouteAddresses(booking);
  const pickup = rawPickup || 'Pickup';
  const drop = rawDrop || 'Drop';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-white">Request Individual Captain</h3>
            <p className="text-xs text-slate-400 font-mono">{booking.booking_number}</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 text-xs text-slate-300">
          {pickup} {'->'} {drop}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Vehicle Category</label>
            <SearchableSelect
              value={vehicleCategory}
              onChange={(e) => setVehicleCategory(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              {['AUTO', 'MOTO', 'SEDAN', 'SUV', 'MINI_BUS'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </SearchableSelect>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Offered Payout (Rs, optional)</label>
            <input
              type="number"
              min="1"
              step="1"
              value={offeredFare}
              onChange={(e) => setOfferedFare(e.target.value)}
              placeholder="e.g. 650"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Captain Instructions</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reporting gate, guest name, dress code..."
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {mutation.isPending ? 'Sending...' : 'Publish to Captains'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
