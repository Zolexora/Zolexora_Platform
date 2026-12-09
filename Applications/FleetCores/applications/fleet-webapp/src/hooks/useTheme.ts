import { useEffect, useRef, useState } from 'react';

export type ThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'fleetcores-theme';

function readSavedTheme(): ThemeMode | null {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'lime') return 'light';
    if (saved === 'dark') return 'dark';
    return null;
  } catch {
    return null;
  }
}

function getSystemTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute(
    'content',
    theme === 'dark' ? '#07111f' : '#f5f7fb',
  );
}

/** Persists the selected theme on <html> across every Fleetcores Web surface. */
export function useTheme() {
  const hasUserChoice = useRef(readSavedTheme() !== null);
  const [theme, setTheme] = useState<ThemeMode>(() => readSavedTheme() ?? getSystemTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const onChange = (event: MediaQueryListEvent) => {
      if (!hasUserChoice.current) {
        setTheme(event.matches ? 'dark' : 'light');
      }
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const toggle = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      hasUserChoice.current = true;
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Keep the selected theme for this browser session when storage is unavailable.
      }
      return next;
    });
  };

  return { theme, toggle };
}
