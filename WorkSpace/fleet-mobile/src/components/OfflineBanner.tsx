import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import { theme } from '../lib/theme';

const PROBE_URL = 'https://www.google.com/generate_204';

export function OfflineBanner({ getQueuedCount }: { getQueuedCount: () => Promise<number> }) {
  const [offline, setOffline] = useState(false);
  const [queued, setQueued] = useState(0);
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let mounted = true;
    const probe = async () => {
      const count = await getQueuedCount().catch(() => 0);
      if (mounted) setQueued(count);
      try {
        const response = await fetch(PROBE_URL, { method: 'HEAD', cache: 'no-store' });
        if (!mounted) return;
        const isOffline = response.status >= 400;
        setOffline(isOffline);
        Animated.timing(opacity, { toValue: isOffline || count > 0 ? 1 : 0, duration: 200, useNativeDriver: true }).start();
      } catch {
        if (!mounted) return;
        setOffline(true);
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      }
    };
    void probe();
    const interval = setInterval(probe, 10_000);
    return () => { mounted = false; clearInterval(interval); };
  }, [getQueuedCount, opacity]);

  if (!offline && queued === 0) return null;
  return <Animated.View style={[styles.banner, !offline && styles.syncing, { opacity }]}><Text style={styles.text}>{offline ? `📡  Offline — ${queued} GPS ${queued === 1 ? 'ping' : 'pings'} queued` : `🔄  Syncing ${queued} buffered GPS ${queued === 1 ? 'ping' : 'pings'}...`}</Text></Animated.View>;
}

const styles = StyleSheet.create({
  banner: { backgroundColor: theme.colors.danger, paddingVertical: 8, paddingHorizontal: theme.spacing.lg, alignItems: 'center' },
  syncing: { backgroundColor: theme.colors.warning },
  text: { color: '#fff', fontSize: 12, fontWeight: '700' },
});
