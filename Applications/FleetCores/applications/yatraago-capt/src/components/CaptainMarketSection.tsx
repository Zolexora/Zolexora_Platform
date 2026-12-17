import React, { useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, isConflictError, isRateLimitError } from '../lib/api';
import { theme } from '../lib/theme';
import { Card } from './Card';
import { Button } from './Button';
import { StatusBadge } from './StatusBadge';

export interface CaptainMarketRequest {
  id: string;
  request_number: string;
  kind: 'YATRAAGO_RIDE' | 'CORPORATE_CAPTAIN_REQUEST' | string;
  status: string;
  requester_name?: string | null;
  requester_phone?: string | null;
  source_organisation_name?: string | null;
  booking_number?: string | null;
  vehicle_category: string;
  pickup_address: string;
  drop_address: string;
  boarding_pin_required: boolean;
  offered_fare?: number | null;
  notes?: string | null;
}

export function CaptainMarketSection({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const [pinById, setPinById] = useState<Record<string, string>>({});

  const openQuery = useQuery({
    queryKey: ['captain-market', 'open'],
    queryFn: () => apiClient<CaptainMarketRequest[]>('/api/v1/captain-market/requests?tab=open'),
    enabled,
    refetchInterval: 15_000,
  });

  const mineQuery = useQuery({
    queryKey: ['captain-market', 'mine'],
    queryFn: () => apiClient<CaptainMarketRequest[]>('/api/v1/captain-market/requests?tab=mine'),
    enabled,
    refetchInterval: 15_000,
  });

  const acceptMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient<CaptainMarketRequest>(`/api/v1/captain-market/requests/${id}/accept`, { method: 'POST' }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['captain-market'] });
      Alert.alert('Ride Accepted', `Accepted ${res.request_number}. Verify Boarding PIN at pickup to start.`);
    },
    onError: (err: Error) => {
      if (isConflictError(err)) {
        qc.invalidateQueries({ queryKey: ['captain-market'] });
      }
      Alert.alert(isConflictError(err) ? 'Request Unavailable' : 'Could Not Accept', err.message);
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status, pin }: { id: string; status: 'IN_PROGRESS' | 'COMPLETED'; pin?: string }) =>
      apiClient<CaptainMarketRequest>(`/api/v1/captain-market/requests/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status, ...(pin ? { boarding_pin: pin } : {}) }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['captain-market'] }),
    onError: (err: Error, variables) => {
      if (isRateLimitError(err)) {
        setPinById((prev) => ({ ...prev, [variables.id]: '' }));
        Alert.alert('Boarding PIN Locked', err.message);
        return;
      }
      if (isConflictError(err)) {
        qc.invalidateQueries({ queryKey: ['captain-market'] });
      }
      Alert.alert(isConflictError(err) ? 'Ride State Changed' : 'Status Update Failed', err.message);
    },
  });

  const activeMine = (mineQuery.data || []).filter((r) => r.status !== 'COMPLETED' && r.status !== 'CANCELLED');
  const openList = openQuery.data || [];

  return (
    <View style={styles.wrap}>
      {activeMine.length > 0 && (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>Active Captain Rides ({activeMine.length})</Text>
          {activeMine.map((r) => (
            <Card key={r.id} style={styles.card} highlight>
              <View style={styles.rowBetween}>
                <Text style={styles.reqNum}>
                  {r.request_number} · {r.vehicle_category}
                </Text>
                <StatusBadge status={r.status} />
              </View>
              <Text style={styles.meta}>
                {r.kind === 'CORPORATE_CAPTAIN_REQUEST'
                  ? `Corporate: ${r.source_organisation_name || 'Partner'}${r.booking_number ? ` · ${r.booking_number}` : ''}`
                  : `YatraaGo Rider: ${r.requester_name || 'Passenger'}${r.requester_phone ? ` (${r.requester_phone})` : ''}`}
              </Text>
              <Text style={styles.route}>
                {r.pickup_address} → {r.drop_address}
              </Text>
              {r.status === 'ACCEPTED_BY_CAPTAIN' && (
                <View style={styles.actionRow}>
                  {r.boarding_pin_required && (
                    <TextInput
                      style={styles.pinInput}
                      placeholder="4-digit PIN"
                      placeholderTextColor={theme.colors.textMuted}
                      keyboardType="number-pad"
                      maxLength={8}
                      value={pinById[r.id] || ''}
                      onChangeText={(txt) => setPinById((prev) => ({ ...prev, [r.id]: txt }))}
                    />
                  )}
                  <Button
                    title="Start Trip"
                    size="sm"
                    variant="success"
                    loading={statusMutation.isPending}
                    onPress={() =>
                      statusMutation.mutate({ id: r.id, status: 'IN_PROGRESS', pin: (pinById[r.id] || '').trim() })
                    }
                    style={{ flex: 1 }}
                  />
                </View>
              )}
              {r.status === 'IN_PROGRESS' && (
                <View style={{ marginTop: 10 }}>
                  <Button
                    title="Complete Ride"
                    size="sm"
                    variant="primary"
                    loading={statusMutation.isPending}
                    onPress={() => statusMutation.mutate({ id: r.id, status: 'COMPLETED' })}
                  />
                </View>
              )}
            </Card>
          ))}
        </View>
      )}

      <View style={styles.block}>
        <Text style={styles.sectionTitle}>Open Ride & Corporate Requests ({openList.length})</Text>
        {openList.length === 0 ? (
          <Card style={styles.card}>
            <Text style={styles.emptyText}>No open YatraaGo or corporate captain requests right now.</Text>
          </Card>
        ) : (
          openList.slice(0, 6).map((r) => (
            <Card key={r.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.reqNum}>
                  {r.request_number} · {r.vehicle_category}
                </Text>
                {r.offered_fare ? <Text style={styles.fare}>Rs {r.offered_fare}</Text> : null}
              </View>
              <Text style={styles.meta}>
                {r.kind === 'CORPORATE_CAPTAIN_REQUEST'
                  ? `Corporate Dispatch · ${r.source_organisation_name || 'Partner'}`
                  : `YatraaGo Rider · ${r.requester_name || 'Passenger'}`}
              </Text>
              <Text style={styles.route}>
                {r.pickup_address} → {r.drop_address}
              </Text>
              {r.notes ? <Text style={styles.notes}>{r.notes}</Text> : null}
              <View style={{ marginTop: 10 }}>
                <Button
                  title="Accept Request"
                  size="sm"
                  variant="primary"
                  loading={acceptMutation.isPending}
                  onPress={() => acceptMutation.mutate(r.id)}
                />
              </View>
            </Card>
          ))
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: theme.spacing.md },
  block: { marginBottom: theme.spacing.md },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
    marginBottom: theme.spacing.sm,
  },
  card: { marginBottom: theme.spacing.sm, padding: theme.spacing.md },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  reqNum: { fontSize: 14, fontWeight: '800', color: theme.colors.textPrimary },
  fare: { fontSize: 13, fontWeight: '800', color: '#34D399' },
  meta: { fontSize: 12, color: theme.colors.primaryLight, marginBottom: 4 },
  route: { fontSize: 13, color: theme.colors.textSecondary },
  notes: { fontSize: 12, color: theme.colors.textMuted, marginTop: 4 },
  emptyText: { fontSize: 13, color: theme.colors.textMuted },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  pinInput: {
    width: 110,
    backgroundColor: theme.colors.surfaceSubtle,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: theme.colors.textPrimary,
    fontSize: 14,
  },
});
