# Zolexora Fleetcores — PostgreSQL Database Schema Reference

> **Database:** `public` schema in the Zolexora Fleetcores PostgreSQL database  
> **Total Tables:** **78** (verified live against PostgreSQL)  
> **Multi-Tenancy:** PostgreSQL Row-Level Security (`RLS`) scoped by `organisation_id` on tenant-owned tables

---

## 1. End-to-End Core Lifecycle

```text
booking_field_schemas (ORG_SELF + PARTNER_CLIENT rules)
        │
        ▼
booking_requests (Intake / Draft / Quote)
        │  approved / converted
        ▼
bookings (Confirmed Order + custom_fields snapshot)
        │  scheduled
        ▼
duties + duty_assignments (Driver & Vehicle allocation)
        │  dispatched / started
        ▼
trips + trip_events (Odometer, GPS milestones, POD, tolls/fuel)
        │  completed
        ▼
financial_snapshots (+ lines) ──► billing_records ──► invoices (+ lines, tax_lines) ──► payments (+ allocations)
                                                 └──► payables (+ lines) ──► settlements / vendor_settlement_statements
```

---

## 2. Table Inventory by Domain (78 Tables)

### A. Identity, Organisations & RBAC (14 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 1 | `organisations` | 8 | 66 | `True / False` | Root tenant workspaces (`name`, `organisation_type`, `workspace_type`, `zolexora_org_id` handle). | — |
| 2 | `organisation_members` | 8 | 0 | `True / True` | Links users (`user_id`) to an `organisation_id` with `status`, `is_creator`, `is_commander`. | `organisation_id → organisations.id` |
| 3 | `organisation_invitations` | 9 | 0 | `True / True` | Pending email invitations (`email`, `token`, `expires_at`, `status`) to join an org. | `organisation_id → organisations.id` |
| 4 | `organisation_services` | 9 | 1 | `True / False` | Services offered/enabled per org (`name`, `code`, `service_category`, `is_active`). | `organisation_id → organisations.id` |
| 5 | `profiles` | 6 | 118 | `False / False` | User profile metadata (`full_name`, `phone`, `avatar_url`) keyed by user UUID. | — |
| 6 | `platform_admins` | 6 | 0 | `False / False` | Global platform super-admins (`user_id`, `email`, `status`). | — |
| 7 | `platform_role_templates` | 8 | 5 | `False / False` | Built-in platform-wide role templates (`code`, `name`, `version`, `is_active`). | — |
| 8 | `platform_role_template_permissions` | 5 | 50 | `False / False` | Module/page/action permissions belonging to each `platform_role_templates` row. | `template_id → platform_role_templates.id` |
| 9 | `organisation_roles` | 11 | 0 | `True / True` | Org-specific custom or template-derived roles (`name`, `source`, `current_version`). | `organisation_id → organisations.id`, `platform_template_id → platform_role_templates.id` |
| 10 | `organisation_role_versions` | 6 | 2 | `False / False` | Immutable version history (`version_number`, `change_note`) for org roles. | `role_id → organisation_roles.id` |
| 11 | `organisation_role_permissions` | 5 | 4 | `False / False` | Granular `module_code`, `page_code`, `action_code` permissions per role version. | `version_id → organisation_role_versions.id` |
| 12 | `role_assignments` | 9 | 0 | `True / True` | Assigns an `organisation_roles` + version to an `organisation_members` row. | `member_id → organisation_members.id`, `role_id → organisation_roles.id`, `role_version_id → organisation_role_versions.id`, `organisation_id → organisations.id` |
| 13 | `user_permission_overrides` | 11 | 0 | `True / True` | Per-member explicit allow/deny permission overrides (`override_type`, `reason`). | `member_id → organisation_members.id`, `organisation_id → organisations.id` |
| 14 | `device_tokens` | 6 | 0 | `False / False` | Push notification device tokens (`user_id`, `platform`, `token`) for mobile/web. | — |

---

### B. Partners: Clients, Locations & Operating Units (7 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 15 | `clients` | 18 | 0 | `True / True` | B2B clients/customers (`name`, `client_code`, `gstin`, `pan`, `payment_terms_days`, `credit_limit`, `is_zolexora_user`, `zolexora_org_id`). | `organisation_id → organisations.id` |
| 16 | `customers` | 15 | 0 | `True / True` | Legacy/parallel customer directory (`name`, `gstin`, `pan`, `billing_address`, `credit_limit`). | `organisation_id → organisations.id` |
| 17 | `operating_units` | 7 | 0 | `True / True` | Regional/branch operating units (`code`, `name`, `status`) within an org. | `organisation_id → organisations.id` |
| 18 | `operating_unit_locations` | 16 | 0 | `True / True` | Physical branches/hubs (`address_line1..2`, `city`, `state`, `latitude`, `longitude`) per operating unit. | `operating_unit_id → operating_units.id`, `organisation_id → organisations.id` |
| 19 | `client_operating_units` | 7 | 0 | `True / True` | Many-to-many mapping linking `clients` to `operating_units`. | `client_id → clients.id`, `operating_unit_id → operating_units.id`, `organisation_id → organisations.id` |
| 20 | `client_locations` | 12 | 0 | `True / True` | Client pickup/drop sites/campuses (`name`, `address`, `city`, `state`, `pincode`) mapped to an operating unit. | `client_id → clients.id`, `operating_unit_id → operating_units.id`, `organisation_id → organisations.id` |
| 21 | `client_location_ou_history` | 9 | 0 | `True / True` | Audit trail when a `client_locations` row is reassigned between operating units. | `client_location_id → client_locations.id`, `previous_operating_unit_id / new_operating_unit_id → operating_units.id`, `organisation_id → organisations.id` |

---

### C. Fleet & Vendors (3 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 22 | `vendors` | 21 | 0 | `True / True` | Fleet/service-provider vendors (`vendor_code`, `vendor_type`, GSTIN/PAN, bank details, `is_zolexora_user`, `zolexora_org_id`). | `organisation_id → organisations.id` |
| 23 | `vehicles` | 26 | 0 | `True / True` | Fleet vehicles (`registration_number`, `vehicle_type`, `ownership_type`, `odometer_km`, `fastag_id`, `gps_device_id`, RC/fitness/permit/insurance/PUC expiries, `documents`). | `organisation_id → organisations.id`, `vendor_id → vendors.id` |
| 24 | `drivers` | 20 | 0 | `True / True` | Drivers (`driver_code`, `full_name`, `phone`, `license_number`, `license_expiry`, `badge_number`, `aadhaar_last4`, `pan`, `driver_type`, `documents`). | `organisation_id → organisations.id`, `vendor_id → vendors.id` |

---

### D. Operations: Booking Schemas, Bookings, Duties, Trips & Rosters (8 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 25 | `booking_field_schemas` | 11 | 0 | `True / True` | Customizable booking field definitions (`schema_scope`: `ORG_SELF`/`PARTNER_CLIENT`, `partner_id`, `schema_name`, `preset_type`, `standard_fields`, `custom_fields`). | `organisation_id → organisations.id` |
| 26 | `booking_requests` | 28 | 0 | `True / True` | Pre-confirmation transport requests/quotes (`request_number`, `status`, `estimated_pricing`, `special_instructions`, `vendor_id`, `schema_name`, `custom_fields`). | `organisation_id → organisations.id`, `customer_id → clients.id`, `vendor_id → vendors.id`, `rate_card_version_id → rate_card_versions.id` |
| 27 | `bookings` | 38 | 0 | `True / True` | Confirmed transport orders (`booking_number`, route, `stops`, `eway_bill_*`, `boarding_pin`, `escort_*`, `commercial_terms`, `vendor_id`, `schema_name`, `custom_fields`). | `booking_request_id → booking_requests.id`, `organisation_id → organisations.id`, `customer_id → clients.id`, `vendor_id → vendors.id`, `rate_card_version_id → rate_card_versions.id` |
| 28 | `shift_rosters` | 23 | 0 | `True / True` | Recurring ETS/shuttle templates (`route_code`, `shift_label`, `shift_time`, `weekdays`, `stops`, `default_driver_id`, `default_vehicle_id`, `escort_required`). | `organisation_id → organisations.id`, `customer_id → clients.id`, `default_driver_id → drivers.id`, `default_vehicle_id → vehicles.id` |
| 29 | `duties` | 19 | 0 | `True / True` | Operational dispatch units created from a booking (`duty_number`, `scheduled/actual_start_time`, `dispatched_at`, `supervisor_*`, `status`). | `organisation_id → organisations.id`, `booking_id → bookings.id`, `driver_id → drivers.id`, `vehicle_id → vehicles.id` |
| 30 | `duty_assignments` | 10 | 0 | `False / False` | Driver/vehicle allocation & acceptance history (`assigned_at`, `accepted_at`, `rejected_at`, `rejection_reason`). | `duty_id → duties.id`, `driver_id → drivers.id`, `vehicle_id → vehicles.id` |
| 31 | `trips` | 27 | 0 | `True / True` | Live trip execution (`trip_number`, `start/end_odometer`, `total_distance_km`, `start/end_location`, `toll/fuel/parking_amount`, `waiting_minutes`, `pod_*`, `share_token`). | `organisation_id → organisations.id`, `duty_id → duties.id`, `driver_id → drivers.id`, `vehicle_id → vehicles.id` |
| 32 | `trip_events` | 7 | 45 | `False / False` | Chronological GPS/milestone events (`event_type`, `timestamp`, `latitude`, `longitude`, `notes`) during a trip. | `trip_id → trips.id` |

---

### E. Compliance & Integrations (4 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 33 | `compliance_requirements` | 18 | 0 | `True / True` | Master compliance rules (`code`, `category`, `entity_type`, `document_type`, `mandatory`, `blocking`, `validity_period_days`). | `organisation_id → organisations.id` |
| 34 | `compliance_records` | 19 | 0 | `True / True` | Uploaded compliance documents per driver/vehicle/etc. (`document_number`, `document_url`, `issued_date`, `expiry_date`, `verified_at`, `status`). | `organisation_id → organisations.id`, `requirement_id → compliance_requirements.id`, `verified_by → profiles.id` |
| 35 | `compliance_verifications` | 10 | 0 | `True / True` | Verification audit log (`action`, `previous_status`, `new_status`, `actor_id`, `comments`). | `organisation_id → organisations.id`, `compliance_record_id → compliance_records.id`, `actor_id → profiles.id` |
| 36 | `fastag_transactions` | 12 | 0 | `True / True` | Toll transactions ingested from FASTag (`transaction_ref`, `plaza_name`, `amount`, `transacted_at`, `reconciled`, `duplicate_flag`, `raw_payload`). | `organisation_id → organisations.id`, `vehicle_id → vehicles.id`, `trip_id → trips.id` |

---

### F. Finance: Rate Cards, Billing, Invoices, Payments, Payables & Audit (22 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 37 | `rate_cards` | 9 | 0 | `True / True` | Customer/booking pricing contracts (`name`, `booking_type`, `vehicle_type`, `is_active`). | `organisation_id → organisations.id`, `customer_id → clients.id` |
| 38 | `rate_card_versions` | 6 | 0 | `False / False` | Versioned effective date ranges (`version_number`, `is_immutable`, `effective_from`, `effective_to`) for rate cards. | `rate_card_id → rate_cards.id` |
| 39 | `rate_card_rules` | 11 | 0 | `False / False` | Pricing rules (`rule_type`, `base_amount`, `quantity_included`, `rate_per_unit`, `is_percentage`, `conditions`) per version. | `rate_card_version_id → rate_card_versions.id` |
| 40 | `financial_snapshots` | 18 | 0 | `True / True` | Locked billing calculation snapshot for a completed trip/duty (`operational_inputs`, `subtotal`, `discount_amount`, `surcharge_amount`, `tax_amount`, `grand_total`, `is_finalized`). | `organisation_id → organisations.id`, `booking_id → bookings.id`, `duty_id → duties.id`, `trip_id → trips.id`, `rate_card_version_id → rate_card_versions.id` |
| 41 | `financial_snapshot_lines` | 10 | 0 | `False / False` | Individual itemized charge/tax lines (`description`, `rule_type`, `quantity`, `unit_rate`, `amount`, `is_tax`) in a snapshot. | `snapshot_id → financial_snapshots.id`, `rule_id → rate_card_rules.id` |
| 42 | `billing_records` | 9 | 0 | `True / True` | Billable duty records linking a `duty_id` + `snapshot_id` to an `invoice_id` once invoiced. | `organisation_id → organisations.id`, `customer_id → clients.id`, `duty_id → duties.id`, `snapshot_id → financial_snapshots.id` |
| 43 | `invoices` | 25 | 0 | `True / True` | Customer invoices (`invoice_number`, `invoice_date`, `due_date`, totals, `amount_paid`, `amount_due`, `notes`, `status`, `pdf_url`). | `organisation_id → organisations.id`, `customer_id → clients.id` |
| 44 | `invoice_lines` | 8 | 0 | `False / False` | Line items on an invoice (`description`, `quantity`, `unit`, `unit_rate`, `amount`). | `invoice_id → invoices.id`, `billing_record_id → billing_records.id` |
| 45 | `invoice_tax_lines` | 6 | 0 | `False / False` | Tax breakdown lines (`tax_name`, `tax_rate`, `taxable_amount`, `tax_amount`) per invoice. | `invoice_id → invoices.id` |
| 46 | `financial_adjustment_notes` | 18 | 0 | `True / True` | Credit/debit adjustment notes against an invoice (`note_type`, `note_number`, `reason`, `subtotal`, `tax_amount`, `grand_total`, `status`). | `organisation_id → organisations.id`, `customer_id → clients.id`, `invoice_id → invoices.id` |
| 47 | `financial_adjustment_note_lines` | 4 | 0 | `False / False` | Line items for an adjustment note (`description`, `amount`). | `note_id → financial_adjustment_notes.id` |
| 48 | `financial_adjustment_note_tax_lines` | 4 | 0 | `False / False` | Tax lines for an adjustment note (`tax_name`, `tax_amount`). | `note_id → financial_adjustment_notes.id` |
| 49 | `payments` | 17 | 0 | `True / True` | Customer payments received (`provider`, `provider_transaction_id`, `payment_method`, `amount`, `unallocated_amount`, `reconciled_at`, `status`). | `organisation_id → organisations.id`, `customer_id → clients.id` |
| 50 | `payment_allocations` | 6 | 0 | `False / False` | Allocates portions of a `payments` row to specific `invoices` (`amount_allocated`). | `payment_id → payments.id`, `invoice_id → invoices.id` |
| 51 | `payment_events` | 7 | 0 | `False / False` | Idempotent webhook/gateway event log (`provider`, `event_type`, `provider_event_id`, `payload`, `is_processed`). | — |
| 52 | `payables` | 16 | 0 | `True / True` | Amounts owed to vendors or drivers per duty (`reference_number`, `subtotal`, `deductions`, `advances`, `grand_total`, `status`). | `organisation_id → organisations.id`, `vendor_id → vendors.id`, `driver_id → drivers.id`, `duty_id → duties.id` |
| 53 | `payable_lines` | 5 | 0 | `False / False` | Line items and deductions (`description`, `amount`, `is_deduction`) on a payable. | `payable_id → payables.id` |
| 54 | `settlements` | 9 | 0 | `False / False` | Payout transactions settling a `payables` row (`amount`, `settlement_date`, `payment_reference`). | `payable_id → payables.id` |
| 55 | `vendor_settlement_statements` | 17 | 0 | `True / True` | Periodic vendor/driver settlement statements (`statement_number`, `period_start/end`, `gross_payable`, `total_deductions`, `net_payable`, `pdf_url`). | `organisation_id → organisations.id`, `vendor_id → vendors.id`, `driver_id → drivers.id` |
| 56 | `expenses` | 15 | 0 | `True / True` | Operational expenses (`category`, `amount`, `expense_date`, `attachment_url`, `notes`) linked to duty/trip/vehicle/driver. | `organisation_id → organisations.id`, `duty_id → duties.id`, `trip_id → trips.id`, `vehicle_id → vehicles.id`, `driver_id → drivers.id` |
| 57 | `financial_periods` | 11 | 0 | `True / True` | Accounting period locks (`period_name`, `start_date`, `end_date`, `status`, `opened_at`, `closed_at`). | `organisation_id → organisations.id`, `closed_by_user_id → profiles.id` |
| 58 | `financial_audit_logs` | 11 | 0 | `True / True` | Immutable audit trail (`old_values`, `new_values`, `action`, `actor_id`) for financial mutations. | `organisation_id → organisations.id` |

---

### G. Dynamic Application Runtime & Customization (10 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 59 | `organisation_applications` | 8 | 0 | `True / True` | Per-org app runtime instances (`application_type`, `application_name`, `application_version`, `status`). | `organisation_id → organisations.id` |
| 60 | `application_modules` | 6 | 0 | `False / False` | Enabled/disabled modules (`module_code`, `is_enabled`) for an application. | `application_id → organisation_applications.id` |
| 61 | `application_pages` | 7 | 0 | `False / False` | Page-level feature toggles (`module_code`, `page_code`, `is_enabled`). | `application_id → organisation_applications.id` |
| 62 | `application_actions` | 7 | 0 | `False / False` | Action/button-level toggles (`page_code`, `action_code`, `is_enabled`). | `application_id → organisation_applications.id` |
| 63 | `application_forms` | 9 | 0 | `False / False` | Custom UI form definitions (`entity_type`, `form_name`, `fields_config_json`, `sections_json`). | `application_id → organisation_applications.id` |
| 64 | `application_configurations` | 6 | 1 | `False / False` | Key-value runtime configuration JSON (`config_type`, `config_data`). | `application_id → organisation_applications.id` |
| 65 | `application_rules` | 10 | 0 | `False / False` | Business rules (`entity_type`, `rule_name`, `conditions_json`, `actions_json`, `priority`). | `application_id → organisation_applications.id` |
| 66 | `application_workflows` | 8 | 0 | `False / False` | Custom workflow state machines (`entity_type`, `workflow_name`, `definition_json`). | `application_id → organisation_applications.id` |
| 67 | `application_approvals` | 6 | 0 | `False / False` | Approval chains (`entity_type`, `approval_chain_json`) per app. | `application_id → organisation_applications.id` |
| 68 | `application_reports` | 7 | 0 | `False / False` | Saved custom report definitions (`report_name`, `entity_source`, `report_definition_json`). | `application_id → organisation_applications.id` |

---

### H. Platform Multi-Tenant Infrastructure, Audit & System (10 tables)

| # | Table | Cols | Live Rows | RLS (Enabled/Forced) | What It Stores & Primary Use | Key Foreign Keys |
|---|---|---:|---:|:---:|---|---|
| 69 | `tenant_database_registry` | 11 | 64 | `False / False` | Pool of provisioned Postgres databases (`provider`, `database_identifier`, `region`, `capacity_status`, `assigned_organisation_id`). | `assigned_organisation_id → organisations.id` |
| 70 | `organisation_database_assignments` | 10 | 0 | `True / True` | Tracks which Postgres DB shard an org is assigned to (`provisioning_status`, `schema_version`, `last_migration_at`). | `organisation_id → organisations.id`, `database_registry_id → tenant_database_registry.id` |
| 71 | `tenant_mongodb_registry` | 8 | 64 | `False / False` | Pool of MongoDB clusters/databases (`provider`, `cluster_identifier`, `database_name`, `status`). | — |
| 72 | `organisation_mongodb_assignments` | 8 | 0 | `True / True` | Tracks each org's assigned MongoDB namespace (`database_name`, `namespace_prefix`, `status`). | `organisation_id → organisations.id`, `mongodb_registry_id → tenant_mongodb_registry.id` |
| 73 | `organisation_storage_assignments` | 7 | 0 | `True / True` | Object storage prefixes (`cloudinary_folder_prefix`, `r2_bucket`, `r2_prefix`) per org. | `organisation_id → organisations.id` |
| 74 | `tenant_migration_jobs` | 15 | 0 | `True / True` | Cross-database tenant migration tracking (`source_provider`, `destination_provider`, `row_counts`, `reconciliation_result`). | `organisation_id → organisations.id` |
| 75 | `tenant_quotas` | 8 | 0 | `False / False` | Subscription tier limits (`tier`, `max_members`, `max_vehicles`, `max_duties_per_month`) per org. | `organisation_id → organisations.id` |
| 76 | `audit_logs` | 10 | 0 | `True / True` | Tenant-scoped user activity log (`actor_user_id`, `action`, `entity_type`, `entity_id`, `metadata`, `ip_address`). | `organisation_id → organisations.id` |
| 77 | `platform_audit_logs` | 8 | 0 | `True / True` | Platform/admin-level event log (`user_id`, `event_type`, `entity_type`, `entity_id`, `payload`). | `organisation_id → organisations.id` |
| 78 | `alembic_version` | 1 | 1 | `False / False` | Alembic schema migration tracker (`version_num`). | — |
