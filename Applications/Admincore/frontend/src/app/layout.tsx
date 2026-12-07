import '@zolexora/design-system/tokens.css';
import './globals.css';
import AuthGate from '@/components/AuthGate';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Zolexora Admincore',
  description: 'Centralized Fleet & Multi-Tenant Infrastructure Control Plane',
};

// Read sign-in config per request (from the Infisical-injected container env), not at build time,
// so one image works in every environment.
export const dynamic = 'force-dynamic';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark" data-theme="dark">
      <body className="min-h-screen antialiased selection:bg-indigo-500 selection:text-white">
        <ThemeProvider>
          <AuthGate
            authUrl={process.env.AUTH_SERVICE_PUBLIC_URL ?? ''}
            turnstileSiteKey={process.env.TURNSTILE_SITE_KEY ?? ''}
          >
            {children}
          </AuthGate>
        </ThemeProvider>
      </body>
    </html>
  );
}
