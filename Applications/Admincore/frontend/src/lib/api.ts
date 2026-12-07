import type {
  SystemHealthResponse,
  DatabaseHealthReport,
  AdminAuditResponse,
  AccountsListResponse,
  AccountSyncResponse,
  DiscoveredAccount,
  AccountStatus,
  CapacityTelemetryResponse,
  ArchivePreviewResponse,
  ArchiveDateColumnsResponse,
  DateArchivePreviewResponse,
  ArchiveExclusionsResponse,
  ArchiveTarget,
  ArchiveTargetInput,
  ArchiveTargetProbe,
  EmailDeliveryHealthResponse,
  EmailAlertRules,
  EmailQuotasResponse,
  EmailLogsResponse,
  EmailSendRequest,
  EmailSendResponse,
  FleetService,
  FleetResponse,
  Connection,
  ConnectionInput,
  ProbeResult,
  ProviderSpec,
} from './types';
import { SESSION_EXPIRED_EVENT, SESSION_STORAGE_KEY } from '@zolexora/auth-client';

// Browser: same origin, through the nginx gateway (/api -> backend). Set NEXT_PUBLIC_API_URL only for `next dev`.
const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? '';

/** Bearer token of the signed-in Admincore administrator (stored by @zolexora/auth-client). */
function authHeader(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const token = JSON.parse(window.localStorage.getItem(SESSION_STORAGE_KEY) || 'null')?.token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/**
 * Generic JSON fetch wrapper with timeout and error handling.
 */
export async function fetchJson<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...authHeader(),
        ...(options?.headers || {}),
      },
      cache: 'no-store',
      signal: options?.signal || AbortSignal.timeout(10000),
    });

    if (res.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)); // back to the login form
    }
    if (!res.ok) {
      const errorText = await res.text();
      let detail = errorText;
      try {
        const parsed = JSON.parse(errorText).detail;
        detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
      } catch {
        // Non-JSON error bodies are shown as raw text below.
      }
      throw new Error(detail || `API error ${res.status} on ${endpoint}`);
    }

    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  } catch (error) {
    console.warn(`[Admincore API] Request to ${endpoint} failed:`, error);
    throw error;
  }
}

// -------------------------------------------------------------
// Health Probes & Telemetry
// -------------------------------------------------------------

export async function fetchSystemHealth(): Promise<SystemHealthResponse> {
  try {
    return await fetchJson<SystemHealthResponse>('/api/health');
  } catch {
    return {
      status: 'degraded',
      service: 'admincore-backend',
      version: '1.0.0',
      environment: 'development (offline)',
      timestamp: new Date().toISOString(),
    };
  }
}

export async function fetchDatabaseHealth(): Promise<DatabaseHealthReport> {
  try {
    return await fetchJson<DatabaseHealthReport>('/api/health/databases');
  } catch {
    return {
      overall_status: 'degraded',
      targets: {},
      timestamp: new Date().toISOString(),
    };
  }
}

export async function fetchAdminAudit(params: { page?: number; limit?: number } = {}): Promise<AdminAuditResponse> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.limit) query.set('limit', String(params.limit));
  return fetchJson<AdminAuditResponse>(`/api/audit/events${query.size ? `?${query}` : ''}`);
}

// -------------------------------------------------------------
// Accounts & Infisical Sync
// -------------------------------------------------------------

export async function fetchAccounts(): Promise<AccountsListResponse> {
  return fetchJson<AccountsListResponse>('/api/accounts');
}

export async function syncAccounts(): Promise<AccountSyncResponse> {
  return await fetchJson<AccountSyncResponse>('/api/accounts/sync', {
    method: 'POST',
  });
}

export async function updateAccountStatus(accountId: string, status: AccountStatus): Promise<DiscoveredAccount> {
  return await fetchJson<DiscoveredAccount>(`/api/accounts/${accountId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
}

// -------------------------------------------------------------
// Storage & Capacity Telemetry
// -------------------------------------------------------------

export async function fetchCapacityTelemetry(): Promise<CapacityTelemetryResponse> {
  return fetchJson<CapacityTelemetryResponse>('/api/telemetry/capacity');
}

export async function previewArchive(database: string, targetCapacityPercent = 40): Promise<ArchivePreviewResponse> {
  return await fetchJson<ArchivePreviewResponse>('/api/telemetry/archive/preview', {
    method: 'POST',
    body: JSON.stringify({
      database,
      target_capacity_percent: targetCapacityPercent,
    }),
  });
}

export async function fetchArchiveDateColumns(
  database: string, schemaName: string, tableName: string,
): Promise<ArchiveDateColumnsResponse> {
  return fetchJson<ArchiveDateColumnsResponse>('/api/telemetry/archive/date-columns', {
    method: 'POST',
    body: JSON.stringify({ database, schema_name: schemaName, table_name: tableName }),
  });
}

export async function previewArchiveByDate(
  database: string, schemaName: string, tableName: string, dateColumn: string, cutoffDate: string,
): Promise<DateArchivePreviewResponse> {
  return fetchJson<DateArchivePreviewResponse>('/api/telemetry/archive/date-preview', {
    method: 'POST',
    body: JSON.stringify({
      database,
      schema_name: schemaName,
      table_name: tableName,
      date_column: dateColumn,
      cutoff_date: cutoffDate,
    }),
  });
}

export async function fetchArchiveExclusions(): Promise<ArchiveExclusionsResponse> {
  return fetchJson<ArchiveExclusionsResponse>('/api/telemetry/archive/exclusions');
}

export async function toggleArchiveExclusion(tableName: string, pinned: boolean): Promise<ArchiveExclusionsResponse> {
  return await fetchJson<ArchiveExclusionsResponse>('/api/telemetry/archive/exclusions/toggle', {
    method: 'POST',
    body: JSON.stringify({
      table_name: tableName,
      pinned,
    }),
  });
}

export const fetchArchiveTargets = () =>
  fetchJson<ArchiveTarget[]>('/api/telemetry/archive/targets');

export const testArchiveTarget = (input: ArchiveTargetInput) =>
  fetchJson<ArchiveTargetProbe>('/api/telemetry/archive/targets/test', {
    method: 'POST', body: JSON.stringify(input),
  });

export const createArchiveTarget = (input: ArchiveTargetInput) =>
  fetchJson<ArchiveTarget>('/api/telemetry/archive/targets', {
    method: 'POST', body: JSON.stringify(input),
  });

export const deleteArchiveTarget = (id: string) =>
  fetchJson<void>(`/api/telemetry/archive/targets/${id}`, { method: 'DELETE' });

// -------------------------------------------------------------
// Email Operations & Quotas
// -------------------------------------------------------------

export async function fetchEmailQuotas(): Promise<EmailQuotasResponse> {
  return fetchJson<EmailQuotasResponse>('/api/email/quotas');
}

export async function fetchEmailDeliveryHealth(): Promise<EmailDeliveryHealthResponse> {
  return fetchJson<EmailDeliveryHealthResponse>('/api/email/delivery-health');
}

export async function fetchEmailAlertRules(): Promise<EmailAlertRules> {
  return fetchJson<EmailAlertRules>('/api/email/alert-rules');
}

export async function updateEmailAlertRules(rules: EmailAlertRules): Promise<EmailAlertRules> {
  return fetchJson<EmailAlertRules>('/api/email/alert-rules', {
    method: 'PUT',
    body: JSON.stringify(rules),
  });
}

export async function fetchEmailLogs(params?: {
  product?: string;
  provider?: string;
  status?: string;
  search?: string;
  from_date?: string;
  to_date?: string;
  page?: number;
  limit?: number;
}): Promise<EmailLogsResponse> {
  const query = new URLSearchParams();
  if (params?.product) query.append('product', params.product);
  if (params?.provider) query.append('provider', params.provider);
  if (params?.status) query.append('status', params.status);
  if (params?.search) query.append('search', params.search);
  if (params?.from_date) query.append('from_date', params.from_date);
  if (params?.to_date) query.append('to_date', params.to_date);
  if (params?.page) query.append('page', params.page.toString());
  if (params?.limit) query.append('limit', params.limit.toString());

  const queryString = query.toString() ? `?${query.toString()}` : '';

  return fetchJson<EmailLogsResponse>(`/api/email/logs${queryString}`);
}

export async function sendTestEmail(request: EmailSendRequest): Promise<EmailSendResponse> {
  return await fetchJson<EmailSendResponse>('/api/email/send', {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

// -------------------------------------------------------------
// Fleet Overview (Live Telemetry from Control Plane)
// -------------------------------------------------------------

export async function fetchFleetOverview(): Promise<FleetService[]> {
  const res = await fetchJson<FleetResponse>('/api/telemetry/fleet');
  return res.services;
}

// -------------------------------------------------------------
// Connections
// -------------------------------------------------------------

export const fetchProviders = () => fetchJson<ProviderSpec[]>('/api/connections/providers');

export const fetchConnections = () => fetchJson<Connection[]>('/api/connections');

export const testConnection = (input: ConnectionInput) =>
  fetchJson<ProbeResult>('/api/connections/test', { method: 'POST', body: JSON.stringify(input) });

export const createConnection = (input: ConnectionInput) =>
  fetchJson<Connection>('/api/connections', { method: 'POST', body: JSON.stringify(input) });

export const deleteConnection = (id: string) =>
  fetchJson<void>(`/api/connections/${id}`, { method: 'DELETE' });
