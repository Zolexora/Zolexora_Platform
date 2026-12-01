import React, { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '../../src/lib/api';
import { useAuth } from '../../src/context/AuthContext';
import { theme } from '../../src/lib/theme';
import { Card } from '../../src/components/Card';
import { Button } from '../../src/components/Button';

interface ClientItem {
  id: string;
  name: string;
  phone?: string | null;
}

interface StopDraft {
  stop_type: 'PICKUP' | 'DROP';
  address: string;
}

const BOOKING_TYPES = ['ETS', 'FIXED', 'SPOT', 'AIRPORT', 'RENTAL', 'CORPORATE'] as const;
const VEHICLE_CATEGORIES = ['AUTO', 'MOTO', 'SEDAN', 'SUV', 'MINI_BUS'] as const;

export default function NewPassengerBookingScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { activeOrg, me } = useAuth();

  const { data: clients = [] } = useQuery({
    queryKey: ['mobile-clients', activeOrg?.organisation_id],
    queryFn: () => apiClient<ClientItem[]>('/api/v1/crm/clients'),
    enabled: !!activeOrg?.organisation_id,
  });

  const [customerId, setCustomerId] = useState('');
  const [bookingType, setBookingType] = useState<(typeof BOOKING_TYPES)[number]>('SPOT');
  const [vehicleCategory, setVehicleCategory] = useState<(typeof VEHICLE_CATEGORIES)[number]>('SEDAN');
  const [offeredFare, setOfferedFare] = useState('');
  const [pickupAddress, setPickupAddress] = useState('');
  const [dropAddress, setDropAddress] = useState('');
  const [stops, setStops] = useState<StopDraft[]>([]);
  const [pickupHoursAhead, setPickupHoursAhead] = useState<number>(2);
  const [passengerName, setPassengerName] = useState(me?.full_name || '');
  const [passengerPhone, setPassengerPhone] = useState(me?.phone_number || '');
  const [passengerCount, setPassengerCount] = useState('1');
  const [shiftLabel, setShiftLabel] = useState('');
  const [instructions, setInstructions] = useState('');

  useEffect(() => {
    if (!customerId && clients.length > 0) {
      setCustomerId(clients[0].id);
    }
  }, [clients, customerId]);

  const addStop = () => {
    setStops((prev) => [...prev, { stop_type: 'PICKUP', address: '' }]);
  };

  const updateStop = (index: number, patch: Partial<StopDraft>) => {
    setStops((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const removeStop = (index: number) => {
    setStops((prev) => prev.filter((_, i) => i !== index));
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      const pickupDt = new Date(Date.now() + pickupHoursAhead * 3600 * 1000).toISOString();
      const extraStops = stops
        .filter((s) => s.address.trim().length > 0)
        .map((s, idx) => ({
          seq: idx + 2,
          stop_type: s.stop_type,
          address: s.address.trim(),
          status: 'PENDING',
        }));

      const payloadStops = extraStops.length
        ? [
            { seq: 1, stop_type: 'PICKUP', address: pickupAddress.trim(), status: 'PENDING' },
            ...extraStops,
            {
              seq: extraStops.length + 2,
              stop_type: 'DROP',
              address: dropAddress.trim(),
              status: 'PENDING',
            },
          ]
        : undefined;

      const isCorporateBooking = !!activeOrg?.organisation_id && !!customerId;
      if (!isCorporateBooking) {
        const yatraaStops = extraStops.map((s) => ({
          seq: s.seq - 1,
          stop_type: s.stop_type,
          address: s.address,
        }));
        const createdRide = await apiClient<{ request_number: string; boarding_pin?: string }>('/api/v1/yatraago/rides', {
          method: 'POST',
          body: JSON.stringify({
            pickup_address: pickupAddress.trim(),
            drop_address: dropAddress.trim(),
            pickup_datetime: pickupDt,
            vehicle_category: vehicleCategory,
            stops: yatraaStops,
            offered_fare: offeredFare.trim() ? Number(offeredFare) : undefined,
            requester_name: passengerName.trim() || undefined,
            requester_phone: passengerPhone.trim() || undefined,
            notes: instructions.trim() || undefined,
          }),
        });
        return { mode: 'yatraago' as const, number: createdRide.request_number, pin: createdRide.boarding_pin };
      }

      const created = await apiClient<{ id: string; booking_number: string }>('/api/v1/bookings', {
        method: 'POST',
        body: JSON.stringify({
          customer_id: customerId,
          booking_type: bookingType,
          service_type: 'PASSENGER',
          pickup_datetime: pickupDt,
          route_info: {
            pickup_address: pickupAddress.trim(),
            drop_address: dropAddress.trim(),
            ...(passengerName.trim() ? { name: passengerName.trim() } : {}),
            ...(passengerPhone.trim() ? { phone: passengerPhone.trim() } : {}),
            ...(passengerCount ? { count: parseInt(passengerCount, 10) || 1 } : {}),
            ...(shiftLabel.trim() ? { shift_label: shiftLabel.trim() } : {}),
          },
          ...(payloadStops ? { stops: payloadStops } : {}),
          operational_instructions: instructions.trim() || undefined,
          status: 'DRAFT',
          source: 'MOBILE',
        }),
      });
      await apiClient(`/api/v1/bookings/${created.id}/submit`, { method: 'POST' });
      return { mode: 'corporate' as const, number: created.booking_number, pin: undefined };
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['passenger-bookings'] });
      qc.invalidateQueries({ queryKey: ['passenger-duties'] });
      qc.invalidateQueries({ queryKey: ['yatraago-my-rides'] });
      Alert.alert(
        res.mode === 'yatraago' ? 'YatraaGo Ride Requested' : 'Ride Request Submitted',
        res.pin
          ? `Ride ${res.number} published! Share Boarding PIN ${res.pin} at pickup.`
          : `Booking request ${res.number} has been submitted.`,
        [{ text: 'Done', onPress: () => router.back() }],
      );
    },
    onError: (err: Error) => {
      Alert.alert('Booking Failed', err.message);
    },
  });

  const handleSubmit = () => {
    if (pickupAddress.trim().length < 3 || dropAddress.trim().length < 3) {
      Alert.alert('Location Required', 'Enter valid pickup and drop points.');
      return;
    }
    createMutation.mutate();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.heading}>🚖 Book a Ride</Text>
          <Text style={styles.sub}>Request a YatraaGo ride, airport transfer, or corporate shuttle.</Text>

          {clients.length > 1 && (
            <Card style={styles.section}>
              <Text style={styles.sectionTitle}>Corporate / Account</Text>
              <View style={styles.chipWrap}>
                {clients.slice(0, 12).map((c) => {
                  const selected = customerId === c.id;
                  return (
                    <TouchableOpacity
                      key={c.id}
                      style={[styles.chip, selected && styles.chipActive]}
                      onPress={() => setCustomerId(c.id)}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextActive]}>{c.name}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </Card>
          )}

          <Card style={styles.section}>
            <Text style={styles.sectionTitle}>{customerId ? 'Ride Type' : 'Vehicle Category'}</Text>
            <View style={styles.chipRow}>
              {(customerId ? BOOKING_TYPES : VEHICLE_CATEGORIES).map((b) => {
                const active = customerId ? bookingType === b : vehicleCategory === b;
                return (
                  <TouchableOpacity
                    key={b}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() =>
                      customerId
                        ? setBookingType(b as (typeof BOOKING_TYPES)[number])
                        : setVehicleCategory(b as (typeof VEHICLE_CATEGORIES)[number])
                    }
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{b}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {!customerId && (
              <>
                <Text style={[styles.label, { marginTop: 12 }]}>Offered Fare (Rs, optional)</Text>
                <TextInput
                  style={styles.input}
                  keyboardType="numeric"
                  placeholder="e.g. 220"
                  placeholderTextColor={theme.colors.textMuted}
                  value={offeredFare}
                  onChangeText={setOfferedFare}
                />
              </>
            )}
          </Card>

          <Card style={styles.section}>
            <Text style={styles.sectionTitle}>Pickup, Stops & Drop</Text>
            <Text style={styles.label}>Pickup Point</Text>
            <TextInput
              style={styles.input}
              placeholder="Home / Office campus / Terminal"
              placeholderTextColor={theme.colors.textMuted}
              value={pickupAddress}
              onChangeText={setPickupAddress}
            />

            {stops.map((stop, index) => (
              <View key={index} style={styles.stopBox}>
                <View style={styles.stopHeader}>
                  <Text style={styles.stopLabel}>Stop #{index + 1}</Text>
                  <View style={styles.stopTypeRow}>
                    {(['PICKUP', 'DROP'] as const).map((t) => (
                      <TouchableOpacity
                        key={t}
                        style={[styles.miniChip, stop.stop_type === t && styles.chipActive]}
                        onPress={() => updateStop(index, { stop_type: t })}
                      >
                        <Text style={[styles.miniChipText, stop.stop_type === t && styles.chipTextActive]}>{t}</Text>
                      </TouchableOpacity>
                    ))}
                    <TouchableOpacity onPress={() => removeStop(index)}>
                      <Text style={styles.removeText}>Remove</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                <TextInput
                  style={styles.input}
                  placeholder="Intermediate stop address"
                  placeholderTextColor={theme.colors.textMuted}
                  value={stop.address}
                  onChangeText={(text) => updateStop(index, { address: text })}
                />
              </View>
            ))}

            <TouchableOpacity style={styles.addStopBtn} onPress={addStop}>
              <Text style={styles.addStopText}>+ Add Intermediate Stop</Text>
            </TouchableOpacity>

            <Text style={[styles.label, { marginTop: 12 }]}>Drop Point</Text>
            <TextInput
              style={styles.input}
              placeholder="Destination / Campus gate / Hotel"
              placeholderTextColor={theme.colors.textMuted}
              value={dropAddress}
              onChangeText={setDropAddress}
            />

            <Text style={[styles.label, { marginTop: 12 }]}>Pickup Time</Text>
            <View style={styles.chipRow}>
              {[
                { label: 'In 2 hrs', hrs: 2 },
                { label: 'In 6 hrs', hrs: 6 },
                { label: 'Tomorrow', hrs: 24 },
              ].map((preset) => (
                <TouchableOpacity
                  key={preset.hrs}
                  style={[styles.chip, pickupHoursAhead === preset.hrs && styles.chipActive]}
                  onPress={() => setPickupHoursAhead(preset.hrs)}
                >
                  <Text style={[styles.chipText, pickupHoursAhead === preset.hrs && styles.chipTextActive]}>
                    {preset.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </Card>

          <Card style={styles.section}>
            <Text style={styles.sectionTitle}>Passenger Details</Text>
            <Text style={styles.label}>Lead Passenger Name</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. Ananya Verma"
              placeholderTextColor={theme.colors.textMuted}
              value={passengerName}
              onChangeText={setPassengerName}
            />
            <Text style={[styles.label, { marginTop: 12 }]}>Contact Phone</Text>
            <TextInput
              style={styles.input}
              keyboardType="phone-pad"
              placeholder="e.g. +91 98XXXXXXXX"
              placeholderTextColor={theme.colors.textMuted}
              value={passengerPhone}
              onChangeText={setPassengerPhone}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>Passengers</Text>
                <TextInput
                  style={styles.input}
                  keyboardType="number-pad"
                  placeholder="1"
                  placeholderTextColor={theme.colors.textMuted}
                  value={passengerCount}
                  onChangeText={setPassengerCount}
                />
              </View>
              <View style={{ flex: 2 }}>
                <Text style={styles.label}>Shift / Flight No. (optional)</Text>
                <TextInput
                  style={styles.input}
                  placeholder="e.g. Night Shift 22:00 / AI-804"
                  placeholderTextColor={theme.colors.textMuted}
                  value={shiftLabel}
                  onChangeText={setShiftLabel}
                />
              </View>
            </View>
          </Card>

          <Card style={styles.section}>
            <Text style={styles.sectionTitle}>Pickup Notes</Text>
            <TextInput
              style={[styles.input, { minHeight: 68, textAlignVertical: 'top' }]}
              placeholder="Gate number, landmark, cab preference..."
              placeholderTextColor={theme.colors.textMuted}
              value={instructions}
              onChangeText={setInstructions}
              multiline
            />
          </Card>

          <Button
            title="Request Ride"
            variant="primary"
            size="lg"
            onPress={handleSubmit}
            loading={createMutation.isPending}
            style={{ marginTop: theme.spacing.md }}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, paddingBottom: 40 },
  heading: { fontSize: 22, fontWeight: '900', color: theme.colors.textPrimary, marginBottom: 4 },
  sub: { fontSize: 13, color: theme.colors.textSecondary, marginBottom: theme.spacing.lg },
  section: { padding: theme.spacing.lg, marginBottom: theme.spacing.md },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.textSecondary,
    marginBottom: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  label: { fontSize: 12, color: theme.colors.textMuted, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.colors.surfaceSubtle,
    padding: theme.spacing.md,
    fontSize: 14,
    color: theme.colors.textPrimary,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSubtle,
  },
  chipActive: { borderColor: theme.colors.primary, backgroundColor: theme.colors.primaryMuted },
  chipText: { fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary },
  chipTextActive: { color: theme.colors.primaryLight },
  stopBox: { marginTop: 12, gap: 6 },
  stopHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stopLabel: { fontSize: 12, fontWeight: '700', color: theme.colors.textSecondary },
  stopTypeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  miniChipText: { fontSize: 10, fontWeight: '700', color: theme.colors.textMuted },
  removeText: { fontSize: 11, fontWeight: '600', color: theme.colors.danger, marginLeft: 4 },
  addStopBtn: { marginTop: 10, alignSelf: 'flex-start' },
  addStopText: { fontSize: 13, fontWeight: '700', color: theme.colors.primaryLight },
});
