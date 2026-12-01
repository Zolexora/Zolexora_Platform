import React, { useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../src/context/AuthContext';
import { theme } from '../../src/lib/theme';
import { Card } from '../../src/components/Card';
import { Button } from '../../src/components/Button';

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

export default function UserAccountScreen() {
  const router = useRouter();
  const {
    me,
    activeOrg,
    businesses,
    hasPersonalSession,
    switchBusiness,
    logout,
  } = useAuth();
  const [switchingOrg, setSwitchingOrg] = useState(false);

  const handleLogout = () => {
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          await logout();
          router.replace('/(auth)/login');
        },
      },
    ]);
  };

  const handleSwitchBusiness = async (zxOrgId: string) => {
    setSwitchingOrg(true);
    try {
      await switchBusiness(zxOrgId);
    } catch (e: any) {
      Alert.alert('Unable to switch workspace', e?.message || 'Try signing in again.');
    } finally {
      setSwitchingOrg(false);
    }
  };

  if (!me) return null;

  const displayName = me.full_name || me.email || 'YatraaGo Rider';
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0])
    .join('')
    .toUpperCase() || 'YG';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.avatarBlock}>
          <View style={styles.avatar}>
            <Text style={styles.avatarInitials}>{initials}</Text>
          </View>
          <Text style={styles.userName}>{displayName}</Text>
          <Text style={styles.userRole}>YatraaGo Rider</Text>
          {activeOrg && <Text style={styles.orgName}>{activeOrg.organisation_name}</Text>}
        </View>

        <Card style={styles.section}>
          <Text style={styles.sectionTitle}>Zolexora Account</Text>
          <InfoRow label="Zolexora ID" value={me.zolexora_id || me.id} />
          <InfoRow label="Email" value={me.email || '—'} />
          <InfoRow label="Phone" value={me.phone_number || '—'} />
          <InfoRow label="Workspace ID" value={me.zolexora_org_id || activeOrg?.organisation_id || '—'} />
        </Card>

        {hasPersonalSession && businesses.length > 1 && (
          <Card style={styles.section}>
            <Text style={styles.sectionTitle}>Switch Workspace</Text>
            {businesses.map((b) => {
              const current = b.zolexora_org_id === me.zolexora_org_id;
              return (
                <TouchableOpacity
                  key={b.zolexora_org_id}
                  style={styles.infoRow}
                  disabled={current || switchingOrg}
                  onPress={() => handleSwitchBusiness(b.zolexora_org_id)}
                >
                  <Text style={styles.infoLabel}>{b.name}</Text>
                  <Text style={[styles.infoValue, current && { color: theme.colors.success }]}>
                    {current ? 'Active' : 'Switch ›'}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </Card>
        )}

        <View style={styles.actions}>
          <Button title="Sign Out" variant="danger" onPress={handleLogout} size="lg" />
          <Text style={styles.versionNote}>YatraaGo · v0.1.0</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, paddingBottom: theme.spacing.xxxl },
  avatarBlock: { alignItems: 'center', marginBottom: theme.spacing.xl, paddingTop: theme.spacing.md },
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.spacing.md,
  },
  avatarInitials: { fontSize: 24, fontWeight: '900', color: '#fff' },
  userName: { fontSize: 20, fontWeight: '800', color: theme.colors.textPrimary },
  userRole: { fontSize: 13, fontWeight: '600', color: '#22D3EE', marginTop: 2 },
  orgName: { fontSize: 12, color: theme.colors.textMuted, marginTop: 2 },
  section: { marginBottom: theme.spacing.md, padding: theme.spacing.lg },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: theme.spacing.md,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.borderSubtle,
  },
  infoLabel: { fontSize: 13, color: theme.colors.textMuted },
  infoValue: { fontSize: 13, fontWeight: '600', color: theme.colors.textPrimary },
  actions: { marginTop: theme.spacing.lg, gap: theme.spacing.md },
  versionNote: { textAlign: 'center', fontSize: 12, color: theme.colors.textMuted },
});
