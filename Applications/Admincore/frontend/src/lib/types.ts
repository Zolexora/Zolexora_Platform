export type SystemHealthStatus = 'ok' | 'degraded' | 'unhealthy';

export interface SystemHealthResponse {
  status: SystemHealthStatus;
  service: string;
  version: string;
  environment: string;
  timestamp: string;
}

export type DatabaseTargetStatus = 'healthy' | 'degraded' | 'unhealthy' | 'unconfigured';

export interface DatabaseTargetHealth {
  target: string;
  name?: string | null;
  provider?: string | null;
  status: DatabaseTargetStatus;
  latency_ms: number;
  details?: string | null;
  error?: string | null;
}

export interface DatabaseHealthReport {
  overall_status: 'healthy' | 'degraded' | 'unhealthy' | 'unconfigured';
  targets: Record<string, DatabaseTargetHealth>;
  timestamp: string;
}

export interface AdminAuditEvent {
  id: string;
  actor_id: string;
  action: string;
  resource: string;
  status_code: number;
  occurred_at: string;
}

export interface AdminAuditResponse {
  events: AdminAuditEvent[];
  total: number;
  page: number;
  limit: number;
}

export type AccountStatus = 'ACTIVE' | 'DRAINING' | 'DEGRADED' | 'DISCONNECTED' | 'QUOTA_THROTTLED';
export type ProviderType = 'firebase' | 'cloudflare' | 'supabase' | 'mongodb' | 'r2' | 'resend' | 'brevo' | 'sendgrid';

export interface DiscoveredAccount {
  id: string;
  provider: ProviderType;
  alias: string;
  project_id_or_account_id: string;
  status: AccountStatus;
  monthly_quota_total?: number | null;
  monthly_quota_used?: number | null;
  daily_quota_total?: number | null;
  daily_quota_used?: number | null;
  quota_percentage: number;
  latency_ms?: number | null;
  health_detail?: string | null;
  last_synced_at: string;
}

export interface AccountDiagnosticAlert {
  event: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  provider: string;
  connection_id: string;
  connection_alias: string;
  expected_secret: string;
  infisical_path: string;
  message: string;
  timestamp: string;
}

export interface AccountSyncResponse {
  status: 'success' | 'partial' | 'failed';
  discovered_count: number;
  active_count: number;
  throttled_count: number;
  degraded_count: number;
  disconnected_count: number;
  diagnostics: string[];
  timestamp: string;
}

export interface AccountsListResponse {
  accounts: DiscoveredAccount[];
  total_count: number;
  active_count: number;
  throttled_count: number;
  degraded_count: number;
  alerts: AccountDiagnosticAlert[];
}

export interface HotTableMetric {
  connection_id?: string | null;
  schema_name: string;
  table_name: string;
  row_count_estimate: number;
  total_bytes: number;
  total_size_pretty: string;
  scan_count?: number;
  inserted_rows?: number;
  stats_reset_at?: string | null;
  is_pinned?: boolean;
}

export interface StorageQuotaMetric {
  connection_id: string;
  service: string;
  project_or_cluster: string;
  reference_limit_bytes: number;
  used_bytes: number;
  used_pretty: string;
  usage_percentage: number;
  threshold_state: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'UNCONFIGURED' | 'UNREACHABLE';
  is_configured?: boolean;
  infisical_path?: string | null;
  tables?: HotTableMetric[] | null;
}

export interface CapacityTelemetryResponse {
  databases: StorageQuotaMetric[];
  overall_threshold_alert: boolean;
  hot_tables: HotTableMetric[];
  timestamp: string;
}

export interface ArchivePreviewRequest {
  database: string;
  target_capacity_percent?: number;
}

export interface ArchivePreviewResponse {
  database: string;
  current_usage_bytes: number;
  target_usage_bytes: number;
  estimated_row_equivalent: number;
  pinned_tables_not_subtracted: string[];
}

export interface ArchiveDateColumn {
  name: string;
  data_type: 'date' | 'timestamp' | 'timestamptz';
}

export interface ArchiveDateColumnsResponse {
  database: string;
  schema_name: string;
  table_name: string;
  columns: ArchiveDateColumn[];
}

export interface DateArchivePreviewResponse {
  database: string;
  schema_name: string;
  table_name: string;
  date_column: string;
  cutoff_date: string;
  table_bytes: number;
  estimated_table_rows: number | null;
  estimated_date_match_rows: number | null;
  estimated_archive_candidate_rows: number | null;
  estimated_archive_candidate_bytes: number | null;
  is_pinned: boolean;
  statistics_available: boolean;
}

export interface ArchiveExclusionsResponse {
  pinned_tables: string[];
}

export interface ArchiveTarget {
  id: string;
  name: string;
  key_ref: string;
}

export interface ArchiveTargetInput {
  name: string;
  key_ref: string;
}

export interface ArchiveTargetProbe {
  status: 'healthy' | 'degraded';
  detail: string;
  latency_ms?: number | null;
}

export type EmailProviderName = 'resend' | 'brevo' | 'sendgrid';

export interface ProviderQuotaMetric {
  provider: EmailProviderName;
  account_id: string;
  name: string;
  daily_limit: number;
  daily_used: number;
  remaining_today: number;
  usage_percentage: number;
  is_throttled: boolean;
}

export interface ProductQuotaMetric {
  product: string;
  daily_limit: number;
  daily_used: number;
  remaining_today: number;
  usage_percentage: number;
  is_throttled: boolean;
}

export interface EmailQuotasResponse {
  providers: ProviderQuotaMetric[];
  products: ProductQuotaMetric[];
  timestamp: string;
}

export interface EmailLogRecord {
  id: string;
  message_id: string;
  provider: string;
  account: string;
  product: string;
  recipient: string;
  recipient_count?: number;
  subject: string;
  status: 'queued' | 'sent' | 'delayed' | 'delivered' | 'bounced' | 'partially_delivered' | 'complained' | 'suppressed' | 'failed' | 'unknown';
  sent_at: string;
  bounce_reason?: string | null;
  outcome_note?: string | null;
  opened?: boolean;
  clicked?: boolean;
  delivered_count?: number;
  bounced_count?: number;
  complained_count?: number;
  suppressed_count?: number;
}

export interface EmailLogsResponse {
  logs: EmailLogRecord[];
  total: number;
  page: number;
  limit: number;
  source: 'mongodb_mirror' | 'local_retained';
  mirror_pending_count: number;
}

export interface EmailAlertRules {
  bounce_rate_thresholds: Record<string, number>;
  provider_usage_threshold_percent: number;
}

export interface EmailProductHealth {
  product: string;
  messages_sent: number;
  messages_failed: number;
  messages_unknown: number;
  delivered_recipients: number;
  bounced_recipients: number;
  complained_recipients: number;
  suppressed_recipients: number;
  delivery_rate_percent: number | null;
  bounce_rate_percent: number | null;
  delivered_messages: number;
  opened_messages: number;
  clicked_messages: number;
  open_rate_percent: number | null;
  click_rate_percent: number | null;
}

export interface EmailDeliveryHealthResponse {
  products: EmailProductHealth[];
  retained_log_count: number;
  source: 'mongodb_mirror' | 'local_retained';
  mirror_pending_count: number;
  timestamp: string;
}

export interface EmailSendRequest {
  product: string;
  to: string[];
  subject: string;
  html_content?: string;
  text_content?: string;
  sender_name?: string;
  sender_email?: string;
  metadata?: Record<string, unknown>;
}

export interface EmailSendResponse {
  success: boolean;
  message_id: string;
  provider_used: EmailProviderName | null;
  account_used: string;
  status: 'queued' | 'sent' | 'failed' | 'unknown';
  attempt_count: number;
  timestamp: string;
  detail?: string | null;
}

export interface FleetService {
  id: string;
  name: string;
  category: 'frontend' | 'backend' | 'database' | 'worker' | 'edge';
  environment: string;
  host: string;
  endpoint: string;
  status: 'operational' | 'degraded' | 'critical' | 'stopped' | 'unconfigured';
  latency_ms?: number | null;
  last_checked: string;
  details?: string | null;
}

export interface FleetResponse {
  services: FleetService[];
  total_count: number;
  operational_count: number;
  degraded_count: number;
  stopped_count: number;
  unconfigured_count: number;
  timestamp: string;
}

// -------------------------------------------------------------
// Provider metadata lives in Admincore storage; secret values are resolved from Infisical.
// -------------------------------------------------------------

export interface ConnectionField {
  name: string;
  label: string;
  required: boolean;
  placeholder: string; // example Infisical key name
}

export interface ProviderSpec {
  provider: ProviderType;
  label: string;
  category: 'database' | 'storage' | 'email' | 'edge';
  fields: ConnectionField[];
  hint: string;
}

export interface Connection {
  id: string;
  provider: ProviderType;
  name: string;
  status: 'ACTIVE' | 'DRAINING';
  keys: Record<string, string>; // field -> Infisical key name (values never leave Infisical)
  error?: string | null; // e.g. a named key is missing in Infisical
}

export interface ConnectionInput {
  provider: ProviderType;
  name: string;
  keys: Record<string, string>;
}

export interface ProbeResult {
  status: 'healthy' | 'degraded';
  latency_ms?: number | null;
  detail: string;
}
