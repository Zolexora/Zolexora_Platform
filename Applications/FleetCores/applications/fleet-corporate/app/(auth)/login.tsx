import React, { useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/context/AuthContext';
import { theme } from '../../src/lib/theme';
import { Button } from '../../src/components/Button';
import { Input } from '../../src/components/Input';
import { Card } from '../../src/components/Card';
import { TurnstileWebView } from '../../src/components/TurnstileWebView';
import { config } from '../../src/lib/config';

type LoginStep = 'credentials' | 'mfa';

export default function LoginScreen() {
  const router = useRouter();
  const { login, completeMfa, isLoading, error: sessionError } = useAuth();

  const [step, setStep] = useState<LoginStep>('credentials');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [mfaTicket, setMfaTicket] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  let siteKey = '';
  let authUrl = '';
  try {
    siteKey = config.turnstileSiteKey();
    authUrl = config.authServiceUrl();
  } catch (e: any) {
    return (
      <View style={[styles.container, styles.scrollContent]}>
        <Text style={styles.errorBanner}>{e.message}</Text>
      </View>
    );
  }

  const resetTurnstile = () => {
    setTurnstileToken('');
    setTurnstileKey((k) => k + 1);
  };

  const resetFlow = () => {
    setStep('credentials');
    setMfaTicket(null);
    setMfaCode('');
    setError(null);
    resetTurnstile();
  };

  const handleCredentialsSubmit = async () => {
    if (!identifier.trim() || !password) {
      setError('Enter your Zolexora ID, email, or phone and password');
      return;
    }
    setError(null);
    try {
      const res = await login({ identifier, password, turnstileToken });
      if (res.status === 'signed_in') {
        router.replace('/(tabs)');
      } else if (res.status === 'mfa_required') {
        setMfaTicket(res.mfa_ticket);
        setStep('mfa');
      }
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Please check your details.');
      resetTurnstile();
    }
  };

  const handleMfaSubmit = async () => {
    if (!mfaCode.trim()) {
      setError('Enter the 6-digit authenticator code');
      return;
    }
    if (!mfaTicket) {
      setError('MFA challenge expired. Sign in again.');
      return;
    }
    setError(null);
    try {
      await completeMfa(mfaTicket, mfaCode);
      router.replace('/(tabs)');
    } catch (err: any) {
      setError(err?.message || 'Invalid authenticator code');
    }
  };

  const shownError = error || sessionError;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.brandContainer}>
          <Image source={require('../../assets/images/icon.png')} style={styles.logo} resizeMode="contain" />
          <Text style={styles.appName}>ZOLEXORA FLEETCORES CORPORATE</Text>
          <Text style={styles.appTagline}>Drivers · Vendors · Dispatch · Clients</Text>
        </View>

        <Card style={styles.card}>
          {step === 'credentials' && (
            <>
              <Text style={styles.cardTitle}>Zolexora Account Sign In</Text>
              <Text style={styles.cardSubtitle}>
                Sign in with your business account or Fleetcores-scoped member ID
              </Text>

              {shownError && <Text style={styles.errorBanner}>{shownError}</Text>}

              <Input
                label="Zolexora ID, Email or Phone"
                placeholder="name@zolexora.com or email"
                value={identifier}
                onChangeText={setIdentifier}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
              />

              <Input
                label="Password"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
              />

              <TurnstileWebView
                key={turnstileKey}
                siteKey={siteKey}
                action="track1-public-login"
                baseUrl={authUrl}
                onToken={setTurnstileToken}
              />

              <Button
                title="Sign In"
                onPress={handleCredentialsSubmit}
                loading={isLoading}
                disabled={!turnstileToken}
                size="lg"
                style={styles.loginBtn}
              />

              <TouchableOpacity
                style={styles.portalLink}
                onPress={() => void Linking.openURL('https://myaccount.zolexora.com/authentication?mode=signup&product=fleetcores')}
              >
                <Text style={styles.portalLinkText}>
                  Create or manage account on myaccount.zolexora.com
                </Text>
              </TouchableOpacity>
            </>
          )}

          {step === 'mfa' && (
            <>
              <Text style={styles.cardTitle}>Two-Factor Verification</Text>
              <Text style={styles.cardSubtitle}>
                Enter the 6-digit code from your authenticator app
              </Text>
              {shownError && <Text style={styles.errorBanner}>{shownError}</Text>}

              <Input
                label="Authenticator Code"
                placeholder="123456"
                value={mfaCode}
                onChangeText={setMfaCode}
                keyboardType="number-pad"
                maxLength={6}
              />

              <Button
                title="Verify & Continue"
                onPress={handleMfaSubmit}
                loading={isLoading}
                size="lg"
                style={styles.loginBtn}
              />
              <Button title="Back" variant="outline" onPress={resetFlow} style={styles.loginBtn} />
            </>
          )}
        </Card>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Zolexora Transportation Management System</Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: theme.spacing.xl },
  brandContainer: { alignItems: 'center', marginBottom: theme.spacing.xl },
  logo: { width: 64, height: 64, borderRadius: 16, marginBottom: theme.spacing.md },
  appName: { fontSize: 24, fontWeight: '900', color: theme.colors.textPrimary, letterSpacing: 1.5 },
  appTagline: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 4 },
  card: { padding: theme.spacing.xl },
  cardTitle: { fontSize: 20, fontWeight: '800', color: theme.colors.textPrimary, marginBottom: 4 },
  cardSubtitle: { fontSize: 13, color: theme.colors.textSecondary, marginBottom: theme.spacing.lg },
  errorBanner: {
    backgroundColor: theme.colors.dangerMuted,
    color: theme.colors.danger,
    padding: theme.spacing.md,
    borderRadius: theme.radius.sm,
    fontSize: 13,
    marginBottom: theme.spacing.md,
  },
  loginBtn: { marginTop: theme.spacing.sm },
  portalLink: { alignItems: 'center', paddingVertical: theme.spacing.md },
  portalLinkText: { fontSize: 12, color: theme.colors.primaryLight, textDecorationLine: 'underline' },
  footer: { alignItems: 'center', marginTop: theme.spacing.xl },
  footerText: { color: theme.colors.textMuted, fontSize: 12 },
});
