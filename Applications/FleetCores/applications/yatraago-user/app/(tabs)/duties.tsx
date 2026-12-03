import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  TextInput,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/context/AuthContext';
import { apiClient } from '../../src/lib/api';
import { dutiesService } from '../../src/services/dutiesService';
import { theme } from '../../src/lib/theme';
import { Card } from '../../src/components/Card';
import { StatusBadge } from '../../src/components/StatusBadge';
import { Duty, DutyStatus } from '../../src/types/fleetcores';

const FILTER_OPTIONS: Array<{ label: string; value: 'ALL' | 'ACTIVE' | 'COMPLETED' }> = [
  { label: 'All', value: 'ALL' },
  { label: 'Active', value: 'ACTIVE' },
  { label: 'Completed', value: 'COMPLETED' },
];

function TripCard({ duty, onPress }: { duty: Duty; onPress: () => void }) {
  const scheduledDate = new Date(duty.scheduled_start_time);
  const timeStr = scheduledDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const dateStr = scheduledDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  const boardingPin =
    duty.booking?.boarding_pin ||
    duty.booking?.stops?.find((s) => String(s.stop_type).toUpperCase() === 'PICKUP')?.boarding_pin;

  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.85}>
      <Card style={styles.tripCard}>
        <View style={styles.tripCardHeader}>
          <View>
            <Text style={styles.tripNumber}>{duty.duty_number}</Text>
            <Text style={styles.tripDate}>{dateStr}  {timeStr}</Text>
          </View>
          <StatusBadge status={duty.status} />
        </View>

        {duty.booking && (
          <View style={styles.routeContainer}>
            <View style={styles.routeRow}>
              <Text style={styles.routeIcon}>📍</Text>
              <Text style={styles.routeText} numberOfLines={1}>{duty.booking.pickup_address}</Text>
            </View>
            <View style={styles.routeDivider} />
            <View style={styles.routeRow}>
              <Text style={styles.routeIcon}>🏁</Text>
              <Text style={styles.routeText} numberOfLines={1}>{duty.booking.drop_address}</Text>
            </View>
          </View>
        )}

        <View style={styles.metaRow}>
          {boardingPin && <Text style={styles.pinChip}>PIN: {boardingPin}</Text>}
          {!!duty.booking?.stops?.length && (
            <Text style={styles.metaChip}>{duty.booking.stops.length} stops</Text>
          )}
          {duty.vehicle && (
            <Text style={styles.metaChip}>🚖 {duty.vehicle.registration_number}</Text>
          )}
        </View>
      </Card>
    </TouchableOpacity>
  );
}

interface YatraagoRideItem {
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
  offered_fare?: number | null;
  created_at: string;
}

export default function PassengerTripsScreen() {
  const router = useRouter();
  const { activeOrg, me } = useAuth();
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'ACTIVE' | 'COMPLETED'>('ALL');
  const [searchText, setSearchText] = useState('');

  const { data: duties = [], refetch, isLoading } = useQuery({
    queryKey: ['passenger-duties', activeOrg?.organisation_id],
    queryFn: () => dutiesService.getDuties(),
    enabled: !!activeOrg?.organisation_id,
    refetchInterval: 20_000,
  });

  const {
    data: yatraaRides = [],
    refetch: refetchRides,
    isLoading: isRidesLoading,
  } = useQuery({
    queryKey: ['yatraago-my-rides', me?.id],
    queryFn: () => apiClient<YatraagoRideItem[]>('/api/v1/yatraago/my-rides'),
    enabled: !!me?.id,
    refetchInterval: 20_000,
  });

  const filteredRides = useMemo(() => {
    let list = yatraaRides;
    if (activeFilter === 'ACTIVE') {
      list = list.filter((r) => r.status !== 'COMPLETED' && r.status !== 'CANCELLED');
    } else if (activeFilter === 'COMPLETED') {
      list = list.filter((r) => r.status === 'COMPLETED');
    }
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      list = list.filter((r) =>
        r.request_number?.toLowerCase().includes(q) ||
        r.vehicle_category?.toLowerCase().includes(q) ||
        r.captain_name?.toLowerCase().includes(q) ||
        r.pickup_address?.toLowerCase().includes(q) ||
        r.drop_address?.toLowerCase().includes(q),
      );
    }
    return list;
  }, [yatraaRides, activeFilter, searchText]);

  const filtered = useMemo(() => {
    let list = duties;
    if (activeFilter === 'ACTIVE') {
      list = list.filter((d) => d.status !== DutyStatus.DUTY_COMPLETED && d.status !== DutyStatus.CANCELLED);
    } else if (activeFilter === 'COMPLETED') {
      list = list.filter((d) => d.status === DutyStatus.DUTY_COMPLETED);
    }
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      list = list.filter((d) =>
        d.duty_number?.toLowerCase().includes(q) ||
        d.vehicle?.registration_number?.toLowerCase().includes(q) ||
        d.driver?.full_name?.toLowerCase().includes(q) ||
        d.booking?.pickup_address?.toLowerCase().includes(q) ||
        d.booking?.drop_address?.toLowerCase().includes(q),
      );
    }
    return list;
  }, [duties, activeFilter, searchText]);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.title}>My Trips</Text>
        <Text style={styles.count}>{filtered.length + filteredRides.length} shown</Text>
      </View>

      <View style={styles.searchRow}>
        <TextInput
          style={styles.searchInput}
          placeholder="Search trip #, route, cab..."
          placeholderTextColor={theme.colors.textMuted}
          value={searchText}
          onChangeText={setSearchText}
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
      </View>

      <View style={styles.filterRow}>
        {FILTER_OPTIONS.map((opt) => (
          <TouchableOpacity
            key={opt.value}
            style={[styles.filterPill, activeFilter === opt.value && styles.filterPillActive]}
            onPress={() => setActiveFilter(opt.value)}
          >
            <Text style={[styles.filterText, activeFilter === opt.value && styles.filterTextActive]}>
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={isLoading || isRidesLoading}
            onRefresh={() => {
              if (activeOrg?.organisation_id) refetch();
              if (me?.id) refetchRides();
            }}
            tintColor={theme.colors.primaryLight}
          />
        }
        ListHeaderComponent={
          filteredRides.length > 0 ? (
            <View style={{ gap: theme.spacing.md, marginBottom: filtered.length > 0 ? theme.spacing.md : 0 }}>
              {filteredRides.map((r) => (
                <Card key={r.id} style={styles.tripCard}>
                  <View style={styles.tripCardHeader}>
                    <View>
                      <Text style={styles.tripNumber}>
                        {r.request_number} · {r.vehicle_category}
                      </Text>
                      <Text style={styles.tripDate}>
                        {new Date(r.created_at).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}
                      </Text>
                    </View>
                    <StatusBadge status={r.status} />
                  </View>
                  <View style={styles.routeContainer}>
                    <View style={styles.routeRow}>
                      <Text style={styles.routeIcon}>📍</Text>
                      <Text style={styles.routeText} numberOfLines={1}>{r.pickup_address}</Text>
                    </View>
                    <View style={styles.routeDivider} />
                    <View style={styles.routeRow}>
                      <Text style={styles.routeIcon}>🏁</Text>
                      <Text style={styles.routeText} numberOfLines={1}>{r.drop_address}</Text>
                    </View>
                  </View>
                  <View style={styles.metaRow}>
                    {r.boarding_pin && r.status !== 'COMPLETED' && r.status !== 'CANCELLED' ? (
                      <Text style={styles.pinChip}>PIN {r.boarding_pin}</Text>
                    ) : null}
                    {r.captain_name ? <Text style={styles.metaChip}>Captain {r.captain_name}</Text> : null}
                    {r.booking_number ? <Text style={styles.metaChip}>{r.booking_number}</Text> : null}
                    {r.offered_fare ? <Text style={styles.metaChip}>Rs {r.offered_fare}</Text> : null}
                  </View>
                </Card>
              ))}
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <TripCard
            duty={item}
            onPress={() => router.push(`/duty/passenger-trip?id=${item.id}`)}
          />
        )}
        ListEmptyComponent={
          filteredRides.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyIcon}>🚖</Text>
              <Text style={styles.emptyText}>No trips found</Text>
              <Text style={styles.emptySub}>Book a ride from Home to track your trip, boarding PIN, and stops.</Text>
            </View>
          ) : null
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.sm,
  },
  title: { fontSize: 22, fontWeight: '800', color: theme.colors.textPrimary },
  count: { fontSize: 13, color: theme.colors.textMuted },
  searchRow: { paddingHorizontal: theme.spacing.lg, paddingBottom: theme.spacing.sm },
  searchInput: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    fontSize: 13,
    color: theme.colors.textPrimary,
  },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  filterPill: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs + 2,
    borderRadius: theme.radius.full,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  filterPillActive: {
    backgroundColor: theme.colors.primaryMuted,
    borderColor: theme.colors.primary,
  },
  filterText: { fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary },
  filterTextActive: { color: theme.colors.primaryLight },
  listContent: { padding: theme.spacing.lg, gap: theme.spacing.md, paddingBottom: 40 },
  tripCard: { padding: theme.spacing.lg },
  tripCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: theme.spacing.md,
  },
  tripNumber: { fontSize: 16, fontWeight: '800', color: theme.colors.textPrimary },
  tripDate: { fontSize: 12, color: theme.colors.textMuted, marginTop: 2 },
  routeContainer: {
    backgroundColor: theme.colors.surfaceSubtle,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.sm,
  },
  routeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  routeIcon: { fontSize: 13 },
  routeText: { flex: 1, fontSize: 13, color: theme.colors.textSecondary },
  routeDivider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 6, marginLeft: 21 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  pinChip: {
    fontSize: 12,
    fontWeight: '800',
    color: theme.colors.primaryLight,
    backgroundColor: theme.colors.primaryMuted,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: theme.radius.sm,
  },
  metaChip: { fontSize: 12, color: theme.colors.textMuted, paddingVertical: 3 },
  empty: { alignItems: 'center', paddingTop: 80, gap: theme.spacing.sm },
  emptyIcon: { fontSize: 44 },
  emptyText: { fontSize: 16, fontWeight: '700', color: theme.colors.textSecondary },
  emptySub: { fontSize: 13, color: theme.colors.textMuted, textAlign: 'center', paddingHorizontal: 24 },
});
