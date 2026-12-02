import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useEffect, useState } from 'react';
import { readSession, type StoredSession } from './lib/api';
import { AccountShell } from './components/AccountShell';
import { SignInPage } from './pages/SignInPage';
import { HomePage } from './pages/HomePage';
import { ProfilePage } from './pages/ProfilePage';
import { VerificationPage } from './pages/VerificationPage';
import { SecurityPage } from './pages/SecurityPage';

function ProtectedRoute({
  session,
  children,
}: {
  session: StoredSession | null;
  children: (s: StoredSession) => React.ReactNode;
}) {
  if (!session) return <Navigate to="/signin" replace />;
  return <AccountShell session={session}>{children(session)}</AccountShell>;
}

export function App() {
  const [session, setSession] = useState<StoredSession | null>(() => readSession());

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
      <Toaster position="top-right" richColors />
      <Routes>
        <Route path="/signin" element={<SignInPage />} />
        <Route path="/login" element={<Navigate to="/signin" replace />} />
        <Route path="/signup" element={<Navigate to="/signin" replace />} />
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
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
