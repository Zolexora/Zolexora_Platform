import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import { theme } from '../lib/theme';

export function OpsToastBanner({ subscribe }: { subscribe: (show: (message: string) => void) => () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const unsubscribe = subscribe((next) => {
      if (timer.current) clearTimeout(timer.current);
      setMessage(next);
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
        Animated.delay(3600),
        Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }),
      ]).start();
      timer.current = setTimeout(() => setMessage(null), 4000);
    });
    return () => { unsubscribe(); if (timer.current) clearTimeout(timer.current); };
  }, [opacity, subscribe]);

  if (!message) return null;
  return <Animated.View style={[styles.banner, { opacity }]}><Text style={styles.text}>{message}</Text></Animated.View>;
}

const styles = StyleSheet.create({
  banner: { position: 'absolute', top: 60, left: 16, right: 16, backgroundColor: theme.colors.primary, borderRadius: theme.radius.md, paddingVertical: 12, paddingHorizontal: 16, zIndex: 9999, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  text: { color: '#fff', fontSize: 14, fontWeight: '700', textAlign: 'center' },
});
