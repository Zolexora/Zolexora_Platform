import React, { useEffect } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { WebView as WebViewType, WebViewNavigation } from 'react-native-webview';
import { theme } from '../lib/theme';

export interface ActiveOAuthTarget {
  url: string;
  redirectUri: string;
}

interface Props {
  target: ActiveOAuthTarget | null;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onCallbackUrl: (url: string, expectedRedirectUri: string) => void;
}

export function OAuthWebViewModal({ target, busy, onBusyChange, onClose, onCallbackUrl }: Props) {
  useEffect(() => {
    if (Platform.OS !== 'android' || !target) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [target, onClose]);

  if (Platform.OS === 'web') {
    return null;
  }

  const { WebView } = require('react-native-webview') as { WebView: typeof WebViewType };

  const isCallbackUrl = (candidateUrl: string, expectedRedirectUri: string): boolean => {
    try {
      const actual = new URL(candidateUrl);
      const expected = new URL(expectedRedirectUri);
      if (actual.protocol === expected.protocol && actual.origin === expected.origin && actual.pathname === expected.pathname) {
        return true;
      }
      // Support custom app-scheme callbacks such as fleetcorporate://auth/callback
      return expected.protocol !== 'http:' && expected.protocol !== 'https:' && candidateUrl.startsWith(expectedRedirectUri);
    } catch {
      return false;
    }
  };

  const isAllowedAuthNavigation = (candidateUrl: string, authUrl: string, redirectUri: string): boolean => {
    if (isCallbackUrl(candidateUrl, redirectUri)) return true;
    try {
      const targetUrl = new URL(authUrl);
      const navUrl = new URL(candidateUrl);
      if (navUrl.protocol !== 'https:' && navUrl.protocol !== targetUrl.protocol) return false;
      return navUrl.hostname === targetUrl.hostname || navUrl.hostname.endsWith('.zolexora.com');
    } catch {
      return false;
    }
  };

  const handleShouldStartLoad = (request: { url: string }): boolean => {
    if (!target) return true;
    if (isCallbackUrl(request.url, target.redirectUri)) {
      onCallbackUrl(request.url, target.redirectUri);
      return false;
    }
    return isAllowedAuthNavigation(request.url, target.url, target.redirectUri);
  };

  const handleNavigationStateChange = (navState: WebViewNavigation) => {
    if (!target) return;
    if (isCallbackUrl(navState.url, target.redirectUri)) {
      onCallbackUrl(navState.url, target.redirectUri);
    }
  };

  const headerAndWebView = (
    <SafeAreaView style={styles.modalContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>Zolexora Account</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
          <Text style={styles.closeBtnText}>Cancel</Text>
        </TouchableOpacity>
      </View>
      {busy && (
        <View style={styles.loadingBar}>
          <ActivityIndicator size="small" color={theme.colors.primaryLight} />
          <Text style={styles.loadingBarText}>Loading Zolexora MyAccount…</Text>
        </View>
      )}
      {target && (
        <WebView
          source={{ uri: target.url }}
          onLoadStart={() => onBusyChange(true)}
          onLoadEnd={() => onBusyChange(false)}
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
  );

  // Android Modal Dialog windows default to adjustPan and can blank/mis-size WebViews on keyboard open;
  // rendering inside the main Activity lets adjustResize shrink the WebView cleanly above the keyboard.
  if (Platform.OS === 'android') {
    if (!target) return null;
    return <View style={styles.androidOverlay}>{headerAndWebView}</View>;
  }

  return (
    <Modal
      visible={!!target}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView behavior="padding" style={styles.iosContainer}>
        {headerAndWebView}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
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
  androidOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
    elevation: 16,
    backgroundColor: theme.colors.background,
  },
  iosContainer: { flex: 1, backgroundColor: theme.colors.background },
  webview: { flex: 1, backgroundColor: theme.colors.background },
});
