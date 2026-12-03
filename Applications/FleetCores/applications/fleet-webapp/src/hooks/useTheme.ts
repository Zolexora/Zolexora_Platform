import { useEffect, useState } from 'react';

export type ThemeMode = 'dark' | 'light';

/** Persists the selected theme on <html> across every Fleetcores Web surface. */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('fleetcores-theme');
      return saved === 'light' || saved === 'lime' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      theme === 'light' ? '#FFFFFF' : '#0B1F3A',
    );
    try {
      localStorage.setItem('fleetcores-theme', theme);
    } catch {
      // Keep the selected theme for this browser session when storage is unavailable.
    }
  }, [theme]);

  const toggle = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  return { theme, toggle };
}
