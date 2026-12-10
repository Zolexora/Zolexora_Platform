import React from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  Home,
  LogOut,
  ShieldCheck,
  User,
  Users,
  BadgeCheck,
} from 'lucide-react';
import { apiRequest, clearSession, type StoredSession } from '../lib/api';
import { safeReturnTo } from '../lib/returnTo';
import { ThemeToggle } from './ThemeToggle';

interface Props {
  session: StoredSession;
  children: React.ReactNode;
}

export function AccountShell({ session, children }: Props) {
  const navigate = useNavigate();
  const acct = session.account;
  const displayName = acct.display_name || acct.legal_name || acct.zolexora_id;
  const isOrg = acct.account_type === 'organisation';
  const isMember = acct.account_type === 'member';

  const handleLogout = async () => {
    try {
      await apiRequest('/api/v1/auth/session/logout', { method: 'POST', body: {} });
    } catch {
      // Clear local session regardless
    }
    clearSession();
    navigate('/authentication');
  };

  const navItems = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/profile', label: isOrg ? 'Business & Profile' : 'Personal Info', icon: isOrg ? Building2 : User },
    ...(!isMember ? [{ to: '/verification', label: 'KYC & Payouts', icon: BadgeCheck }] : []),
    ...(isOrg ? [{ to: '/members', label: 'Members & Permissions', icon: Users }] : []),
    { to: '/security', label: 'Security & Sessions', icon: ShieldCheck },
  ];

  const returnTo = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('return_to') : null;
  const backHref = returnTo && typeof window !== 'undefined'
    ? safeReturnTo(returnTo, window.location.origin)
    : null;

  return (
    <div className="app-shell min-h-screen flex flex-col">
      <header className="app-header sticky top-0 z-20 border-b px-4 sm:px-6 lg:px-8 h-[4.5rem] flex items-center justify-between">
        <div className="flex items-center gap-3">
          {backHref && (
            <a
              href={backHref}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1.5 rounded-lg hover:bg-slate-100"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to app
            </a>
          )}
          <div className="flex items-center gap-2.5">
            <div className="brand-mark h-9 w-9 rounded-xl font-bold text-sm">
              Z
            </div>
            <div>
              <span className="font-semibold text-slate-900 tracking-tight">Zolexora</span>{' '}
              <span className="text-slate-500 font-normal">Identity</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex flex-col items-end text-right">
            <span className="text-sm font-medium text-slate-900 leading-tight">{displayName}</span>
            <span className="text-xs text-slate-500">{acct.zolexora_id}</span>
          </div>
          <span
            className={`text-xs font-medium px-2.5 py-1 rounded-full border ${
              isOrg
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : isMember
                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}
          >
            {acct.account_type === 'organisation' ? 'Business' : acct.account_type === 'member' ? `Scoped · ${acct.product_scope || 'app'}` : 'Personal'}
          </span>
          <ThemeToggle />
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-red-600 px-2.5 py-1.5 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      <div className="app-layout flex-1 w-full px-4 sm:px-6 lg:px-8 py-6 grid grid-cols-1 lg:grid-cols-[256px_minmax(0,1fr)] gap-6 items-start">
        <nav className="relative z-[1] flex lg:flex-col gap-1.5 overflow-x-auto pb-2 lg:pb-0 lg:sticky lg:top-[5.75rem]">
          {navItems.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                  `app-nav-link flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? 'app-nav-link-active text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </NavLink>
          ))}
        </nav>

        <main className="relative z-[1] min-w-0">{children}</main>
      </div>
    </div>
  );
}
