import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '../../src/context/AuthContext';
import { config } from '../../src/lib/config';
import { theme } from '../../src/lib/theme';
import { Button } from '../../src/components/Button';
import { Card } from '../../src/components/Card';
import {
  OAuthWebViewModal,
  type ActiveOAuthTarget,
} from '../../src/components/OAuthWebViewModal';

function getCanonicalWebOrigin(): string {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return '';
  const { protocol, hostname, port } = window.location;
  const canonicalHost = hostname === '127.0.0.1' ? 'localhost' : hostname;
  return `${protocol}//${canonicalHost}${port ? `:${port}` : ''}`;
}

export default function LoginScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ prompt?: string }>();
  const initialPrompt = params.prompt === 'login' ? 'login' : undefined;
  const { isAuthenticated, startOAuth, completeOAuth, isLoading, error: sessionError } = useAuth();

  const [oauthTarget, setOauthTarget] = useState<ActiveOAuthTarget | null>(null);
  const [webViewBusy, setWebViewBusy] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const handledRedirectRef = useRef(false);

  const myAccountHost = useMemo(() => {
    try {
      return config.myAccountUrl().replace(/^https?:\/\//, '');
    } catch {
      return '';
    }
  }, []);

  const beginAuth = useCallback(
    async (mode: 'login' | 'signup', prompt?: 'login') => {
      setError(null);
      setCancelled(false);
      handledRedirectRef.current = false;
      try {
        const target = await startOAuth(mode, prompt);
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.location.assign(target.url);
          return;
        }
        setWebViewBusy(true);
        setOauthTarget({ url: target.url, redirectUri: target.redirectUri });
      } catch (err: any) {
        setError(err?.message || 'Unable to open Zolexora MyAccount authentication.');
      }
    },
    [startOAuth],
  );

  // Match fleet-webapp's CentralAuthRedirect: canonicalize loopback host on web and open MyAccount automatically.
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const canonicalOrigin = getCanonicalWebOrigin();
      if (canonicalOrigin && window.location.origin !== canonicalOrigin) {
        window.location.replace(
          `${canonicalOrigin}${window.location.pathname}${window.location.search}${window.location.hash}`,
        );
        return;
      }
    }
    if (isLoading || isAuthenticated || startedRef.current || sessionError) return;
    startedRef.current = true;
    void beginAuth('login', initialPrompt);
  }, [beginAuth, initialPrompt, isAuthenticated, isLoading, sessionError]);

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      router.replace('/(tabs)');
    }
  }, [isAuthenticated, isLoading, router]);

  const processCallbackUrl = async (rawUrl: string, expectedRedirectUri: string) => {
    if (handledRedirectRef.current) return;
    handledRedirectRef.current = true;
    setOauthTarget(null);
    setWebViewBusy(false);

    let code: string | null = null;
    let state: string | null = null;
    let oauthErr: string | null = null;
    try {
      const parsed = new URL(rawUrl);
      code = parsed.searchParams.get('code');
      state = parsed.searchParams.get('state');
      oauthErr = parsed.searchParams.get('error_description') || parsed.searchParams.get('error');
    } catch {
      setError('Invalid callback URL received from Zolexora Account.');
      return;
    }

    if (oauthErr) {
      setError(oauthErr);
      return;
    }
    if (!code) {
      setError('Missing authorization code. Please sign in again.');
      return;
    }

    setExchanging(true);
    try {
      await completeOAuth(code, state, expectedRedirectUri);
      router.replace('/(tabs)');
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Please try again.');
    } finally {
      setExchanging(false);
    }
  };

  const shownError = error || sessionError;
  const busy = isLoading || exchanging;
  const showFallbackCard = !busy && (!!shownError || cancelled);

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.brandContainer}>
          <Image source={require('../../assets/images/icon.png')} style={styles.logo} resizeMode="contain" />
          <Text style={styles.appName}>ZOLEXORA FLEETCORES CORPORATE</Text>
          <Text style={styles.appTagline}>Drivers · Vendors · Dispatch · Clients</Text>
        </View>

        {!showFallbackCard ? (
          <View style={styles.redirectState}>
            <ActivityIndicator size="large" color={theme.colors.primaryLight} />
            <Text style={styles.redirectTitle}>
              {exchanging ? 'Completing sign-in…' : 'Opening Zolexora MyAccount…'}
            </Text>
            {!!myAccountHost && <Text style={styles.redirectHost}>{myAccountHost}</Text>}
          </View>
        ) : (
          <Card style={styles.card}>
            <Text style={styles.cardTitle}>
              {shownError ? 'Authentication unavailable' : 'Sign in with Zolexora Account'}
            </Text>
            <Text style={styles.cardSubtitle}>
              {shownError
                ? 'Could not complete Zolexora MyAccount sign-in. Try again or create a business account.'
                : 'Continue to Zolexora MyAccount to sign in with Google, email, mobile number, or Zolexora ID.'}
            </Text>

            {shownError && <Text style={styles.errorBanner}>{shownError}</Text>}

            <Button
              title={shownError ? 'Try another account' : 'Sign in with Zolexora Account'}
              onPress={() => void beginAuth('login', shownError ? 'login' : initialPrompt)}
              loading={busy}
              size="lg"
              style={styles.loginBtn}
            />

            <Button
              title="Create Business Account"
              variant="outline"
              onPress={() => void beginAuth('signup', shownError ? 'login' : initialPrompt)}
              disabled={busy}
              size="lg"
              style={styles.secondaryBtn}
            />
          </Card>
        )}

        <View style={styles.footer}>
          <Text style={styles.footerText}>Secured by Zolexora AuthGuard OAuth2 + PKCE</Text>
        </View>
      </ScrollView>

      <OAuthWebViewModal
        target={oauthTarget}
        busy={webViewBusy}
        onBusyChange={setWebViewBusy}
        onClose={() => {
          setOauthTarget(null);
          setWebViewBusy(false);
          setCancelled(true);
        }}
        onCallbackUrl={(rawUrl, expectedRedirectUri) => {
          void processCallbackUrl(rawUrl, expectedRedirectUri);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: theme.spacing.xl },
  brandContainer: { alignItems: 'center', marginBottom: theme.spacing.xl },
  logo: { width: 64, height: 64, borderRadius: 16, marginBottom: theme.spacing.md },
  appName: { fontSize: 22, fontWeight: '900', color: theme.colors.textPrimary, letterSpacing: 1.2, textAlign: 'center' },
  appTagline: { fontSize: 13, color: theme.colors.textSecondary, marginTop: 4 },
  redirectState: { alignItems: 'center', paddingVertical: theme.spacing.xl, gap: 10 },
  redirectTitle: { fontSize: 15, fontWeight: '600', color: theme.colors.textSecondary, textAlign: 'center' },
  redirectHost: { fontSize: 12, color: theme.colors.textMuted, textAlign: 'center' },
  card: { padding: theme.spacing.xl },
  cardTitle: { fontSize: 20, fontWeight: '800', color: theme.colors.textPrimary, marginBottom: 4 },
  cardSubtitle: { fontSize: 13, color: theme.colors.textSecondary, marginBottom: theme.spacing.lg, lineHeight: 19 },
  errorBanner: {
    backgroundColor: theme.colors.dangerMuted,
    color: theme.colors.danger,
    padding: theme.spacing.md,
    borderRadius: theme.radius.sm,
    fontSize: 13,
    marginBottom: theme.spacing.md,
  },
  loginBtn: { marginTop: theme.spacing.xs },
  secondaryBtn: { marginTop: theme.spacing.sm },
  footer: { alignItems: 'center', marginTop: theme.spacing.xl },
  footerText: { color: theme.colors.textMuted, fontSize: 12 },
});
