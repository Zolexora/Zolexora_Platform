import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '../../src/context/AuthContext';
import { Button } from '../../src/components/Button';
import { Card } from '../../src/components/Card';
import { theme } from '../../src/lib/theme';

const OAUTH_RETRY_STORAGE_KEY = 'zolexora_fleetcores_oauth_retry_ts';
const OAUTH_RETRY_WINDOW_MS = 60_000;

function isRecoverableOAuthCallbackError(message: string): boolean {
  return /OAuth sign-in expired|Missing PKCE session state|Authorization code is invalid or expired/i.test(message);
}

export default function OAuthCallbackScreen() {
  const params = useLocalSearchParams<{ code?: string; state?: string; error?: string; error_description?: string }>();
  const router = useRouter();
  const { completeOAuth } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
      const { protocol, port, pathname, search, hash } = window.location;
      const canonicalOrigin = `${protocol}//localhost${port ? `:${port}` : ''}`;
      window.location.replace(`${canonicalOrigin}${pathname}${search}${hash}`);
      return;
    }

    const oauthErr = params.error_description || params.error;
    if (oauthErr) {
      setError(String(oauthErr));
      return;
    }

    const code = typeof params.code === 'string' ? params.code : '';
    const state = typeof params.state === 'string' ? params.state : null;
    if (!code) {
      setError('Missing authorization code. Please sign in again.');
      return;
    }

    (async () => {
      try {
        await completeOAuth(code, state);
        if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') {
          try {
            sessionStorage.removeItem(OAUTH_RETRY_STORAGE_KEY);
          } catch {
            // ignore storage errors
          }
        }
        router.replace('/(tabs)');
      } catch (err: any) {
        const message = err?.message || 'Sign-in callback failed.';
        if (
          Platform.OS === 'web' &&
          typeof sessionStorage !== 'undefined' &&
          isRecoverableOAuthCallbackError(message)
        ) {
          try {
            const lastRetry = Number(sessionStorage.getItem(OAUTH_RETRY_STORAGE_KEY) || '0');
            if (!lastRetry || Date.now() - lastRetry > OAUTH_RETRY_WINDOW_MS) {
              sessionStorage.setItem(OAUTH_RETRY_STORAGE_KEY, String(Date.now()));
              router.replace('/(auth)/login');
              return;
            }
          } catch {
            // ignore storage errors and fall through to UI error
          }
        }
        setError(message);
      }
    })();
  }, [completeOAuth, params.code, params.error, params.error_description, params.state, router]);

  return (
    <View style={styles.container}>
      <Card style={styles.card}>
        {!error ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={theme.colors.primaryLight} />
            <Text style={styles.title}>Completing sign-in…</Text>
            <Text style={styles.subtitle}>Connecting your Zolexora Account to Fleetcores Corporate.</Text>
          </View>
        ) : (
          <View style={styles.center}>
            <Text style={styles.errTitle}>Sign-in could not be completed</Text>
            <Text style={styles.subtitle}>{error}</Text>
            <Button
              title="Back to Sign In"
              onPress={() => router.replace('/(auth)/login')}
              style={styles.btn}
            />
          </View>
        )}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: theme.spacing.xl, backgroundColor: theme.colors.background },
  card: { padding: theme.spacing.xl },
  center: { alignItems: 'center', gap: 12 },
  title: { fontSize: 18, fontWeight: '700', color: theme.colors.textPrimary, textAlign: 'center' },
  errTitle: { fontSize: 18, fontWeight: '700', color: theme.colors.danger, textAlign: 'center' },
  subtitle: { fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center' },
  btn: { marginTop: theme.spacing.md, alignSelf: 'stretch' },
});
