import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import { useAuth } from '../../src/context/AuthContext';
import { theme } from '../../src/lib/theme';
import { Button } from '../../src/components/Button';
import { Card } from '../../src/components/Card';

interface ActiveOAuthTarget {
  url: string;
  redirectUri: string;
}

export default function LoginScreen() {
  const router = useRouter();
  const { startOAuth, completeOAuth, isLoading, error: sessionError } = useAuth();

  const [oauthTarget, setOauthTarget] = useState<ActiveOAuthTarget | null>(null);
  const [webViewBusy, setWebViewBusy] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handledRedirectRef = useRef(false);

  const beginAuth = async (mode: 'login' | 'signup') => {
    setError(null);
    handledRedirectRef.current = false;
    try {
      const target = await startOAuth(mode);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.assign(target.url);
        return;
      }
      setWebViewBusy(true);
      setOauthTarget({ url: target.url, redirectUri: target.redirectUri });
    } catch (err: any) {
      setError(err?.message || 'Unable to start Zolexora MyAccount sign-in.');
    }
  };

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

  const handleShouldStartLoad = (request: { url: string }): boolean => {
    if (!oauthTarget) return true;
    if (request.url.startsWith(oauthTarget.redirectUri)) {
      void processCallbackUrl(request.url, oauthTarget.redirectUri);
      return false;
    }
    return true;
  };

  const handleNavigationStateChange = (navState: WebViewNavigation) => {
    if (!oauthTarget) return;
    if (navState.url.startsWith(oauthTarget.redirectUri)) {
      void processCallbackUrl(navState.url, oauthTarget.redirectUri);
    }
  };

  const shownError = error || sessionError;
  const busy = isLoading || exchanging;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.brandContainer}>
          <Image source={require('../../assets/images/icon.png')} style={styles.logo} resizeMode="contain" />
          <Text style={styles.appName}>ZOLEXORA FLEETCORES CORPORATE</Text>
          <Text style={styles.appTagline}>Drivers · Vendors · Dispatch · Clients</Text>
        </View>

        <Card style={styles.card}>
          <Text style={styles.cardTitle}>Zolexora Account Sign In</Text>
          <Text style={styles.cardSubtitle}>
            Authenticate with Zolexora MyAccount using your business account or Fleetcores-scoped member ID.
          </Text>

          {shownError && <Text style={styles.errorBanner}>{shownError}</Text>}

          <Button
            title={exchanging ? 'Completing sign-in...' : 'Sign in with Zolexora Account'}
            onPress={() => void beginAuth('login')}
            loading={busy}
            size="lg"
            style={styles.loginBtn}
          />

          <Button
            title="Create Business Account"
            variant="outline"
            onPress={() => void beginAuth('signup')}
            disabled={busy}
            size="lg"
            style={styles.secondaryBtn}
          />
        </Card>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Secured by Zolexora AuthGuard OAuth2 + PKCE</Text>
        </View>
      </ScrollView>

      <Modal
        visible={!!oauthTarget}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          setOauthTarget(null);
          setWebViewBusy(false);
        }}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Zolexora Account</Text>
            <TouchableOpacity
              onPress={() => {
                setOauthTarget(null);
                setWebViewBusy(false);
              }}
              style={styles.closeBtn}
            >
              <Text style={styles.closeBtnText}>Cancel</Text>
            </TouchableOpacity>
          </View>
          {webViewBusy && (
            <View style={styles.loadingBar}>
              <ActivityIndicator size="small" color={theme.colors.primaryLight} />
              <Text style={styles.loadingBarText}>Loading Zolexora MyAccount…</Text>
            </View>
          )}
          {oauthTarget && (
            <WebView
              source={{ uri: oauthTarget.url }}
              onLoadStart={() => setWebViewBusy(true)}
              onLoadEnd={() => setWebViewBusy(false)}
              onShouldStartLoadWithRequest={handleShouldStartLoad}
              onNavigationStateChange={handleNavigationStateChange}
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              javaScriptEnabled
              domStorageEnabled
              style={styles.webview}
            />
          )}
        </SafeAreaView>
      </Modal>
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
  modalContainer: { flex: 1, backgroundColor: theme.colors.background },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  modalTitle: { fontSize: 16, fontWeight: '700', color: theme.colors.textPrimary },
  closeBtn: { paddingHorizontal: theme.spacing.sm, paddingVertical: 4 },
  closeBtnText: { fontSize: 14, fontWeight: '600', color: theme.colors.primaryLight },
  loadingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: 8,
    backgroundColor: theme.colors.surface,
  },
  loadingBarText: { fontSize: 12, color: theme.colors.textSecondary },
  webview: { flex: 1, backgroundColor: theme.colors.background },
});
