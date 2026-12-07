import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useEffect, useState } from 'react';
import { readSession, type StoredSession } from './lib/api';
import { AccountShell } from './components/AccountShell';
import { AuthPage } from './pages/AuthPage';
import { HomePage } from './pages/HomePage';
import { ProfilePage } from './pages/ProfilePage';
import { VerificationPage } from './pages/VerificationPage';
import { SecurityPage } from './pages/SecurityPage';
import { MembersPage } from './pages/MembersPage';
import { AdminAuthentication } from './pages/AdminAuthentication';
import { ThemeProvider, useTheme } from './components/ThemeContext';

function ProtectedRoute({
  session,
  children,
}: {
  session: StoredSession | null;
  children: (s: StoredSession) => React.ReactNode;
}) {
  if (!session) return <Navigate to="/authentication" replace />;
  return <AccountShell session={session}>{children(session)}</AccountShell>;
}

function NotFoundRoute() {
  return (
    <main className="auth-page flex min-h-screen items-center justify-center px-6 py-12">
      <section className="auth-card max-w-md text-center">
        <h1 className="text-2xl font-bold text-slate-900">Page not found</h1>
        <p className="mt-3 text-slate-600">Use the canonical Zolexora authentication page.</p>
        <a className="mt-6 inline-flex font-semibold text-sky-700" href="/authentication">
          Open authentication
        </a>
      </section>
    </main>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AppRoutes />
    </ThemeProvider>
  );
}

function AppRoutes() {
  const [session, setSession] = useState<StoredSession | null>(() => readSession());
  const { theme } = useTheme();

  useEffect(() => {
    const sync = () => setSession(readSession());
    window.addEventListener('zolexora-session-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('zolexora-session-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return (
    <BrowserRouter>
      <Toaster position="top-right" richColors theme={theme} />
      <Routes>
        <Route path="/authentication" element={<AuthPage />} />
        <Route path="/admin-authentication" element={<AdminAuthentication />} />
        <Route
          path="/"
          element={<ProtectedRoute session={session}>{(s) => <HomePage session={s} />}</ProtectedRoute>}
        />
        <Route
          path="/profile"
          element={<ProtectedRoute session={session}>{(s) => <ProfilePage session={s} />}</ProtectedRoute>}
        />
        <Route
          path="/verification"
          element={
            <ProtectedRoute session={session}>
              {(s) =>
                s.account.account_type === 'member' ? (
                  <Navigate to="/" replace />
                ) : (
                  <VerificationPage session={s} />
                )
              }
            </ProtectedRoute>
          }
        />
        <Route
          path="/security"
          element={<ProtectedRoute session={session}>{() => <SecurityPage />}</ProtectedRoute>}
        />
        <Route
          path="/members"
          element={<ProtectedRoute session={session}>{(s) => <MembersPage session={s} />}</ProtectedRoute>}
        />
        <Route path="*" element={<NotFoundRoute />} />
      </Routes>
    </BrowserRouter>
  );
}
