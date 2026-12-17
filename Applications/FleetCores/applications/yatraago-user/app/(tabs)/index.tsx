import React from 'react';
import {
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/context/AuthContext';
import { dutiesService } from '../../src/services/dutiesService';
import { apiClient, isConflictError } from '../../src/lib/api';
import { theme } from '../../src/lib/theme';
import { Card } from '../../src/components/Card';
import { Button } from '../../src/components/Button';
import { StatusBadge } from '../../src/components/StatusBadge';
import { DutyStatus } from '../../src/types/fleetcores';

interface BookingSummary {
  id: string;
  booking_number: string;
  service_type?: string;
  status: string;
  duty_start_time?: string | null;
  route_info?: {
    passengers?: Array<{ pickup_address?: string; drop_address?: string }>;
    cargo_items?: Array<{ pickup_address?: string; drop_address?: string }>;
    pickup_address?: string;
    drop_address?: string;
  };
}

interface YatraagoRide {
  id: string;
  request_number: string;
  status: string;
  vehicle_category: string;
  pickup_address: string;
  drop_address: string;
  boarding_pin?: string | null;
  captain_name?: string | null;
  captain_phone?: string | null;
  source_organisation_name?: string | null;
  booking_number?: string | null;
  booking_status?: string | null;
  duty_status?: string | null;
  offered_fare?: number | null;
}

export default function PassengerHomeScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { me, activeOrg } = useAuth();

  const { data: duties = [], refetch, isLoading } = useQuery({
    queryKey: ['passenger-duties', activeOrg?.organisation_id],
    queryFn: () => dutiesService.getDuties(),
    enabled: !!activeOrg?.organisation_id,
    refetchInterval: 20_000,
  });

  const { data: bookings = [], refetch: refetchBookings } = useQuery({
    queryKey: ['passenger-bookings', activeOrg?.organisation_id],
    queryFn: () => apiClient<BookingSummary[]>('/api/v1/bookings?limit=5'),
    enabled: !!activeOrg?.organisation_id,
  });

  const { data: myRides = [], refetch: refetchRides } = useQuery({
    queryKey: ['yatraago-my-rides', me?.id],
    queryFn: () => apiClient<YatraagoRide[]>('/api/v1/yatraago/my-rides'),
    enabled: !!me?.id,
    refetchInterval: 15_000,
  });

  const cancelRideMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient(`/api/v1/yatraago/rides/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['yatraago-my-rides'] });
    },
    onError: (err: Error) => {
      if (isConflictError(err)) {
        qc.invalidateQueries({ queryKey: ['yatraago-my-rides'] });
      }
      Alert.alert(isConflictError(err) ? 'Cannot Cancel Ride' : 'Cancel Failed', err.message);
    },
  });

  const activeYatraaRide = myRides.find(
    (r) => r.status !== 'COMPLETED' && r.status !== 'CANCELLED',
  );
  const activeTrip = duties.find(
    (d) => d.status !== DutyStatus.DUTY_COMPLETED && d.status !== DutyStatus.CANCELLED,
  );
  const completedCount =
    duties.filter((d) => d.status === DutyStatus.DUTY_COMPLETED).length +
    myRides.filter((r) => r.status === 'COMPLETED').length;
  const boardingPin =
    activeTrip?.booking?.boarding_pin ||
    activeTrip?.booking?.stops?.find((s) => String(s.stop_type).toUpperCase() === 'PICKUP')?.boarding_pin ||
    null;

  const greeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
  };

  const displayName = me?.full_name || me?.email || 'Rider';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => {
              if (activeOrg?.organisation_id) {
                refetch();
                refetchBookings();
              }
              if (me?.id) refetchRides();
            }}
            tintColor={theme.colors.primaryLight}
          />
        }
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.greeting}>{greeting()},</Text>
            <Text style={styles.userName}>{displayName}</Text>
            {activeOrg && <Text style={styles.orgName}>{activeOrg.organisation_name}</Text>}
          </View>
          <View style={styles.rolePill}>
            <Text style={styles.rolePillText}>YatraaGo</Text>
          </View>
        </View>

        <Card style={styles.ctaCard} highlight>
          <Text style={styles.ctaTitle}>Where are you heading?</Text>
          <Text style={styles.ctaSub}>
            Book a ride or corporate shuttle and track your cab live with a secure boarding PIN.
          </Text>
          <Button
            title="🚖  Book a Ride"
            variant="primary"
            size="lg"
            onPress={() => router.push('/booking/new')}
          />
        </Card>

        <View style={styles.statsRow}>
          <Card style={styles.statCard}>
            <Text style={styles.statValue}>{activeTrip || activeYatraaRide ? 1 : 0}</Text>
            <Text style={styles.statLabel}>Active Ride</Text>
          </Card>
          <Card style={styles.statCard}>
            <Text style={styles.statValue}>{bookings.length + myRides.length}</Text>
            <Text style={styles.statLabel}>Requests</Text>
          </Card>
          <Card style={styles.statCard}>
            <Text style={styles.statValue}>{completedCount}</Text>
            <Text style={styles.statLabel}>Completed</Text>
          </Card>
        </View>

        {activeYatraaRide && (
          <Card style={styles.activeTripCard} highlight>
            <View style={styles.activeTripHeader}>
              <Text style={styles.activeTripTitle}>🚖  {activeYatraaRide.request_number}</Text>
              <StatusBadge status={activeYatraaRide.status} />
            </View>
            {activeYatraaRide.boarding_pin && (
              <View style={styles.pinBanner}>
                <Text style={styles.pinBannerLabel}>Share Boarding PIN</Text>
                <Text style={styles.pinBannerValue}>{activeYatraaRide.boarding_pin}</Text>
              </View>
            )}
            <View style={styles.addressRow}>
              <Text style={styles.addressIcon}>📍</Text>
              <Text style={styles.addressText} numberOfLines={1}>{activeYatraaRide.pickup_address}</Text>
            </View>
            <View style={styles.addressArrow} />
            <View style={styles.addressRow}>
              <Text style={styles.addressIcon}>🏁</Text>
              <Text style={styles.addressText} numberOfLines={1}>{activeYatraaRide.drop_address}</Text>
            </View>
            {activeYatraaRide.captain_name && (
              <Text style={styles.stopsCount}>
                Captain: {activeYatraaRide.captain_name}
                {activeYatraaRide.captain_phone ? ` (${activeYatraaRide.captain_phone})` : ''}
              </Text>
            )}
            {activeYatraaRide.booking_number && (
              <Text style={styles.stopsCount}>
                Operator: {activeYatraaRide.source_organisation_name || 'Fleet Partner'} · {activeYatraaRide.booking_number}
                {activeYatraaRide.duty_status ? ` · ${activeYatraaRide.duty_status}` : ''}
              </Text>
            )}
            {activeYatraaRide.status === 'OPEN' && (
              <View style={{ marginTop: 10 }}>
                <Button
                  title="Cancel Ride Request"
                  variant="outline"
                  size="sm"
                  loading={cancelRideMutation.isPending}
                  onPress={() => cancelRideMutation.mutate(activeYatraaRide.id)}
                />
              </View>
            )}
          </Card>
        )}

        {activeTrip && (
          <TouchableOpacity
            onPress={() => router.push(`/duty/passenger-trip?id=${activeTrip.id}`)}
            activeOpacity={0.85}
          >
            <Card style={styles.activeTripCard} highlight>
              <View style={styles.activeTripHeader}>
                <Text style={styles.activeTripTitle}>🚕  Live Trip</Text>
                <StatusBadge status={activeTrip.status} />
              </View>

              {boardingPin && (
                <View style={styles.pinBanner}>
                  <Text style={styles.pinBannerLabel}>Boarding PIN</Text>
                  <Text style={styles.pinBannerValue}>{boardingPin}</Text>
                </View>
              )}

              <Text style={styles.tripNumber}>{activeTrip.duty_number}</Text>
              {activeTrip.booking && (
                <>
                  <View style={styles.addressRow}>
                    <Text style={styles.addressIcon}>📍</Text>
                    <Text style={styles.addressText} numberOfLines={1}>
                      {activeTrip.booking.pickup_address}
                    </Text>
                  </View>
                  <View style={styles.addressArrow} />
                  <View style={styles.addressRow}>
                    <Text style={styles.addressIcon}>🏁</Text>
                    <Text style={styles.addressText} numberOfLines={1}>
                      {activeTrip.booking.drop_address}
                    </Text>
                  </View>
                  {!!activeTrip.booking.stops?.length && (
                    <Text style={styles.stopsCount}>
                      {activeTrip.booking.stops.length} route stop{activeTrip.booking.stops.length === 1 ? '' : 's'}
                    </Text>
                  )}
                </>
              )}
              <Text style={styles.tapHint}>Tap for live tracking, PIN & stops →</Text>
            </Card>
          </TouchableOpacity>
        )}

        {myRides.length > 0 && (
          <View style={{ marginBottom: theme.spacing.lg }}>
            <Text style={styles.sectionTitle}>YatraaGo Rides</Text>
            {myRides.slice(0, 4).map((r) => (
              <Card key={r.id} style={styles.bookingCard}>
                <View style={styles.bookingRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bookingNum}>
                      {r.request_number} · {r.vehicle_category}
                    </Text>
                    <Text style={styles.bookingRoute} numberOfLines={1}>
                      {r.pickup_address} → {r.drop_address}
                    </Text>
                  </View>
                  <StatusBadge status={r.status} />
                </View>
              </Card>
            ))}
          </View>
        )}

        {bookings.length > 0 && (
          <View style={{ marginBottom: theme.spacing.lg }}>
            <Text style={styles.sectionTitle}>Recent Ride Requests</Text>
            {bookings.slice(0, 4).map((b) => {
              const items = b.service_type === 'CARGO' ? b.route_info?.cargo_items : b.route_info?.passengers;
              const first = items?.[0];
              const pickup = first?.pickup_address || b.route_info?.pickup_address || 'Pickup';
              const drop = first?.drop_address || b.route_info?.drop_address || 'Drop';
              return (
              <Card key={b.id} style={styles.bookingCard}>
                <View style={styles.bookingRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bookingNum}>{b.booking_number}</Text>
                    <Text style={styles.bookingRoute} numberOfLines={1}>
                      {pickup} → {drop}
                    </Text>
                  </View>
                  <StatusBadge status={b.status} />
                </View>
              </Card>
              );
            })}
          </View>
        )}

        <Text style={styles.sectionTitle}>Quick Actions</Text>
        <View style={styles.actionsGrid}>
          {[
            { label: 'Book a Ride', icon: '🚖', route: '/booking/new' },
            { label: 'My Trips', icon: '🗺️', route: '/duties' },
            { label: 'Account', icon: '👤', route: '/profile' },
          ].map((action) => (
            <TouchableOpacity
              key={action.label}
              style={styles.actionCard}
              onPress={() => router.push(action.route as any)}
            >
              <Text style={styles.actionIcon}>{action.icon}</Text>
              <Text style={styles.actionLabel}>{action.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  scroll: { flex: 1 },
  content: { padding: theme.spacing.lg, paddingBottom: theme.spacing.xxxl },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: theme.spacing.lg,
    gap: theme.spacing.sm,
  },
  headerLeft: { flex: 1 },
  greeting: { fontSize: 14, color: theme.colors.textSecondary },
  userName: { fontSize: 22, fontWeight: '800', color: theme.colors.textPrimary },
  orgName: { fontSize: 12, color: theme.colors.textMuted, marginTop: 2 },
  rolePill: {
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs + 2,
    backgroundColor: 'rgba(34, 211, 238, 0.14)',
  },
  rolePillText: { fontSize: 11, fontWeight: '800', color: '#22D3EE', textTransform: 'uppercase' },
  ctaCard: { marginBottom: theme.spacing.lg, padding: theme.spacing.lg },
  ctaTitle: { fontSize: 18, fontWeight: '800', color: theme.colors.textPrimary, marginBottom: 4 },
  ctaSub: { fontSize: 13, color: theme.colors.textSecondary, marginBottom: theme.spacing.md, lineHeight: 19 },
  statsRow: { flexDirection: 'row', gap: theme.spacing.sm, marginBottom: theme.spacing.lg },
  statCard: { flex: 1, alignItems: 'center', padding: theme.spacing.md },
  statValue: { fontSize: 24, fontWeight: '900', color: theme.colors.textPrimary },
  statLabel: { fontSize: 11, color: theme.colors.textMuted, marginTop: 2, textAlign: 'center' },
  activeTripCard: { marginBottom: theme.spacing.lg, padding: theme.spacing.lg },
  activeTripHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  activeTripTitle: { fontSize: 13, fontWeight: '700', color: theme.colors.primaryLight },
  pinBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: theme.radius.sm,
    backgroundColor: theme.colors.primaryMuted,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  pinBannerLabel: { fontSize: 12, fontWeight: '700', color: theme.colors.textSecondary },
  pinBannerValue: { fontSize: 20, fontWeight: '900', letterSpacing: 4, color: theme.colors.primaryLight },
  tripNumber: { fontSize: 16, fontWeight: '800', color: theme.colors.textPrimary, marginBottom: theme.spacing.sm },
  addressRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 4 },
  addressIcon: { fontSize: 14, marginTop: 2 },
  addressText: { flex: 1, fontSize: 13, color: theme.colors.textSecondary },
  addressArrow: { height: 1, backgroundColor: theme.colors.border, marginVertical: 4, marginLeft: 22 },
  stopsCount: { fontSize: 12, color: theme.colors.textMuted, marginTop: 6 },
  tapHint: { fontSize: 12, color: theme.colors.primaryLight, marginTop: theme.spacing.md, textAlign: 'right' },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: theme.colors.textSecondary,
    marginBottom: theme.spacing.md,
    marginTop: theme.spacing.sm,
  },
  bookingCard: { marginBottom: theme.spacing.sm, padding: theme.spacing.md },
  bookingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bookingNum: { fontSize: 14, fontWeight: '700', color: theme.colors.textPrimary },
  bookingRoute: { fontSize: 12, color: theme.colors.textSecondary, marginTop: 2 },
  actionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  actionCard: {
    width: '31%',
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderSubtle,
    padding: theme.spacing.md,
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  actionIcon: { fontSize: 22 },
  actionLabel: { fontSize: 12, fontWeight: '600', color: theme.colors.textPrimary, textAlign: 'center' },
});
