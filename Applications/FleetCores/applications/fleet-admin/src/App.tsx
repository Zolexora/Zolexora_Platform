import { useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { ZolexoraAuthProvider } from '@zolexora/auth-client/react';
import { useTheme } from './hooks/useTheme';
import { useAdminAuth } from './features/auth/useAdminAuth';
import { AUTH_SERVICE_PUBLIC_URL, TURNSTILE_SITE_KEY } from './lib/runtime';
import { LoginPage } from './features/auth/LoginPage';
import { AdminLayout } from './layouts/AdminLayout';
import { TenantsPage } from './features/tenants/TenantsPage';
import { MembersPage } from './features/tenants/MembersPage';

const queryClient = new QueryClient();

function AdminPortal() {
  const { user, isLoading } = useAdminAuth();
  const { theme, toggle: toggleTheme } = useTheme();
  const [activeTab, setActiveTab] = useState('tenants');

  if (isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-brand-black text-silver-400">
        <Loader2 className="h-8 w-8 animate-spin text-silver-300 mb-4" />
        <p className="text-sm font-medium">Verifying Administrator Session…</p>
      </div>
    );
  }

  if (!user) {
    return <LoginPage theme={theme} />;
  }

  return (
    <AdminLayout activeTab={activeTab} onTabChange={setActiveTab} theme={theme} onToggleTheme={toggleTheme}>
      {activeTab === 'tenants' && <TenantsPage />}
      {activeTab === 'members' && <MembersPage />}
    </AdminLayout>
  );
}

export function App() {
  const authUrl = AUTH_SERVICE_PUBLIC_URL();
  if (!authUrl || !TURNSTILE_SITE_KEY()) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-brand-black px-4">
        <p className="text-sm text-rose-300">
          Sign-in is not configured: set FLEETCORES_AUTH_SERVICE_PUBLIC_URL and FLEETCORES_TURNSTILE_SITE_KEY in Infisical.
        </p>
      </div>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <ZolexoraAuthProvider authUrl={authUrl} product="fleetcores" storageMode="session" optimisticHydration>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<AdminPortal />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
      </ZolexoraAuthProvider>
    </QueryClientProvider>
  );
}
