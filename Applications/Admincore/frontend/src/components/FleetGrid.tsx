'use client';

import React, { useState } from 'react';
import { FleetService } from '@/lib/types';

interface FleetGridProps {
  services: FleetService[];
  onRefresh?: () => void;
  isLoading?: boolean;
}

export default function FleetGrid({ services, onRefresh, isLoading = false }: FleetGridProps) {
  const [selectedEnv, setSelectedEnv] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'frontend' | 'backend' | 'database' | 'worker' | 'edge'>('ALL');

  // Dynamically extract unique environments from live services
  const environments = Array.from(new Set(services.map((s) => s.environment))).filter(Boolean);

  const filteredServices = services.filter((svc) => {
    // Environment filter
    if (selectedEnv !== 'ALL' && svc.environment !== selectedEnv) return false;

    // Category filter
    if (categoryFilter !== 'ALL' && svc.category !== categoryFilter) return false;

    // Search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        svc.name.toLowerCase().includes(q) ||
        svc.host.toLowerCase().includes(q) ||
        svc.endpoint.toLowerCase().includes(q) ||
        (svc.details && svc.details.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const getStatusBadge = (status: FleetService['status']) => {
    switch (status) {
      case 'operational':
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)] mr-1.5 animate-pulse" />
            Operational
          </span>
        );
      case 'degraded':
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--warning)] mr-1.5" />
            Degraded
          </span>
        );
      case 'critical':
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] mr-1.5" />
            Critical
          </span>
        );
      case 'stopped':
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--surface-soft)] text-[var(--muted)] border border-[var(--border)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--muted)] mr-1.5" />
            Stopped
          </span>
        );
      case 'unconfigured':
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--warning)] mr-1.5" />
            Unconfigured
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-[var(--surface-soft)] text-[var(--ink)] border border-[var(--border)]">
            {status}
          </span>
        );
    }
  };

  const getCategoryBadge = (category: FleetService['category']) => {
    return (
      <span className="px-2 py-0.5 rounded text-[11px] font-medium uppercase border bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]">
        {category}
      </span>
    );
  };

  const operationalCount = services.filter((s) => s.status === 'operational').length;
  const stoppedCount = services.filter((s) => s.status === 'stopped').length;
  const unconfiguredCount = services.filter((s) => s.status === 'unconfigured').length;
  const degradedCount = services.filter((s) => s.status === 'degraded' || s.status === 'critical').length;
  const offlineCount = stoppedCount + degradedCount;

  return (
    <div className="space-y-6">
      {/* Metrics Banner */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">Total Monitored</p>
          <p className="text-2xl font-bold text-[var(--ink)] mt-1">{services.length}</p>
        </div>
        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">Operational</p>
          <p className="text-2xl font-bold text-[var(--success)] mt-1">{operationalCount}</p>
        </div>
        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">Degraded / Offline</p>
          <p className="text-2xl font-bold text-[var(--warning)] mt-1">{offlineCount}</p>
        </div>
        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">Unconfigured</p>
          <p className="text-2xl font-bold text-[var(--muted)] mt-1">{unconfiguredCount}</p>
        </div>
      </div>

      {/* Control Bar: Filter tabs & Search */}
      <div className="flex flex-col md:flex-row gap-3 justify-between items-start md:items-center bg-[var(--surface-solid)] p-3 rounded-lg border border-[var(--border)]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Environment Tabs */}
          <div className="inline-flex rounded-md shadow-sm bg-[var(--surface-soft)] p-0.5 border border-[var(--border)]">
            <button
              onClick={() => setSelectedEnv('ALL')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                selectedEnv === 'ALL'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              All Envs ({services.length})
            </button>
            {environments.map((env) => (
              <button
                key={env}
                onClick={() => setSelectedEnv(env)}
                className={`px-3 py-1 text-xs font-medium rounded ${
                  selectedEnv === env
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {env} ({services.filter((s) => s.environment === env).length})
              </button>
            ))}
          </div>

          {/* Category Dropdown */}
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as any)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          >
            <option value="ALL">All Categories</option>
            <option value="frontend">Frontend</option>
            <option value="backend">Backend</option>
            <option value="database">Database</option>
            <option value="worker">Worker</option>
            <option value="edge">Edge</option>
          </select>
        </div>

        {/* Search input & Refresh */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search service, host, endpoint..."
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-3 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none w-full md:w-64"
          />
          {onRefresh && (
            <button
              onClick={onRefresh}
              disabled={isLoading}
              className="px-3 py-1.5 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] border border-[var(--border)] rounded text-xs text-[var(--ink)] flex items-center space-x-1 transition-colors whitespace-nowrap"
            >
              <span>{isLoading ? 'Refreshing...' : '↻ Refresh'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Grid of Service Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredServices.map((svc) => (
          <div
            key={svc.id}
            className="bg-[var(--surface-solid)] border border-[var(--border)] hover:border-[var(--border)] rounded-lg p-5 flex flex-col justify-between transition-all hover:shadow-lg "
          >
            <div>
              {/* Card Header: Category & Status */}
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2">
                  {getCategoryBadge(svc.category)}
                  <span className="text-[11px] text-[var(--muted)] font-mono">
                    {svc.host}
                  </span>
                </div>
                {getStatusBadge(svc.status)}
              </div>

              {/* Service Title */}
              <h3 className="text-base font-bold text-[var(--ink)] tracking-tight">
                {svc.name}
              </h3>

              {svc.details && (
                <p className="text-xs text-[var(--muted)] mt-1 line-clamp-2">
                  {svc.details}
                </p>
              )}

              {/* Endpoint Link */}
              <div className="mt-3 p-2 bg-[var(--page-bg)] border border-[var(--border)] rounded font-mono text-[11px] text-[var(--accent)] break-all select-all">
                {svc.endpoint}
              </div>
            </div>

            {/* Card Footer: Environment & Latency */}
            <div className="mt-4 pt-3 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--muted)]">
              <span className="truncate max-w-[170px]" title={svc.environment}>
                {svc.environment}
              </span>
              <div className="flex items-center space-x-1">
                <span className="text-[var(--muted)]">Latency:</span>
                <span
                  className={`font-semibold ${
                    svc.latency_ms && svc.latency_ms < 30
                      ? 'text-[var(--success)]'
                      : svc.latency_ms && svc.latency_ms < 80
                      ? 'text-[var(--warning)]'
                      : svc.latency_ms
                      ? 'text-[var(--danger)]'
                      : 'text-[var(--muted)]'
                  }`}
                >
                  {svc.latency_ms && svc.latency_ms > 0 ? `${svc.latency_ms}ms` : '—'}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {filteredServices.length === 0 && (
        <div className="text-center py-12 bg-[var(--surface-solid)] rounded-lg border border-[var(--border)] text-[var(--muted)] text-sm">
          No services match the current filter or search criteria.
        </div>
      )}
    </div>
  );
}
