export type WorkspaceType = 'SERVICE_PROVIDER' | 'SERVICE_RECIPIENT';

export interface Organisation {
  id: string;
  name: string;
  organisation_type: string;
  workspace_type: WorkspaceType;
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  zolexora_org_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthMeResponse {
  user_id: string;
  email: string | null;
  full_name?: string | null;
  zolexora_id?: string | null;
  phone_number?: string | null;
  member_kind?: 'person' | 'employee' | string | null;
  organisation_id: string | null;
  role_code: string | null;
  permissions?: string[];
  is_creator: boolean;
  is_commander: boolean;
  zolexora_org_id?: string | null;
  org_name?: string | null;
  business_kind?: string | null;
  is_platform_admin?: boolean;
  is_business_session?: boolean;
  mfa_setup_required?: boolean;
  verification?: Record<string, string>;
  workspace_type?: WorkspaceType | null;
}

export interface AuthBootstrapResponse {
  me: AuthMeResponse;
  organisation: Organisation | null;
  effective_permissions: import('./roles').EffectivePermissionsResponse | null;
  runtime: import('./runtime').RuntimeConfiguration | null;
}

export interface OrganisationMember {
  id: string;
  organisation_id: string;
  user_id: string;
  role_code: string;
  role_name: string;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  created_at: string;
}

export interface InviteMemberRequest {
  email: string;
  role_code: 'ADMIN' | 'DISPATCHER' | 'DRIVER' | 'VIEWER';
}

export interface Customer {
  id: string;
  organisation_id: string;
  zolexora_id?: string;
  client_code?: string;
  name: string;
  contact_person?: string;
  email?: string;
  phone?: string;
  billing_address?: string;
  gstin?: string;
  pan?: string;
  payment_terms_days: number;
  credit_limit: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ONBOARDING' | 'SUSPENDED';
  is_zolexora_user?: boolean;
  zolexora_org_id?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface CustomerCreate {
  zolexora_id?: string;
  name: string;
  contact_person?: string;
  email?: string;
  phone?: string;
  billing_address?: string;
  gstin?: string;
  pan?: string;
  payment_terms_days?: number;
  credit_limit?: string;
  is_zolexora_user?: boolean;
  zolexora_org_id?: string;
  notes?: string;
}

export interface CustomerBulkItemError {
  row: number;
  name?: string;
  error: string;
}

export interface CustomerBulkCreateResponse {
  created_count: number;
  failed_count: number;
  created: Customer[];
  errors: CustomerBulkItemError[];
}

export interface Vendor {
  id: string;
  organisation_id: string;
  zolexora_id?: string;
  vendor_code?: string;
  name: string;
  vendor_type: 'FLEET_SUPPLIER' | 'DCO' | 'EMI_DRIVER' | 'WORKSHOP' | 'FUEL_PARTNER' | 'BROKER' | 'OTHER';
  contact_person?: string;
  email?: string;
  phone?: string;
  address?: string;
  gstin?: string;
  pan?: string;
  bank_account_name?: string;
  bank_account_number?: string;
  bank_ifsc?: string;
  bank_name?: string;
  status: 'ACTIVE' | 'INACTIVE';
  created_at: string;
  updated_at: string;
}

export interface VendorCreate {
  zolexora_id?: string;
  name: string;
  vendor_type: 'FLEET_SUPPLIER' | 'DCO' | 'EMI_DRIVER' | 'WORKSHOP' | 'FUEL_PARTNER' | 'BROKER' | 'OTHER';
  contact_person?: string;
  email?: string;
  phone?: string;
  address?: string;
  gstin?: string;
  pan?: string;
  bank_account_name?: string;
  bank_account_number?: string;
  bank_ifsc?: string;
  bank_name?: string;
}

export interface VendorBulkItemError {
  row: number;
  name?: string;
  error: string;
}

export interface VendorBulkCreateResponse {
  created_count: number;
  failed_count: number;
  created: Vendor[];
  errors: VendorBulkItemError[];
}

export interface VendorAuditHistoryEntry {
  id: string;
  actor_user_id?: string | null;
  action: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Driver {
  id: string;
  organisation_id: string;
  zolexora_id?: string;
  driver_code?: string;
  vendor_id?: string;
  vendor_code?: string;
  vendor_zolexora_id?: string;
  vendor_name?: string;
  vendor_pan?: string;
  full_name: string;
  phone: string;
  alternate_phone?: string;
  email?: string;
  license_number?: string;
  license_type: string;
  license_expiry?: string;
  badge_number?: string;
  aadhaar_last4?: string;
  pan?: string;
  driver_type: 'PERMANENT' | 'CONTRACT' | 'MARKET';
  status: 'AVAILABLE' | 'ON_DUTY' | 'ON_LEAVE' | 'INACTIVE';
  avatar_url?: string;
  documents: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface DriverAuditHistoryEntry {
  id: string;
  actor_user_id?: string | null;
  action: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface DriverCreate {
  zolexora_id?: string;
  vendor_id?: string;
  vendor_code?: string;
  vendor_zolexora_id?: string;
  full_name: string;
  phone: string;
  alternate_phone?: string;
  email?: string;
  license_number?: string;
  license_type?: string;
  license_expiry?: string;
  badge_number?: string;
  aadhaar_last4?: string;
  pan?: string;
  driver_type?: 'PERMANENT' | 'CONTRACT' | 'MARKET';
}

export interface DriverBulkItemError {
  row: number;
  full_name?: string;
  error: string;
}

export interface DriverBulkCreateResponse {
  created_count: number;
  failed_count: number;
  created: Driver[];
  errors: DriverBulkItemError[];
}

export type VehicleBodyType =
  | 'SEDAN'
  | 'HATCHBACK'
  | 'SUV'
  | 'TEMPO_TRAVELLER'
  | 'MINI_BUS'
  | 'BUS'
  | 'AUTO_RICKSHAW'
  | 'EV_CAB'
  | 'TRUCK'
  | 'TRAILER'
  | 'CONTAINER'
  | 'TANKER'
  | 'TIPPER'
  | 'TEMPO'
  | 'PICKUP'
  | 'OTHER';

export interface Vehicle {
  id: string;
  organisation_id: string;
  vendor_id: string;
  operating_unit_id?: string;
  operating_unit_name?: string;
  operating_unit_code?: string;
  operating_unit_label?: string;
  in_scope?: boolean;
  vendor_code?: string;
  vendor_zolexora_id?: string;
  vendor_name?: string;
  vendor_pan?: string;
  registration_number: string;
  vehicle_type: VehicleBodyType;
  ownership_type: 'OWNED' | 'LEASED' | 'EMI' | 'ATTACHED';
  make?: string;
  model?: string;
  year?: number;
  fuel_type: 'DIESEL' | 'CNG' | 'ELECTRIC' | 'PETROL';
  payload_capacity_kg?: string;
  volume_cft?: string;
  odometer_km: string;
  fastag_id?: string;
  gps_device_id?: string;
  rc_number?: string;
  rc_expiry?: string;
  fitness_expiry?: string;
  permit_expiry?: string;
  insurance_expiry?: string;
  puc_expiry?: string;
  status: 'AVAILABLE' | 'ON_DUTY' | 'MAINTENANCE' | 'DECOMMISSIONED';
  documents: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface VehicleTransferRequest {
  id: string;
  organisation_id: string;
  vehicle_id: string;
  vehicle_registration?: string;
  vehicle_type?: string;
  from_operating_unit_id?: string;
  from_operating_unit_name?: string;
  from_operating_unit_code?: string;
  from_operating_unit_label?: string;
  to_operating_unit_id: string;
  to_operating_unit_name?: string;
  to_operating_unit_code?: string;
  to_operating_unit_label?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requested_by_user_id?: string;
  requested_by_name?: string;
  reason?: string;
  reviewed_by_user_id?: string;
  reviewed_by_name?: string;
  review_note?: string;
  reviewed_at?: string;
  can_approve: boolean;
  can_cancel: boolean;
  created_at: string;
  updated_at: string;
}

export interface VehicleCreate {
  vendor_id: string;
  operating_unit_id?: string;
  vendor_code?: string;
  vendor_zolexora_id?: string;
  registration_number: string;
  vehicle_type: VehicleBodyType;
  ownership_type?: 'OWNED' | 'LEASED' | 'EMI' | 'ATTACHED';
  make?: string;
  model?: string;
  year?: number;
  fuel_type?: 'DIESEL' | 'CNG' | 'ELECTRIC' | 'PETROL';
  payload_capacity_kg?: string;
  volume_cft?: string;
  odometer_km?: string;
  fastag_id?: string;
  gps_device_id?: string;
  rc_number?: string;
}

// -------------------------------------------------------------
// Phase 4: Core Operational Engine Types
// -------------------------------------------------------------

export type BookingType = string;

export interface ServiceCustomField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'date' | 'time' | 'boolean';
  required: boolean;
  field_mode?: 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';
  allowed: string[];
  not_allowed: string[];
}

export type ServiceRateCardRole = 'NONE' | 'DECIDING_FACTOR' | 'VALUE_STORING';

export interface TripCompletionFieldDefinition {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'date' | 'time' | 'boolean';
  allowed: string[];
  not_allowed: string[];
}

export interface ServiceCustomField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'date' | 'time' | 'boolean';
  required: boolean;
  field_mode?: 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';
  rate_card_role?: 'NONE' | 'DECIDING_FACTOR' | 'VALUE_STORING' | 'CALCULATE_VALUE';
  use_in_export?: boolean;
  allowed: string[];
  not_allowed: string[];
}

export interface OrganisationService {
  id: string;
  organisation_id: string;
  operating_unit_id?: string | null;
  client_id?: string | null;
  name: string;
  code: string;
  service_category: BookingServiceType;
  passenger_export_mode: 'MERGED' | 'SEPARATE_ROWS';
  export_required_columns: string[];
  export_excluded_columns: string[];
  description?: string | null;
  standard_fields: Record<string, 'REQUIRED' | 'OPTIONAL' | 'HIDDEN'>;
  rate_card_roles?: Record<string, ServiceRateCardRole>;
  custom_fields: ServiceCustomField[];
  completion_fields: TripCompletionFieldDefinition[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrganisationServiceCreate {
  name: string;
  service_category: BookingServiceType;
  passenger_export_mode?: 'MERGED' | 'SEPARATE_ROWS';
  export_required_columns?: string[];
  export_excluded_columns?: string[];
  description?: string;
  operating_unit_id: string;
  client_id?: string | null;
  standard_fields?: Record<string, 'REQUIRED' | 'OPTIONAL' | 'HIDDEN'>;
  rate_card_roles?: Record<string, ServiceRateCardRole>;
  custom_fields?: ServiceCustomField[];
  completion_fields?: TripCompletionFieldDefinition[];
  is_active?: boolean;
}

export interface BookingExportTemplate {
  id: string;
  organisation_id: string;
  service_id: string;
  service_name: string;
  service_code: string;
  service_category: BookingServiceType;
  template_type: 'MIS' | 'EDIT';
  array_row_modes: Record<string, 'MERGED' | 'SEPARATE_ROWS'>;
  column_headers: Record<string, string>;
  name: string;
  included_columns: string[];
  created_at: string;
  updated_at: string;
}

export type BookingServiceType = 'PASSENGER' | 'CARGO';

export type BookingRequestStatus = 'DRAFT' | 'REQUESTED' | 'CONFIRMED' | 'CANCELLED';

export type BookingOperationalStatus = 'DRAFT' | 'REQUESTED' | 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'TEMPLATE';

export type DutyLifecycleStatus =
  | 'UNASSIGNED'
  | 'ASSIGNED'
  | 'ALLOCATED'
  | 'DRIVER_ACCEPTANCE_PENDING'
  | 'ACCEPTED'
  | 'DISPATCHED'
  | 'STARTED'
  | 'ARRIVED_PICKUP'
  | 'IN_TRANSIT'
  | 'ARRIVED_DROP'
  | 'DUTY_COMPLETED'
  | 'CANCELLED';

export type TripLifecycleStatus = 'NOT_STARTED' | 'IN_TRANSIT' | 'TRIP_COMPLETED' | 'CANCELLED';

export interface BookingAuditEntry {
  event: string;
  at: string;
  user_id?: string | null;
}

export interface BookingPassengerEntry {
  name: string;
  gender?: string;
  phone?: string;
  email?: string;
  employee_id?: string;
  boarding_pin?: string;
  pickup_address?: string;
  pickup_lat?: number | string;
  pickup_lng?: number | string;
  drop_address?: string;
  drop_lat?: number | string;
  drop_lng?: number | string;
  actual_pickup_time?: string;
  actual_drop_time?: string;
  start_odometer?: number | string;
  end_odometer?: number | string;
}

export interface BookingCargoItem {
  material: string;
  weight_kg?: number | string;
  quantity?: number | string;
  notes?: string;
  pickup_address?: string;
  pickup_lat?: number | string;
  pickup_lng?: number | string;
  drop_address?: string;
  drop_lat?: number | string;
  drop_lng?: number | string;
  actual_pickup_time?: string;
  actual_drop_time?: string;
  start_odometer?: number | string;
  end_odometer?: number | string;
}

export interface BookingStop {
  seq: number;
  stop_type: 'PICKUP' | 'DROP';
  address: string;
  lat?: number | null;
  lng?: number | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  employee_id?: string | null;
  boarding_pin?: string | null;
  status?: string;
  arrived_at?: string | null;
  boarded_at?: string | null;
  dropped_at?: string | null;
  delivered_at?: string | null;
  pod_url?: string | null;
  notes?: string | null;
}

export interface BookingVehicleRequirements {
  vehicle_type?: string;
  min_capacity?: number | string;
  ac_required?: boolean;
  body_type?: string;
  vehicle_registration_number?: string;
  vehicle_owner?: string;
  notes?: string;
}

export interface BookingDriverRequirements {
  license_class?: string;
  language?: string;
  uniform_required?: boolean;
  badge_required?: boolean;
  notes?: string;
}

export interface BookingRouteInfo {
  route_code?: string;
  start_odometer?: number | string;
  end_odometer?: number | string;
  passengers?: BookingPassengerEntry[];
  cargo_items?: BookingCargoItem[];
  count?: number;
  material?: string;
  weight_kg?: number | string;
  [key: string]: any;
}

export interface Booking {
  id: string;
  booking_number: string;
  service_provider_id: string;
  customer_id: string;
  operating_unit_id?: string | null;
  rate_card_version_id?: string | null;
  schema_name?: string;
  custom_fields?: Record<string, any>;
  booking_type: BookingType;
  service_type: BookingServiceType;
  duty_start_time: string;
  duty_end_time?: string;
  route_info: BookingRouteInfo;
  vehicle_requirements: BookingVehicleRequirements & Record<string, any>;
  driver_requirements: BookingDriverRequirements & Record<string, any>;
  operational_instructions?: string;
  boarding_pin?: string | null;
  eway_bill_number?: string | null;
  eway_bill_valid_until?: string | null;
  stops?: BookingStop[];
  escort_required?: boolean;
  escort_guard_name?: string | null;
  safe_drop_confirmed_at?: string | null;
  status: BookingOperationalStatus;
  source: string;
  audit_timestamps: BookingAuditEntry[];
  is_template?: boolean;
  active?: boolean;
  default_driver_id?: string | null;
  default_vehicle_id?: string | null;
  parent_booking_id?: string | null;
}

export interface BookingCreate {
  customer_id: string;
  operating_unit_id?: string | null;
  rate_card_version_id?: string;
  schema_name?: string;
  custom_fields?: Record<string, any>;
  booking_type?: BookingType;
  service_type?: BookingServiceType;
  duty_start_time?: string;
  duty_end_time?: string;
  route_info: BookingRouteInfo;
  vehicle_requirements?: BookingVehicleRequirements & Record<string, any>;
  driver_requirements?: BookingDriverRequirements & Record<string, any>;
  stops?: BookingStop[];
  operational_instructions?: string;
  eway_bill_number?: string;
  eway_bill_valid_until?: string;
  escort_required?: boolean;
  escort_guard_name?: string;
  boarding_pin?: string;
  status?: BookingOperationalStatus;
}

export interface BookingBulkRow {
  customer_id?: string;
  client_code?: string;
  client_zolexora_id?: string;
  rate_card_version_id?: string;
  booking_type?: BookingType;
  service_type?: BookingServiceType;
  pickup_address?: string;
  drop_address?: string;
  duty_start_time?: string;
  duty_end_time?: string;
  passenger_name?: string;
  passenger_phone?: string;
  passenger_count?: number;
  cargo_material?: string;
  cargo_weight_kg?: number;
  eway_bill_number?: string;
  eway_bill_valid_until?: string;
  escort_required?: boolean;
  escort_guard_name?: string;
  boarding_pin?: string;
  operational_instructions?: string;
  route_info?: Record<string, any>;
  vehicle_requirements?: Record<string, any>;
  driver_requirements?: Record<string, any>;
  stops?: BookingStop[];
  custom_fields?: Record<string, any>;
  [key: string]: any;
}

export interface BookingBulkItemError {
  row: number;
  reference?: string;
  error: string;
}

export interface BookingBulkCreateResponse {
  created_count: number;
  failed_count: number;
  created: Booking[];
  errors: BookingBulkItemError[];
}

export interface DutyBookingSummary {
  id: string;
  customer_id?: string | null;
  operating_unit_id?: string | null;
  operating_unit_name?: string | null;
  booking_number: string;
  booking_type?: string;
  service_type?: string;
  customer_name?: string;
  customer_zolexora_id?: string;
  customer_phone?: string;
  passenger_name?: string;
  passenger_phone?: string;
  passenger_count?: number;
  shift_label?: string;
  pickup_address: string;
  drop_address: string;
  duty_start_time?: string | null;
  duty_end_time?: string | null;
  route_info?: BookingRouteInfo;
  vehicle_requirements?: BookingVehicleRequirements & Record<string, any>;
  driver_requirements?: BookingDriverRequirements & Record<string, any>;
  cargo_description?: string;
  cargo_weight_kg?: number;
  special_instructions?: string;
  eway_bill_number?: string;
  eway_bill_valid_until?: string | null;
  stops?: BookingStop[];
  boarding_pin?: string;
  escort_required?: boolean;
  escort_guard_name?: string;
  safe_drop_confirmed_at?: string | null;
  schema_name?: string;
  custom_fields?: Record<string, any>;
}

export interface DutyVehicleSummary {
  id: string;
  registration_number: string;
  make?: string;
  model?: string;
  fuel_type?: string;
  odometer_km?: number;
  vendor_id?: string;
  vendor_zolexora_id?: string;
}

export interface DutyDriverSummary {
  id: string;
  full_name: string;
  phone: string;
  vendor_id?: string;
  zolexora_id?: string;
}

export interface DutyTripSummary {
  id: string;
  trip_number: string;
  status: string;
  start_odometer: number;
  end_odometer?: number;
  total_distance_km?: number;
  start_timestamp?: string;
  end_timestamp?: string;
  share_token?: string;
  completion_data?: Record<string, unknown>;
  completion_fields?: TripCompletionFieldDefinition[];
}

export interface Duty {
  id: string;
  duty_number: string;
  organisation_id: string;
  booking_id: string;
  driver_id?: string;
  driver_zolexora_id?: string;
  vehicle_id?: string;
  supervisor_id?: string;
  supervisor_name?: string;
  supervisor_phone?: string;
  scheduled_start_time: string;
  scheduled_end_time: string;
  actual_start_time?: string;
  actual_end_time?: string;
  status: DutyLifecycleStatus;
  notes?: string;
  dispatched_at?: string;
  dispatched_by_user_id?: string;
  booking?: DutyBookingSummary;
  vehicle?: DutyVehicleSummary;
  driver?: DutyDriverSummary;
  trip?: DutyTripSummary;
  created_at: string;
  updated_at: string;
}

export interface DutyCreate {
  booking_id: string;
  scheduled_start_time: string;
  scheduled_end_time: string;
  driver_id?: string;
  driver_zolexora_id?: string;
  vehicle_id: string;
  supervisor_id?: string;
  supervisor_name?: string;
  supervisor_phone?: string;
  notes?: string;
}

export interface OperatingUnitMember {
  id: string;
  organisation_id: string;
  operating_unit_id: string;
  member_id: string;
  user_id?: string | null;
  zolexora_id?: string | null;
  member_name?: string | null;
  member_email?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DutyAssignRequest {
  driver_id?: string;
  driver_zolexora_id?: string;
  vehicle_id: string;
  supervisor_id?: string;
  supervisor_name?: string;
  supervisor_phone?: string;
}

export interface VehicleDriverAssignment {
  id: string;
  organisation_id: string;
  vehicle_id: string;
  driver_id: string;
  assigned_at: string;
  unassigned_at?: string | null;
  assigned_by_user_id?: string | null;
  notes?: string | null;
  is_active: boolean;
  vehicle_registration?: string | null;
  vehicle_type?: string | null;
  driver_name?: string | null;
  driver_phone?: string | null;
  driver_zolexora_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TripStartRequest {
  start_odometer: number | string;
  start_location?: Record<string, any>;
}

export interface TripCompleteRequest {
  end_odometer: number | string;
  end_location?: Record<string, any>;
  toll_amount?: number | string;
  fuel_amount?: number | string;
  parking_amount?: number | string;
  waiting_minutes?: number;
  pod_attachment_url?: string;
  pod_notes?: string;
  notes?: string;
  completion_data?: Record<string, unknown>;
}

export interface Trip {
  id: string;
  trip_number: string;
  organisation_id: string;
  duty_id: string;
  driver_id: string;
  vehicle_id: string;
  start_odometer: string;
  end_odometer?: string;
  total_distance_km?: string;
  start_timestamp?: string;
  end_timestamp?: string;
  start_location: Record<string, any>;
  end_location: Record<string, any>;
  toll_amount: string;
  fuel_amount: string;
  parking_amount: string;
  waiting_minutes: number;
  status: TripLifecycleStatus;
  pod_attachment_url?: string;
  pod_notes?: string;
  operational_receipts: Array<Record<string, any>>;
  notes?: string;
  completion_data: Record<string, unknown>;
  completion_fields: TripCompletionFieldDefinition[];
  created_at: string;
  updated_at: string;
}

export interface TripEvent {
  id: string;
  trip_id: string;
  event_type: string;
  timestamp: string;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
}

export interface DispatchBoardItem {
  id: string;
  duty_number: string;
  booking_id: string;
  booking_number?: string;
  customer_name?: string;
  driver_id?: string;
  driver_zolexora_id?: string;
  driver_name?: string;
  driver_phone?: string;
  vehicle_id?: string;
  vehicle_registration?: string;
  vehicle_type?: string;
  pickup_address?: string;
  drop_address?: string;
  scheduled_start_time: string;
  scheduled_end_time: string;
  actual_start_time?: string;
  notes?: string;
  status: DutyLifecycleStatus;
  // People-transport fields
  booking_type?: string | null;
  service_type?: string | null;
  passenger_name?: string | null;
  passenger_count?: number | null;
  shift_label?: string | null;
  escort_required?: boolean | null;
  safe_drop_confirmed_at?: string | null;
  // Enriched booking summary (from enrich_duties)
  booking?: DutyBookingSummary;
}


export * from './roles';
