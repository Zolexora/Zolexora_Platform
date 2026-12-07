const isAllowedHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === 'zolexora.com' || host.endsWith('.zolexora.com');
};

export function safeReturnTo(raw: string, currentOrigin: string): string | null {
  const value = raw.trim();
  if (!value || value.startsWith('//')) return null;

  try {
    const current = new URL(currentOrigin);
    const parsed = new URL(value, current);
    if (value.startsWith('/')) {
      if (parsed.origin !== current.origin) return null;
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }

    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password ||
      !isAllowedHost(parsed.hostname)
    ) return null;

    return parsed.toString();
  } catch {
    return null;
  }
}
