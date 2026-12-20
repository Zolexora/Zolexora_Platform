'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  FleetIcon,
  DatabaseIcon,
  KeyIcon,
  EmailIcon,
  ShieldIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from './icons';

interface SidebarProps {
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
  permissions: ReadonlySet<string>;
}

export default function Sidebar({ isCollapsed, setIsCollapsed, permissions }: SidebarProps) {
  const pathname = usePathname();
  const [hoveredItem, setHoveredItem] = useState<string | null>(null);

  const navItems = [
    {
      href: '/',
      label: 'Fleet Overview',
      shortLabel: 'Fleet',
      icon: FleetIcon,
      badge: 'P1 / P2',
      permission: ['admincore:telemetry:read', 'admincore:accounts:read'],
      badgeColor: 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]',
    },
    {
      href: '/databases',
      label: 'Databases & Storage',
      shortLabel: 'Databases',
      icon: DatabaseIcon,
      badge: 'Benchmarks',
      permission: ['admincore:telemetry:read'],
      badgeColor: 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning-border)]',
    },
    {
      href: '/accounts',
      label: 'Connections',
      shortLabel: 'Connections',
      icon: KeyIcon,
      badge: 'Infisical',
      permission: ['admincore:accounts:read'],
      badgeColor: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
    },
    {
      href: '/email',
      label: 'Email Operations',
      shortLabel: 'Email',
      icon: EmailIcon,
      badge: 'Failover',
      permission: ['admincore:email:read'],
      badgeColor: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
    },
    {
      href: '/verifications',
      label: 'Verification queue',
      shortLabel: 'Verify',
      icon: ShieldIcon,
      badge: 'Review',
      permission: ['admincore:identity:read'],
      badgeColor: 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning-border)]',
    },
    {
      href: '/verification-documents',
      label: 'Accepted documents',
      shortLabel: 'Documents',
      icon: ShieldIcon,
      badge: 'KYC',
      permission: ['admincore:identity:settings:read'],
      badgeColor: 'bg-[var(--surface-soft)] text-[var(--ink)] border-[var(--border)]',
    },
    {
      href: '/activity-groups',
      label: 'Activity groups',
      shortLabel: 'Activities',
      icon: ShieldIcon,
      badge: 'Orgs',
      permission: ['admincore:identity:settings:read'],
      badgeColor: 'bg-[var(--surface-soft)] text-[var(--ink)] border-[var(--border)]',
    },
    {
      href: '/catalog',
      label: 'Permission catalog',
      shortLabel: 'Catalog',
      icon: ShieldIcon,
      badge: 'RBAC',
      permission: ['admincore:catalog:read'],
      badgeColor: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
    },
    {
      href: '/admin-audit',
      label: 'Admin audit',
      shortLabel: 'Audit',
      icon: ShieldIcon,
      badge: '10k',
      permission: ['admincore:audit:read'],
      badgeColor: 'bg-[var(--surface-soft)] text-[var(--ink)] border-[var(--border)]',
    },
    {
      href: '/users',
      label: 'Administrator users',
      shortLabel: 'Admins',
      icon: KeyIcon,
      badge: 'RBAC',
      permission: ['admincore:admins:manage'],
      badgeColor: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
    },
  ];
  const visibleNavItems = navItems.filter((item) => item.permission.every((permission) => permissions.has(permission)));

  return (
    <aside
      className={`fixed inset-y-0 left-0 z-40 flex flex-col bg-[var(--surface-solid)] backdrop-blur-xl border-r border-[var(--border)] transition-all duration-300 ease-in-out ${
        isCollapsed ? 'w-20' : 'w-64'
      }`}
    >
      {/* 1. Header / Logo Area */}
      <div className="flex items-center justify-between h-16 px-4 border-b border-[var(--border)]">
        <Link
          href={visibleNavItems[0]?.href ?? '/'}
          className={`flex items-center space-x-3 overflow-hidden ${
            isCollapsed ? 'justify-center w-full' : ''
          }`}
          title="Zolexora Control Plane"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)] font-black text-[var(--accent-ink)] shadow-lg ring-1 ring-[var(--border)]">
            <span className="text-xl tracking-tighter">Z</span>
          </div>

          {!isCollapsed && (
            <div className="min-w-0 flex-1 transition-opacity duration-200">
              <div className="flex items-center space-x-1.5">
                <span className="font-extrabold tracking-wider text-sm text-[var(--ink)]">ZOLEXORA</span>
                <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border)]">
                  ADMIN
                </span>
              </div>
              <p className="text-[11px] text-[var(--muted)] font-medium truncate">Control Plane • 3095</p>
            </div>
          )}
        </Link>
      </div>

      {/* 2. Navigation Items */}
      <div className="flex-1 py-4 px-3 space-y-6 overflow-y-auto overflow-x-hidden">
        {/* Core Management Section */}
        <div>
          {!isCollapsed && (
            <h2 className="px-3 text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase mb-2">
              Core Management
            </h2>
          )}

          <nav className="space-y-1.5">
            {visibleNavItems.map((item) => {
              const isActive = pathname === item.href;
              const Icon = item.icon;

              return (
                <div
                  key={item.href}
                  className="relative"
                  onMouseEnter={() => setHoveredItem(item.href)}
                  onMouseLeave={() => setHoveredItem(null)}
                >
                  <Link
                    href={item.href}
                    className={`flex items-center rounded-xl transition-all duration-200 group relative ${
                      isCollapsed
                        ? 'h-12 w-12 mx-auto justify-center'
                        : 'px-3.5 py-2.5 space-x-3 w-full'
                    } ${
                      isActive
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold shadow-md ring-1 ring-[var(--border)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)]'
                    }`}
                  >
                    <div
                      className={`flex items-center justify-center shrink-0 transition-transform duration-200 ${
                        isActive ? 'scale-110 text-[var(--accent-ink)]' : 'group-hover:scale-110'
                      }`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>

                    {!isCollapsed && (
                      <div className="flex items-center justify-between flex-1 min-w-0">
                        <span className="text-sm truncate">{item.label}</span>
                        {item.badge && (
                          <span
                            className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-medium border ${item.badgeColor}`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </div>
                    )}
                  </Link>

                  {/* Tooltip for Collapsed State */}
                  {isCollapsed && hoveredItem === item.href && (
                    <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3.5 z-50 pointer-events-none">
                      <div className="px-3 py-1.5 rounded-lg bg-[var(--surface-solid)] text-[var(--ink)] text-xs font-medium shadow-2xl border border-[var(--border)] whitespace-nowrap flex items-center space-x-2">
                        <span>{item.label}</span>
                        {item.badge && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${item.badgeColor}`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

      </div>

      {/* 3. Footer / Collapse Trigger Area */}
      <div className="p-3 border-t border-[var(--border)] bg-[var(--page-bg)]">
        {!isCollapsed && (
          <div className="mb-3 px-3 py-2 rounded-xl bg-[var(--surface-solid)] border border-[var(--border)] text-[11px] text-[var(--muted)] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--ink)]">Admincore</span>
              <span className="text-[var(--muted)]">Web</span>
            </div>
            <div className="text-[10px] text-[var(--muted)]">Web entry • Port 3095</div>
          </div>
        )}

        <button
          onClick={() => setIsCollapsed(!isCollapsed)}
          className={`flex items-center rounded-xl bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] text-[var(--ink)] hover:text-[var(--ink)] transition-all duration-200 border border-[var(--border)] ${
            isCollapsed
              ? 'h-10 w-10 mx-auto justify-center'
              : 'w-full px-3 py-2 justify-between text-xs font-medium'
          }`}
          title={isCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
        >
          {!isCollapsed && <span>Collapse Sidebar</span>}
          <div className="flex items-center justify-center">
            {isCollapsed ? (
              <ChevronRightIcon className="w-4 h-4 text-[var(--accent)]" />
            ) : (
              <ChevronLeftIcon className="w-4 h-4 text-[var(--muted)]" />
            )}
          </div>
        </button>
      </div>
    </aside>
  );
}
