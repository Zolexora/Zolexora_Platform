import '@zolexora/design-system/tokens.css';
import './globals.css';
import AuthGate from '@/components/AuthGate';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Zolexora Admincore',
  description: 'Centralized Fleet & Multi-Tenant Infrastructure Control Plane',
  referrer: 'no-referrer',
};

// Read sign-in config per request (from the Infisical-injected container env), not at build time,
// so one image works in every environment.
export const dynamic = 'force-dynamic';

function configuredPublicUrl(name: 'AUTH_SERVICE_PUBLIC_URL' | 'MYACCOUNT_PUBLIC_URL') {
  const value = process.env[name]?.trim();
  if (!value) return '';
  const environment = process.env.INFISICAL_ENV;
  if (!['dev', 'staging', 'prod'].includes(environment || '')) {
    throw new Error('INFISICAL_ENV is missing or invalid; select dev, staging, or prod.');
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute origin from Infisical.`);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname) ||
    !(url.protocol === 'https:' || (environment === 'dev' && url.protocol === 'http:' && loopback))) {
    throw new Error(`${name} must be an HTTPS origin (HTTP loopback is allowed only in Infisical dev).`);
  }
  return url.origin;
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark" data-theme="dark">
      <body className="min-h-screen antialiased selection:bg-[var(--accent)] selection:text-[var(--accent-ink)]">
        <ThemeProvider>
          <AuthGate
            authUrl={configuredPublicUrl('AUTH_SERVICE_PUBLIC_URL')}
            myAccountUrl={configuredPublicUrl('MYACCOUNT_PUBLIC_URL')}
          >
            {children}
          </AuthGate>
        </ThemeProvider>
      </body>
    </html>
  );
}
