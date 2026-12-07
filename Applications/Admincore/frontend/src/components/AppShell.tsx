'use client';

import React, { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import { CloseIcon } from './icons';
import { useAuth } from '@zolexora/auth-client/react';
import { fetchJson } from '@/lib/api';
import { pagePermission, type AdmincoreAccess } from '@/lib/rbac';

const NO_PERMISSIONS: ReadonlySet<string> = new Set();

interface AppShellProps {
  children: React.ReactNode;
}

export default function AppShell({ children }: AppShellProps) {
  const pathname = usePathname();
  const { user } = useAuth();
  const [permissions, setPermissions] = useState<ReadonlySet<string> | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Initialize from localStorage after mounting on client
  useEffect(() => {
    try {
      const saved = localStorage.getItem('zolexora_admin_sidebar_collapsed');
      if (saved !== null) {
        setIsCollapsed(saved === 'true');
      }
    } catch {
      // Sidebar preference remains session-only when browser storage is unavailable.
    }
  }, []);

  useEffect(() => {
    let active = true;
    setPermissions(null);
    fetchJson<AdmincoreAccess>('/api/admin/access')
      .then((access) => {
        if (active && Array.isArray(access.permissions)) setPermissions(new Set(access.permissions));
      })
      .catch(() => {
        if (active) setPermissions(new Set());
      });
    return () => { active = false; };
  }, [user?.uid]);

  const handleToggleCollapse = (collapsed: boolean) => {
    setIsCollapsed(collapsed);
    try {
      localStorage.setItem('zolexora_admin_sidebar_collapsed', String(collapsed));
    } catch {
      // Keep the collapsed state in React for this session.
    }
  };

  return (
    <div className="min-h-screen bg-[var(--page-bg)] text-[var(--ink)] flex">
      {/* 1. Desktop Aside Panel (Collapsible) */}
      <div className="hidden lg:block shrink-0">
        <Sidebar
          isCollapsed={isCollapsed}
          setIsCollapsed={handleToggleCollapse}
          permissions={permissions ?? NO_PERMISSIONS}
        />
      </div>

      {/* 2. Mobile Drawer Navigation */}
      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
            onClick={() => setIsMobileMenuOpen(false)}
          />

          {/* Drawer content */}
          <div className="relative flex flex-col w-72 max-w-xs bg-[var(--surface-solid)] border-r border-[var(--border)] p-4 shadow-2xl z-50">
            <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
              <div className="flex items-center space-x-2.5">
                <div className="h-8 w-8 rounded-lg bg-[var(--accent)] flex items-center justify-center font-bold text-[var(--accent-ink)] shadow-md">
                  Z
                </div>
                <span className="font-extrabold text-[var(--ink)] tracking-wider text-sm">ZOLEXORA</span>
              </div>
              <button
                onClick={() => setIsMobileMenuOpen(false)}
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)]"
              >
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 py-4">
              <Sidebar
                isCollapsed={false}
                setIsCollapsed={() => setIsMobileMenuOpen(false)}
                permissions={permissions ?? NO_PERMISSIONS}
              />
            </div>
          </div>
        </div>
      )}

      {/* 3. Main Content View */}
      <div
        className={`flex-1 flex flex-col min-w-0 transition-all duration-300 ease-in-out ${
          isCollapsed ? 'lg:pl-20' : 'lg:pl-64'
        }`}
      >
        <TopBar
          isSidebarCollapsed={isCollapsed}
          onToggleSidebar={() => handleToggleCollapse(!isCollapsed)}
          onMobileMenuToggle={() => setIsMobileMenuOpen(true)}
          permissions={permissions ?? NO_PERMISSIONS}
        />

        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {permissions === null ? (
            <p className="text-sm text-[var(--muted)]">Loading administrator access…</p>
          ) : pagePermission(pathname)?.every((permission) => permissions.has(permission)) ? children : (
            <section role="alert" className="rounded-lg border border-[var(--border)] bg-[var(--surface-solid)] p-6">
              <h1 className="text-lg font-semibold text-[var(--ink)]">Access not granted</h1>
              <p className="mt-2 text-sm text-[var(--muted)]">Your administrator role does not include access to this section.</p>
            </section>
          )}
        </main>

        <footer className="border-t border-[var(--border)] bg-[var(--page-bg)] py-4 text-center text-xs text-[var(--muted)]">
          Zolexora Admincore Control Plane • Web Entry on Port 3095 • Next.js 15 App Router
        </footer>
      </div>
    </div>
  );
}
