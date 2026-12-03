import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  LogOut,
  Plus,
  Settings,
  UserRound,
  X,
} from 'lucide-react';

import {
  canViewGeneralSettings,
} from '../lib/permissions';
import { listMySessions, revokeSessionById, type AuthSessionItem } from '../lib/authServiceApi';
import type { AuthCheckContext } from './PermissionRoute';

export interface ProfileMenuItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  allow?: (auth: AuthCheckContext) => boolean;
}

interface TopRightProfileMenuProps {
  displayName: string;
  organisationName: string;
  legalName?: string | null;
  zolexoraId?: string | null;
  personalSignedIn?: boolean;
  manageAccountHref: string;
  adminItems: ProfileMenuItem[];
  onAddAccount: () => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
  onSignOutAll: () => Promise<void> | void;
  accent?: 'navy' | 'cyan';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function TopRightProfileMenu({
  displayName,
  organisationName,
  legalName,
  zolexoraId,
  personalSignedIn = false,
  manageAccountHref,
  adminItems,
  onAddAccount,
  onSignOut,
  onSignOutAll,
  accent = 'navy',
}: TopRightProfileMenuProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'menu' | 'signout'>('menu');
  const [sessions, setSessions] = useState<AuthSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionAction, setSessionAction] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'signout') setView('menu');
        else setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, view]);

  useEffect(() => {
    if (!open) {
      setView('menu');
      setSessionError(null);
    }
  }, [open]);

  const goTo = (href: string) => {
    setOpen(false);
    navigate(href);
  };

  const avatarBg =
    accent === 'cyan'
      ? 'bg-cyan-900/60 text-cyan-200 border-cyan-700/50'
      : 'bg-navy-600/80 text-white border-navy-500/50';

  const accountName = legalName || organisationName || displayName;
  const accountId = zolexoraId || 'Zolexora account';

  const openSignOutView = async () => {
    setSessionsLoading(true);
    setSessionError(null);
    try {
      const activeSessions = await listMySessions();
      if (activeSessions.length <= 1) {
        setOpen(false);
        await onSignOut();
        return;
      }
      setSessions(activeSessions);
      setView('signout');
    } catch {
      // A session-list failure must not block the normal sign-out action.
      setOpen(false);
      await onSignOut();
    } finally {
      setSessionsLoading(false);
    }
  };

  const signOutSession = async (session: AuthSessionItem) => {
    setSessionAction(session.id);
    setSessionError(null);
    try {
      if (session.current) {
        setOpen(false);
        await onSignOut();
      } else {
        await revokeSessionById(session.id);
        setSessions((current) => current.filter((item) => item.id !== session.id));
      }
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : 'Unable to sign out this session.');
    } finally {
      setSessionAction(null);
    }
  };

  if (view === 'signout' && open) {
    return (
      <div ref={menuRef} className="relative">
        <div
          role="dialog"
          aria-label="Sign out of Fleetcores accounts"
          className="absolute right-0 mt-2 w-80 origin-top-right overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/95 shadow-2xl shadow-black/60 backdrop-blur-xl z-50"
        >
          <div className="flex items-center gap-2 border-b border-slate-800/80 bg-slate-950/50 px-4 py-3">
            <button
              type="button"
              onClick={() => setView('menu')}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="Back to profile menu"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">Sign out</p>
              <p className="truncate text-[11px] text-slate-500">Choose an account session</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="Close sign out menu"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2 p-2">
            {sessions.map((session) => (
              <div key={session.id} className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-2.5">
                <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${avatarBg}`}>
                  {getInitials(accountName)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-slate-100">
                    {session.current ? accountName : `${accountName} · Other session`}
                  </p>
                  <p className="truncate text-[10px] text-slate-500">
                    {session.current ? 'Current account' : session.product || 'Fleetcores'}
                    {session.current ? ' · This device' : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void signOutSession(session)}
                  disabled={sessionAction !== null}
                  className="shrink-0 rounded-lg border border-slate-700 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-rose-500/60 hover:bg-rose-500/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sessionAction === session.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Sign out'}
                </button>
              </div>
            ))}

            {sessionError && <p className="px-2 text-[11px] text-rose-300">{sessionError}</p>}

            <button
              type="button"
              onClick={async () => {
                setSessionAction('all');
                setSessionError(null);
                try {
                  setOpen(false);
                  await onSignOutAll();
                } catch (error) {
                  setSessionError(error instanceof Error ? error.message : 'Unable to sign out all sessions.');
                  setSessionAction(null);
                }
              }}
              disabled={sessionAction !== null}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-500/10 px-3 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sessionAction === 'all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
              Sign out all accounts
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={menuRef} className="relative">
      {/* Trigger */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${displayName} profile menu`}
        title={displayName}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-bold transition ring-offset-2 ring-offset-slate-950 hover:ring-2 hover:ring-cyan-500/50 focus:outline-none focus:ring-2 focus:ring-cyan-500/60 ${avatarBg}`}
      >
        {getInitials(displayName)}
      </button>

      {/* Dropdown */}
      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-80 origin-top-right rounded-2xl border border-slate-800 bg-slate-900/95 shadow-2xl shadow-black/60 backdrop-blur-xl z-50 overflow-hidden"
        >
          {/* Current account */}
          <div className="border-b border-slate-800/80 bg-slate-950/50 px-4 py-3.5">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${avatarBg}`}
              >
                {getInitials(displayName)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">{accountName}</p>
                <p className="mt-1 truncate text-[11px] font-mono text-slate-400">{accountId}</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="self-start rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-white"
                aria-label="Close profile menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <a
              href={manageAccountHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
              className="mt-3 flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:border-cyan-500/50 hover:bg-slate-800 transition"
            >
              <span className="inline-flex items-center gap-2"><UserRound className="h-4 w-4 text-cyan-400" />Manage account</span>
              <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
            </a>
          </div>

          {/* Account Actions */}
          {personalSignedIn && (
            <div className="p-1.5">
              <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Account
              </p>
              <button
                type="button"
                role="menuitem"
                onClick={async () => {
                  setOpen(false);
                  await onAddAccount();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800/80 hover:text-white transition"
              >
                <Plus className="h-4 w-4 text-cyan-400" />
                <span>Add account</span>
              </button>
            </div>
          )}

          {/* Entry point for all settings on the current account */}
          {adminItems.length > 0 && (
            <div className="border-t border-slate-800/80 p-1.5">
              <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Settings
              </p>
              {adminItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.href}
                    type="button"
                    role="menuitem"
                    onClick={() => goTo(item.href)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800/80 hover:text-white transition"
                  >
                    <Icon className="h-4 w-4 text-slate-400" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Sign Out */}
          <div className="border-t border-slate-800/80 p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => void openSignOutView()}
              disabled={sessionsLoading}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 transition"
            >
              {sessionsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
              <span>Sign out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export const SP_ADMIN_MENU_ITEMS: ProfileMenuItem[] = [
  { label: 'General settings', href: '/settings/general', icon: Settings, allow: canViewGeneralSettings },
];

export const CLIENT_ADMIN_MENU_ITEMS: ProfileMenuItem[] = [
  { label: 'General settings', href: '/settings/general', icon: Settings, allow: canViewGeneralSettings },
];
