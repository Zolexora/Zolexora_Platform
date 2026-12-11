import React from 'react';
import {
  ActivityIndicator,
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
  if (Platform.OS === 'web') {
    return null;
  }

  const { WebView } = require('react-native-webview') as { WebView: typeof WebViewType };

  const handleShouldStartLoad = (request: { url: string }): boolean => {
    if (!target) return true;
    if (request.url.startsWith(target.redirectUri)) {
      onCallbackUrl(request.url, target.redirectUri);
      return false;
    }
    return true;
  };

  const handleNavigationStateChange = (navState: WebViewNavigation) => {
    if (!target) return;
    if (navState.url.startsWith(target.redirectUri)) {
      onCallbackUrl(navState.url, target.redirectUri);
    }
  };

  return (
    <Modal
      visible={!!target}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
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
  webview: { flex: 1, backgroundColor: theme.colors.background },
});
