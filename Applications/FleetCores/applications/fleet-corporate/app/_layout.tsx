import React from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import '../src/lib/backgroundLocationTask';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../src/context/AuthContext';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { OpsToastBanner } from '../src/components/OpsToastBanner';
import { OpsWebSocketGate } from '../src/components/OpsWebSocketGate';
import { theme } from '../src/lib/theme';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 1000 * 30, // 30 seconds
    },
  },
});

function WebMobileFrame({ children }: { children: React.ReactNode }) {
  const { width } = useWindowDimensions();
  if (Platform.OS !== 'web') {
    return <>{children}</>;
  }
  const isWideViewport = width > 430;
  return (
    <View style={styles.webBackdrop}>
      <View style={[styles.webPhoneShell, isWideViewport && styles.webPhoneShellFramed]}>
        {children}
      </View>
    </View>
  );
}

export default function RootLayout() {
  return (
    <ErrorBoundary fallbackLabel="Zolexora Fleetcores Corporate hit an unexpected error">
      <WebMobileFrame>
        <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <OpsWebSocketGate />
          <OpsToastBanner />
          <StatusBar style="light" />
          <Stack
            screenOptions={{
              headerStyle: {
                backgroundColor: theme.colors.surface,
              },
              headerTintColor: theme.colors.textPrimary,
              headerTitleStyle: {
                fontWeight: '700',
              },
              contentStyle: {
                backgroundColor: theme.colors.background,
              },
            }}
          >
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
            <Stack.Screen
              name="duty/[id]"
              options={{ title: 'Duty Details', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="duty/passenger-trip"
              options={{ title: 'Your Trip', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="duty/start-trip/[id]"
              options={{ title: 'Start Trip', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="duty/complete-trip/[trip_id]"
              options={{ title: 'Complete Trip', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="expense/log"
              options={{ title: 'Log Expense', headerBackTitle: 'Back', presentation: 'modal' }}
            />
            <Stack.Screen
              name="vehicle/[id]"
              options={{ title: 'Vehicle Details', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="dispatch/assign/[duty_id]"
              options={{ title: 'Assign Duty', headerBackTitle: 'Back' }}
            />
            <Stack.Screen
              name="booking/new"
              options={{ title: 'New Booking Request', headerBackTitle: 'Back' }}
            />
          </Stack>
        </AuthProvider>
      </QueryClientProvider>
      </SafeAreaProvider>
      </WebMobileFrame>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  webBackdrop: {
    flex: 1,
    width: '100%',
    backgroundColor: '#050811',
    alignItems: 'center',
  },
  webPhoneShell: {
    flex: 1,
    width: '100%',
    maxWidth: 430,
    backgroundColor: theme.colors.background,
    overflow: 'hidden',
  },
  webPhoneShellFramed: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.colors.borderSubtle,
  },
});
