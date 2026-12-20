"""Live UI & API End-to-End Tests for Zolexora FleetCores (fleetcores-webapp, fleetcores-admin, FastAPI backend).

Exercises the live running dev servers on:
  - Backend API: http://127.0.0.1:4031
  - fleetcores-webapp:     http://localhost:3031
  - fleetcores-admin:   http://localhost:3032

Covers:
  - Master Sheet FormModal (wide) DB column introspection, DB-type locks, export toggles, & add column
  - Service Builder selecting strictly from Master Sheet columns (no freeform field creation)
  - Bookings FormModal hiding all default fields until service selection
  - Vendorless Rate Card creation (vendor_schedules=[])
  - Compliance-only views vs full Fleet/CRM modals
  - GPS & Tracking pages (Live Tracking, Log GPS Ping FormModal, GPS Devices FormModal, Public /t/:token)
  - Light theme toggle & RGB contrast verification
  - fleetcores-admin live shell & AdminLayout tabs
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import time
from typing import TYPE_CHECKING
import unittest
import urllib.error
import urllib.request

if TYPE_CHECKING:
    from playwright.sync_api import Browser, BrowserContext, Page, Route

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover - optional UI driver
    sync_playwright = None

BACKEND_URL = os.environ.get("FLEETCORES_E2E_BACKEND_URL", "http://127.0.0.1:4031")
WEB_URL = os.environ.get("FLEETCORES_E2E_WEB_URL", "http://localhost:3031")
ADMIN_URL = os.environ.get("FLEETCORES_E2E_ADMIN_URL", "http://localhost:3032")

ORG_ID = "11111111-1111-4111-8111-111111111111"
USER_ID = "22222222-2222-4222-8222-222222222222"
CLIENT_ID = "33333333-3333-4333-8333-333333333333"
DRIVER_ID = "44444444-4444-4444-8444-444444444444"
VEHICLE_ID = "55555555-5555-4555-8555-555555555555"
TRIP_ID = "66666666-6666-4666-8666-666666666666"
DUTY_ID = "77777777-7777-4777-8777-777777777777"
BOOKING_ID = "88888888-8888-4888-8888-888888888888"
VENDOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
OU_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

# Unexpired HS256 test JWT structure so client-side exp check treats session as valid.
FAKE_JWT = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjIiLCJleHAiOjQxMDI0NDQ4MDB9."
    "sig"
)


def _fetch_json(url: str) -> tuple[int, dict]:
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(body)
        except Exception:
            return exc.code, {"raw": body}


def _make_initial_state() -> dict:
    return {
        "master_sheet": {
            "table_name": "bookings",
            "merged_columns": [],
            "columns": [
                {
                    "key": "booking_number",
                    "label": "Booking #",
                    "db_type": "VARCHAR(64)",
                    "field_type": "text",
                    "source": "DATABASE",
                    "use_in_export": True,
                    "supports_allowed_rules": False,
                    "allowed": [],
                    "not_allowed": [],
                    "field_mode": "OPTIONAL",
                    "service_configurable": False,
                    "service_field_key": None,
                    "system_managed": True,
                },
                {
                    "key": "duty_start_time",
                    "label": "Duty Start Time",
                    "db_type": "TIMESTAMPTZ",
                    "field_type": "date",
                    "source": "DATABASE",
                    "use_in_export": True,
                    "supports_allowed_rules": False,
                    "allowed": [],
                    "not_allowed": [],
                    "field_mode": "OPTIONAL",
                    "service_configurable": True,
                    "service_field_key": "duty_start_time",
                    "system_managed": False,
                },
                {
                    "key": "route_info",
                    "label": "Route & Passenger / Cargo",
                    "db_type": "JSONB",
                    "field_type": "text",
                    "source": "DATABASE",
                    "use_in_export": True,
                    "supports_allowed_rules": False,
                    "allowed": [],
                    "not_allowed": [],
                    "field_mode": "OPTIONAL",
                    "service_configurable": True,
                    "service_field_key": "route_info",
                    "system_managed": False,
                    "json_fields": [
                        {
                            "key": "route_code",
                            "path": "route_info.route_code",
                            "label": "Route Code",
                            "data_type": "TEXT",
                            "field_type": "text",
                            "group": "Route",
                            "description": "Fixed route identifier for routed or recurring passenger shuttle trips.",
                            "use_in_export": True,
                            "supports_allowed_rules": True,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": False,
                            "system_managed": False,
                        },
                        {
                            "key": "passengers[].name",
                            "path": "route_info.passengers[].name",
                            "label": "Passenger Name",
                            "data_type": "TEXT",
                            "field_type": "text",
                            "group": "Passenger",
                            "description": "Full name of the passenger.",
                            "use_in_export": True,
                            "supports_allowed_rules": True,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": True,
                            "system_managed": False,
                        },
                        {
                            "key": "passengers[].pickup_address",
                            "path": "route_info.passengers[].pickup_address",
                            "label": "Passenger Pickup Address",
                            "data_type": "TEXT",
                            "field_type": "text",
                            "group": "Passenger",
                            "description": "Boarding pickup address specific to this passenger.",
                            "use_in_export": True,
                            "supports_allowed_rules": True,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": True,
                            "system_managed": False,
                        },
                        {
                            "key": "passengers[].drop_address",
                            "path": "route_info.passengers[].drop_address",
                            "label": "Passenger Drop Address",
                            "data_type": "TEXT",
                            "field_type": "text",
                            "group": "Passenger",
                            "description": "Alighting drop address specific to this passenger.",
                            "use_in_export": True,
                            "supports_allowed_rules": True,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": True,
                            "system_managed": False,
                        },
                        {
                            "key": "passengers[].pickup_lat",
                            "path": "route_info.passengers[].pickup_lat",
                            "label": "Passenger Pickup Latitude",
                            "data_type": "NUMBER",
                            "field_type": "number",
                            "group": "Passenger",
                            "description": "GPS latitude of this passenger's pickup location.",
                            "use_in_export": False,
                            "supports_allowed_rules": False,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": True,
                            "system_managed": False,
                        },
                        {
                            "key": "passengers[].actual_pickup_time",
                            "path": "route_info.passengers[].actual_pickup_time",
                            "label": "Passenger Actual Pickup Time",
                            "data_type": "TIMESTAMPTZ",
                            "field_type": "date",
                            "group": "Passenger",
                            "description": "Actual timestamp when this passenger boarded the cab.",
                            "use_in_export": False,
                            "supports_allowed_rules": False,
                            "allowed": [],
                            "not_allowed": [],
                            "is_array_item": True,
                            "system_managed": False,
                        },
                    ],
                },
                {
                    "key": "operational_instructions",
                    "label": "Operational Instructions",
                    "db_type": "TEXT",
                    "field_type": "text",
                    "source": "DATABASE",
                    "use_in_export": True,
                    "supports_allowed_rules": True,
                    "allowed": [],
                    "not_allowed": [],
                    "field_mode": "OPTIONAL",
                    "service_configurable": True,
                    "service_field_key": "operational_instructions",
                    "system_managed": False,
                },
                {
                    "key": "escort_required",
                    "label": "Escort Required",
                    "db_type": "BOOLEAN",
                    "field_type": "boolean",
                    "source": "DATABASE",
                    "use_in_export": True,
                    "supports_allowed_rules": False,
                    "allowed": [],
                    "not_allowed": [],
                    "field_mode": "OPTIONAL",
                    "service_configurable": True,
                    "service_field_key": "escort_required",
                    "system_managed": False,
                },
            ],
        },
        "services": [],
        "operating_units": [
            {
                "id": OU_ID,
                "organisation_id": ORG_ID,
                "code": "BLR-HUB",
                "name": "Bengaluru Hub",
                "status": "ACTIVE",
                "created_at": "2026-12-01T00:00:00Z",
                "updated_at": "2026-12-01T00:00:00Z",
            }
        ],
        "rate_cards": [],
        "bookings": [],
        "clients": [
            {
                "id": CLIENT_ID,
                "organisation_id": ORG_ID,
                "client_code": "INFY01",
                "name": "Infosys BPM",
                "status": "ACTIVE",
                "created_at": "2026-12-01T00:00:00Z",
            }
        ],
        "vendors": [
            {
                "id": VENDOR_ID,
                "organisation_id": ORG_ID,
                "name": "Alpha Fleet Vendors",
                "status": "ACTIVE",
                "created_at": "2026-12-01T00:00:00Z",
            }
        ],
        "drivers": [
            {
                "id": DRIVER_ID,
                "organisation_id": ORG_ID,
                "full_name": "Ramesh Kumar",
                "phone": "+919876543210",
                "license_number": "KA0120200012345",
                "license_expiry": "2028-12-31",
                "status": "ACTIVE",
                "created_at": "2026-12-01T00:00:00Z",
            }
        ],
        "vehicles": [
            {
                "id": VEHICLE_ID,
                "organisation_id": ORG_ID,
                "registration_number": "KA-01-AB-1234",
                "vehicle_type": "SEDAN",
                "seating_capacity": 4,
                "status": "ACTIVE",
                "gps_device_id": "GPS-KA-01",
                "fastag_id": "FTAG-991",
                "created_at": "2026-12-01T00:00:00Z",
            }
        ],
        "duties": [
            {
                "id": DUTY_ID,
                "duty_number": "DT-2026-000001",
                "organisation_id": ORG_ID,
                "booking_id": BOOKING_ID,
                "driver_id": DRIVER_ID,
                "vehicle_id": VEHICLE_ID,
                "status": "IN_TRANSIT",
                "scheduled_start_time": "2026-12-01T09:00:00Z",
                "scheduled_end_time": "2026-12-01T12:00:00Z",
                "booking": {
                    "id": BOOKING_ID,
                    "booking_number": "BK-2026-000001",
                    "customer_id": CLIENT_ID,
                    "customer_name": "Infosys BPM",
                    "booking_type": "ETS",
                    "service_type": "PASSENGER",
                    "route_info": {"pickup_address": "Electronic City", "drop_address": "Manyata Tech Park"},
                },
                "driver": {"id": DRIVER_ID, "full_name": "Ramesh Kumar", "phone": "+919876543210"},
                "vehicle": {"id": VEHICLE_ID, "registration_number": "KA-01-AB-1234", "vehicle_type": "SEDAN", "gps_device_id": "GPS-KA-01"},
                "trip": {"id": TRIP_ID, "status": "IN_TRANSIT"},
                "created_at": "2026-12-01T08:00:00Z",
                "updated_at": "2026-12-01T09:05:00Z",
            }
        ],
        "trips": [
            {
                "id": TRIP_ID,
                "duty_id": DUTY_ID,
                "vehicle_id": VEHICLE_ID,
                "driver_id": DRIVER_ID,
                "status": "IN_TRANSIT",
                "start_timestamp": "2026-12-01T09:00:00Z",
                "last_lat": 12.9716,
                "last_lng": 77.5946,
                "last_ping_at": "2026-12-01T09:05:00Z",
                "share_token": "demo-token",
            }
        ],
        "trip_events": [
            {
                "id": "99999999-9999-4999-8999-999999999999",
                "trip_id": TRIP_ID,
                "event_type": "GPS_PING",
                "lat": 12.9716,
                "lng": 77.5946,
                "notes": "Departed Electronic City",
                "created_at": "2026-12-01T09:05:00Z",
            }
        ],
        "invoices": [
            {
                "id": "inv-1",
                "invoice_number": "INV-2026-0001",
                "customer_id": CLIENT_ID,
                "invoice_date": "2026-11-01",
                "due_date": "2026-11-15",
                "status": "FINALIZED",
                "currency": "INR",
                "amount_due": 1200.0,
                "amount_paid": 0.0,
                "grand_total": 1200.0,
            }
        ],
        "adjustments": [
            {
                "id": "adj-1",
                "invoice_id": "inv-1",
                "note_number": "CN-2026-0001",
                "note_type": "CREDIT",
                "currency": "INR",
                "grand_total": 100.0,
                "note_date": "2026-11-20",
                "reason": "Toll overcharge adjustment",
            }
        ],
        "payments": [
            {
                "id": "pay-1",
                "customer_id": CLIENT_ID,
                "provider": "BANK_TRANSFER",
                "payment_method": "NEFT",
                "provider_transaction_id": "UTR-9001",
                "payment_date": "2026-12-01",
                "amount": 5000.0,
                "unallocated_amount": 5000.0,
                "reconciled_at": None,
            }
        ],
        "payables": [
            {
                "id": "payb-1",
                "vendor_id": VENDOR_ID,
                "vendor_name": "Alpha Fleet Vendors",
                "duty_id": DUTY_ID,
                "duty_number": "DT-2026-000001",
                "reference_number": "PAY-VENDOR-001",
                "status": "APPROVED",
                "currency": "INR",
                "subtotal": 900.0,
                "deductions": 50.0,
                "grand_total": 850.0,
                "settled_amount": 0.0,
                "lines": [
                    {"id": "pl-1", "description": "Trip duty fare", "amount": 900.0, "is_deduction": False},
                    {"id": "pl-2", "description": "Admin fee", "amount": 50.0, "is_deduction": True},
                ],
            }
        ],
        "settlement_statements": [
            {
                "id": "vss-1",
                "statement_number": "VSS-2026-0001",
                "vendor_id": VENDOR_ID,
                "vendor_name": "Alpha Fleet Vendors",
                "statement_date": "2026-12-01",
                "gross_payable": 900.0,
                "total_deductions": 50.0,
                "net_payable": 850.0,
            }
        ],
        "expenses": [
            {
                "id": "exp-1",
                "category": "FUEL",
                "amount": 1500.0,
                "notes": "Highway diesel fill",
                "duty_id": DUTY_ID,
                "expense_date": "2026-12-01",
                "attachment_url": "https://files.zolexora.test/receipt-1.pdf",
                "created_at": "2026-12-01T10:00:00Z",
            }
        ],
        "toll_statements": [
            {
                "id": "ts-1",
                "file_name": "fastag-dec-2026.csv",
                "uploaded_at": "2026-12-02T09:00:00Z",
                "file_size_bytes": 2048,
                "reconciliation_status": "PENDING_RECONCILIATION",
                "file_url": "https://files.zolexora.test/fastag.csv",
            }
        ],
    }


class TestFleetCoresLiveUiE2E(unittest.TestCase):
    browser: "Browser | None" = None
    playwright_mgr = None

    @classmethod
    def setUpClass(cls):
        if sync_playwright is None:
            return
        cls.playwright_mgr = sync_playwright().start()
        cls.browser = cls.playwright_mgr.chromium.launch(headless=True)

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "browser", None):
            cls.browser.close()
        if getattr(cls, "playwright_mgr", None):
            cls.playwright_mgr.stop()

    def _require_playwright(self):
        if self.browser is None:
            self.skipTest("playwright is not installed in this Python environment")

    def _pick_option(self, page: Page, trigger, option_text: str):
        trigger.scroll_into_view_if_needed()
        trigger.click()
        listbox = page.locator("[role='listbox']").last
        listbox.wait_for(state="visible", timeout=10000)
        listbox.locator("[role='option']", has_text=option_text).first.click()
        listbox.wait_for(state="detached", timeout=5000)

    def _create_authenticated_web_context(
        self,
        state: dict,
        errors: list[str],
        *,
        is_commander: bool = True,
        role_code: str = "OWNER",
        permissions: list[str] | None = None,
        workspace_type: str = "SERVICE_PROVIDER",
        recorded_paths: list[str] | None = None,
    ) -> BrowserContext:
        ctx = self.browser.new_context(viewport={"width": 1440, "height": 900})

        eff_perms = permissions if permissions is not None else ["*"]
        bootstrap_payload = {
            "me": {
                "user_id": USER_ID,
                "organisation_id": ORG_ID,
                "zolexora_org_id": "ZX-SP-001",
                "email": "ops@zolexora.test",
                "full_name": "Ops Commander" if is_commander else f"{role_code} User",
                "zolexora_id": "USR-OPS-1",
                "workspace_type": workspace_type,
                "is_commander": is_commander,
                "role_code": role_code,
            },
            "organisation": {
                "id": ORG_ID,
                "name": "Service Recipient Corp" if workspace_type == "SERVICE_RECIPIENT" else "Apex Fleet Services",
                "organisation_type": "Private Limited Company",
                "workspace_type": workspace_type,
                "zolexora_org_id": "ZX-SP-001",
            },
            "effective_permissions": {
                "is_commander": is_commander,
                "role_name": role_code,
                "permissions": eff_perms,
            },
            "runtime": {
                "branding": {"application_name": "Zolexora FleetCores"},
                "modules": {
                    "operations": {"enabled": True, "pages": {"bookings": {"enabled": True}, "duties": {"enabled": True}, "dispatch": {"enabled": True}}},
                    "finance": {"enabled": True, "pages": {"billing": {"enabled": True}}},
                },
                "capabilities": {"passenger_transport": True, "cargo_transport": True},
                "extensions": {
                    "service_config": {
                        "service_provider": workspace_type != "SERVICE_RECIPIENT",
                        "cargo": workspace_type != "SERVICE_RECIPIENT",
                        "passenger": workspace_type != "SERVICE_RECIPIENT",
                        "client": workspace_type == "SERVICE_RECIPIENT",
                    }
                },
            },
        }

        personal_session = json.dumps({
            "token": FAKE_JWT,
            "user": {
                "uid": USER_ID,
                "email": "ops@zolexora.test",
                "full_name": "Ops Commander" if is_commander else f"{role_code} User",
                "zolexora_id": "USR-OPS-1",
                "is_platform_admin": is_commander,
            },
        })
        business_session = json.dumps({
            "access_token": FAKE_JWT,
            "refresh_token": "refresh-test",
            "expires_at": int((time.time() + 3600) * 1000),
            "session_id": "sess-1",
            "org": {"zolexora_org_id": "ZX-SP-001", "name": bootstrap_payload["organisation"]["name"], "role": role_code},
        })
        bootstrap_cache = json.dumps({"token": FAKE_JWT, "orgId": ORG_ID, "data": bootstrap_payload})

        ctx.add_init_script(f"""
            try {{
                window.__ENV__ = {{
                    FLEETCORES_AUTH_SERVICE_PUBLIC_URL: "http://auth.zolexora.local",
                    FLEETCORES_TURNSTILE_SITE_KEY: "1x00000000000000000000AA"
                }};
                if (window.location.origin.startsWith("http://localhost")) {{
                    sessionStorage.setItem("zolexora_session", {json.dumps(personal_session)});
                    sessionStorage.setItem("zolexora_business_session", {json.dumps(business_session)});
                    sessionStorage.setItem("zolexora_active_org_id", {json.dumps(ORG_ID)});
                    sessionStorage.setItem("zolexora_fleetcores_bootstrap_cache", {json.dumps(bootstrap_cache)});
                }}
            }} catch (_err) {{}}
        """)

        def handle_route(route: Route):
            req = route.request
            url = req.url
            method = req.method.upper()

            if "files.zolexora.test" in url:
                route.fulfill(status=200, content_type="application/pdf", body=b"%PDF-1.4 mock")
                return

            if url.endswith("/env-config.js"):
                route.fulfill(
                    status=200,
                    content_type="application/javascript",
                    body='window.__ENV__ = { FLEETCORES_AUTH_SERVICE_PUBLIC_URL: "http://auth.zolexora.local", FLEETCORES_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" };',
                )
                return

            if "auth.zolexora.local" in url or "auth-service" in url:
                if "/api/v1/me/profile" in url:
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "success": True,
                            "profile": {
                                "zolexora_id": "USR-OPS-1",
                                "email": "ops@zolexora.test",
                                "phone_number": "+919999999999",
                                "display_name": bootstrap_payload["me"]["full_name"],
                                "avatar_url": None,
                                "addresses": [],
                                "email_verified_at": "2026-01-01T00:00:00Z",
                                "phone_verified_at": None,
                                "created_at": "2026-01-01T00:00:00Z",
                            },
                        }),
                    )
                    return
                if "/api/v1/catalog" in url:
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "success": True,
                            "org": [{"key": "org:profile:edit", "description": "Edit Org Profile"}],
                            "common": [{"key": "org:profile:view", "description": "View Profile"}],
                            "products": [
                                {"product": "fleetcores", "key": "fleetcores:compliance_records:verify", "description": "Compliance — Verify Records", "status": "active"},
                                {"product": "fleetcores", "key": "fleetcores:finance_rate_cards:create", "description": "Finance — Create Rate Card", "status": "active"},
                            ],
                        }),
                    )
                    return
                if "/roles" in url and "/organizations/" in url:
                    if method == "POST":
                        route.fulfill(
                            status=201,
                            content_type="application/json",
                            body=json.dumps({
                                "success": True,
                                "role": {
                                    "id": "role-custom-1",
                                    "scope": "fleetcores",
                                    "key": "custom_role",
                                    "name": "ComplianceVerifier",
                                    "built_in": False,
                                    "disabled": False,
                                    "permissions": ["fleetcores:compliance_records:verify"],
                                    "blocks": [],
                                    "members": 0,
                                },
                            }),
                        )
                    else:
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps({
                                "success": True,
                                "roles": [
                                    {
                                        "id": "role-org-member",
                                        "scope": "org",
                                        "key": "member",
                                        "name": "Member",
                                        "built_in": True,
                                        "disabled": False,
                                        "permissions": ["org:profile:view"],
                                        "blocks": [],
                                        "members": 1,
                                    },
                                    {
                                        "id": "role-fc-driver",
                                        "scope": "fleetcores",
                                        "key": "driver",
                                        "name": "Driver",
                                        "built_in": False,
                                        "disabled": False,
                                        "permissions": ["fleetcores:compliance_records:verify"],
                                        "blocks": [],
                                        "members": 1,
                                    },
                                ],
                            }),
                        )
                    return
                if "/members" in url and "/organizations/" in url:
                    central_members = state.setdefault(
                        "central_members",
                        [
                            {
                                "id": "member-e2e-1",
                                "organization_id": ORG_ID,
                                "user_id": None,
                                "employee_id": None,
                                "status": "active",
                                "kind": "employee",
                                "zolexora_id": "driver.e2e@zolexora.com",
                                "email": "driver.e2e@example.com",
                                "phone_number": "+919876543210",
                                "alt_phone": None,
                                "legal_name": "E2E Driver One",
                                "display_name": "E2E Driver One",
                                "roles": [
                                    {"scope": "org", "role_id": "role-org-member", "key": "member", "name": "Member", "built_in": True},
                                    {"scope": "fleetcores", "role_id": "role-fc-driver", "key": "driver", "name": "Driver", "built_in": False},
                                ],
                                "overrides": [],
                            }
                        ],
                    )
                    if method == "PATCH":
                        body = route.request.post_data_json or {}
                        target = central_members[0]
                        for k in ("legal_name", "email", "phone_number", "alt_phone", "status"):
                            if k in body:
                                target[k] = body[k]
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True, "member": target}))
                    elif method == "PUT" and "/overrides" in url:
                        body = route.request.post_data_json or {}
                        target = central_members[0]
                        target["overrides"] = [o for o in target["overrides"] if o["permission_key"] != body.get("permission")]
                        if body.get("effect"):
                            target["overrides"].append({"permission_key": body["permission"], "effect": body["effect"]})
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True}))
                    elif method == "PUT" and "/roles/" in url:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True}))
                    elif method == "POST" and "/reset-password" in url:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True}))
                    elif method == "DELETE":
                        state["central_members"] = []
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True}))
                    else:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True, "members": central_members}))
                    return
                if "/invites" in url and "/organizations/" in url:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True, "invites": []}))
                    return
                if "/api/v1/auth/sessions" in url:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True, "sessions": []}))
                    return
                if "/api/v1/auth/mfa/status" in url:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({"success": True, "enabled": False}))
                    return
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({
                        "valid": True,
                        "user": {
                            "id": USER_ID,
                            "email": "ops@zolexora.test",
                            "full_name": bootstrap_payload["me"]["full_name"],
                            "zolexora_id": "USR-OPS-1",
                            "is_platform_admin": is_commander,
                        },
                    }),
                )
                return

            if "/api/v1/" not in url:
                route.continue_()
                return

            path = url.split("/api/v1", 1)[1].split("?", 1)[0]
            if recorded_paths is not None:
                recorded_paths.append(path)
            body_data = {}
            if req.post_data:
                try:
                    body_data = json.loads(req.post_data)
                except Exception:
                    body_data = {}

            def ok(payload, status_code=200):
                route.fulfill(status=status_code, content_type="application/json", body=json.dumps(payload))

            if path == "/auth/bootstrap":
                return ok(bootstrap_payload)
            if path == "/application/runtime":
                return ok(bootstrap_payload["runtime"])
            if path == "/capabilities":
                return ok({"code": "fleetcores", "name": "Zolexora FleetCores", "modules": []})
            if path == "/booking-field-schemas/master-sheet":
                qs = url.split("?", 1)[1] if "?" in url else ""
                req_category = "CARGO" if "category=CARGO" in qs else "PASSENGER"
                if method == "PUT":
                    req_category = body_data.get("service_category") or req_category
                    db_map = {item["key"]: item for item in body_data.get("database_columns", [])}
                    updated_cols = []
                    for col in state["master_sheet"]["columns"]:
                        if col["source"] == "DATABASE" and col["key"] in db_map:
                            upd = db_map[col["key"]]
                            jf_upd_map = {item["key"]: item for item in upd.get("json_fields", [])}
                            updated_jf = [
                                {
                                    **jf,
                                    "label": jf_upd_map[jf["key"]].get("label") or jf["label"],
                                    "use_in_export": bool(jf_upd_map[jf["key"]].get("use_in_export", jf["use_in_export"])),
                                    "allowed": jf_upd_map[jf["key"]].get("allowed", []),
                                    "not_allowed": jf_upd_map[jf["key"]].get("not_allowed", []),
                                }
                                if jf["key"] in jf_upd_map else jf
                                for jf in col.get("json_fields", [])
                            ]
                            col = {
                                **col,
                                "label": upd.get("label") or col["label"],
                                "use_in_export": bool(upd.get("use_in_export", True)),
                                "allowed": upd.get("allowed", []),
                                "not_allowed": upd.get("not_allowed", []),
                                **({"json_fields": updated_jf} if updated_jf else {}),
                            }
                        if col["source"] == "DATABASE":
                            updated_cols.append(col)
                    for custom in body_data.get("custom_columns", []):
                        updated_cols.append({
                            "key": custom["key"],
                            "label": custom["label"],
                            "db_type": f"CUSTOM ({custom['type'].upper()})",
                            "field_type": custom["type"],
                            "source": "CUSTOM",
                            "use_in_export": bool(custom.get("use_in_export", True)),
                            "supports_allowed_rules": custom["type"] != "boolean" and custom.get("field_mode") != "CALCULATED" and custom.get("rate_card_role") not in ("VALUE_STORING", "CALCULATE_VALUE"),
                            "allowed": custom.get("allowed", []),
                            "not_allowed": custom.get("not_allowed", []),
                            "field_mode": custom.get("field_mode") or "OPTIONAL",
                            "rate_card_role": custom.get("rate_card_role") or "NONE",
                            "calculation_formula": custom.get("calculation_formula"),
                            "service_configurable": True,
                            "service_field_key": custom["key"],
                            "system_managed": False,
                        })
                    state["master_sheet"]["columns"] = updated_cols
                    state["master_sheet"]["merged_columns"] = body_data.get("merged_columns", [])
                if req_category == "CARGO":
                    cargo_cols = [
                        {
                            **col,
                            "json_fields": [
                                {
                                    "key": "route_code",
                                    "path": "route_info.route_code",
                                    "label": "Route Code",
                                    "data_type": "TEXT",
                                    "field_type": "text",
                                    "group": "Route",
                                    "description": "Fixed route identifier for routed cargo trips.",
                                    "use_in_export": True,
                                    "supports_allowed_rules": True,
                                    "allowed": [],
                                    "not_allowed": [],
                                    "is_array_item": False,
                                    "system_managed": False,
                                },
                                {
                                    "key": "cargo_items[].pickup_address",
                                    "path": "route_info.cargo_items[].pickup_address",
                                    "label": "Item Pickup Address",
                                    "data_type": "TEXT",
                                    "field_type": "text",
                                    "group": "Cargo Item",
                                    "description": "Origin warehouse / dock pickup address for this cargo item.",
                                    "use_in_export": True,
                                    "supports_allowed_rules": True,
                                    "allowed": [],
                                    "not_allowed": [],
                                    "is_array_item": True,
                                    "system_managed": False,
                                },
                            ],
                        }
                        if col["key"] == "route_info"
                        else col
                        for col in state["master_sheet"]["columns"]
                        if col["key"] != "escort_required"
                    ]
                    return ok({"table_name": "bookings", "service_category": "CARGO", "columns": cargo_cols})
                return ok({**state["master_sheet"], "service_category": "PASSENGER"})
            if path == "/booking-field-schemas/resolve":
                qs = url.split("?", 1)[1] if "?" in url else ""
                svc = state["services"][-1] if state["services"] else None
                for item in state["services"]:
                    if item["id"] in qs:
                        svc = item
                custom_ms = [c for c in state["master_sheet"]["columns"] if c["source"] == "CUSTOM"]
                svc_custom = svc["custom_fields"] if svc else []
                is_legacy_2way = bool(svc and svc.get("id") == "svc-2way")
                deciding = (
                    [
                        {
                            "key": f["key"],
                            "label": f["label"],
                            "type": f["type"],
                            "source": "CUSTOM",
                            "allowed": f.get("allowed", []),
                            "not_allowed": f.get("not_allowed", []),
                            "rate_card_role": "DECIDING_FACTOR",
                        }
                        for f in svc_custom
                        if f.get("field_mode") != "CALCULATED"
                    ]
                    if is_legacy_2way
                    else [
                        {
                            "key": c["key"],
                            "label": c["label"],
                            "type": c["field_type"],
                            "source": "CUSTOM",
                            "allowed": c.get("allowed", []),
                            "not_allowed": c.get("not_allowed", []),
                            "rate_card_role": "DECIDING_FACTOR",
                        }
                        for c in custom_ms
                        if c.get("rate_card_role") == "DECIDING_FACTOR"
                    ]
                )
                value_storing = (
                    [f for f in svc_custom if f.get("field_mode") == "CALCULATED"]
                    if is_legacy_2way
                    else [
                        {
                            "key": c["key"],
                            "label": c["label"],
                            "type": c["field_type"],
                            "required": False,
                            "field_mode": "CALCULATED",
                            "rate_card_role": "VALUE_STORING",
                            "allowed": [],
                            "not_allowed": [],
                        }
                        for c in custom_ms
                        if c.get("rate_card_role") == "VALUE_STORING"
                    ]
                )
                calculated = [
                    {
                        "key": c["key"],
                        "label": c["label"],
                        "type": c["field_type"],
                        "required": False,
                        "field_mode": "OPTIONAL",
                        "rate_card_role": "CALCULATE_VALUE",
                        "calculation_formula": c.get("calculation_formula"),
                        "allowed": [],
                        "not_allowed": [],
                    }
                    for c in custom_ms
                    if c.get("rate_card_role") == "CALCULATE_VALUE"
                ]
                return ok({
                    "schema_name": svc["code"] if svc else None,
                    "client_schema_name": None,
                    "sp_schema_name": None,
                    "is_connected_client": False,
                    "standard_fields": svc["standard_fields"] if svc else {},
                    "custom_fields": svc["custom_fields"] if svc else [],
                    "deciding_factor_fields": deciding,
                    "value_storing_fields": value_storing,
                    "calculated_fields": calculated,
                })
            if path == "/operations/operating-units":
                return ok(state["operating_units"])
            if path == "/services":
                if method == "POST":
                    svc = {
                        "id": f"svc-{len(state['services']) + 1}",
                        "organisation_id": ORG_ID,
                        "operating_unit_id": body_data.get("operating_unit_id"),
                        "client_id": body_data.get("client_id"),
                        "name": body_data["name"],
                        "code": body_data["name"].upper().replace(" ", "_"),
                        "service_category": body_data.get("service_category", "PASSENGER"),
                        "description": body_data.get("description"),
                        "standard_fields": body_data.get("standard_fields", {}),
                        "custom_fields": body_data.get("custom_fields", []),
                        "is_active": True,
                    }
                    state["services"].append(svc)
                    return ok(svc, 201)
                return ok(state["services"])
            if path == "/rate-cards":
                if method == "POST":
                    state["last_rate_card_payload"] = body_data
                    card = {
                        "id": f"rc-{len(state['rate_cards']) + 1}",
                        "name": body_data["name"],
                        "customer_id": body_data["customer_id"],
                        "customer_name": "Infosys BPM",
                        "service_id": body_data["service_id"],
                        "service_name": state["services"][0]["name"] if state["services"] else "ETS Shuttle",
                        "currency": body_data.get("currency", "INR"),
                        "service_type": state["services"][0]["code"] if state["services"] else "ETS",
                        "is_active": True,
                        "customer_rules": body_data["initial_version"].get("customer_rules", []),
                        "vendor_schedules": body_data["initial_version"].get("vendor_schedules", []),
                        "rules": body_data["initial_version"].get("customer_rules", []),
                    }
                    state["rate_cards"].append(card)
                    return ok(card, 201)
                return ok(state["rate_cards"])
            if path.startswith("/rate-cards/") and path.endswith("/vendor-schedules") and method == "POST":
                rc_id = path.split("/")[2]
                state["last_vendor_rate_card_request"] = {"rate_card_id": rc_id, "body": body_data}
                vendor_name = next((v["name"] for v in state["vendors"] if v["id"] == body_data["vendor_id"]), "Vendor")
                for card in state["rate_cards"]:
                    if card["id"] == rc_id:
                        card["vendor_schedules"].append({
                            "vendor_id": body_data["vendor_id"],
                            "vendor_name": vendor_name,
                            "rules": body_data["rules"],
                        })
                        return ok(card, 201)
                return ok({"detail": "Rate card not found"}, 404)
            if path == "/bookings/page":
                qs = url.split("?", 1)[1] if "?" in url else ""
                items = list(state["bookings"])
                if "requests_only=true" in qs:
                    items = [b for b in items if b.get("status") in ("DRAFT", "REQUESTED")]
                counts: dict[str, int] = {}
                for b in state["bookings"]:
                    st = b.get("status", "DRAFT")
                    counts[st] = counts.get(st, 0) + 1
                return ok({"items": items, "total": len(items), "status_counts": counts})
            if path == "/bookings":
                if method == "POST":
                    booking = {
                        "id": f"bk-{len(state['bookings']) + 1}",
                        "booking_number": f"BK-2026-00010{len(state['bookings']) + 1}",
                        "service_provider_id": ORG_ID,
                        "customer_id": body_data["customer_id"],
                        "booking_type": body_data["booking_type"],
                        "service_type": body_data["service_type"],
                        "duty_start_time": body_data.get("duty_start_time"),
                        "route_info": body_data.get("route_info", {}),
                        "custom_fields": body_data.get("custom_fields", {}),
                        "status": body_data.get("status", "DRAFT"),
                        "source": "MANUAL",
                        "stops": [],
                        "escort_required": False,
                    }
                    state["bookings"].append(booking)
                    return ok(booking, 201)
                return ok(state["bookings"])
            if path == "/crm/clients":
                return ok(state["clients"])
            if path == "/vendors":
                return ok(state["vendors"])
            if path.startswith("/vendors/") and path.endswith("/history"):
                return ok([{
                    "id": "vhist-1",
                    "actor_user_id": USER_ID,
                    "action": "VENDOR_UPDATED",
                    "metadata": {
                        "updated_fields": ["bank_name"],
                        "old_values": {"bank_name": "Old Bank"},
                        "new_values": {"bank_name": "HDFC Bank"},
                    },
                    "created_at": "2026-12-18T10:00:00Z",
                }])
            if path == "/drivers":
                return ok(state["drivers"])
            if path == "/vehicles":
                return ok(state["vehicles"])
            if path.startswith("/vehicles/") and method == "PATCH":
                vid = path.split("/")[-1]
                for v in state["vehicles"]:
                    if v["id"] == vid:
                        v.update({k: val for k, val in body_data.items()})
                        return ok(v)
                return ok(state["vehicles"][0])
            if path == "/duties":
                return ok(state["duties"])
            if path == "/trips":
                return ok(state["trips"])
            if path == f"/trips/{TRIP_ID}/events":
                if method == "POST":
                    evt = {
                        "id": f"evt-{len(state['trip_events']) + 1}",
                        "trip_id": TRIP_ID,
                        **body_data,
                        "created_at": "2026-12-01T09:10:00Z",
                    }
                    state["trip_events"].append(evt)
                    if body_data.get("lat") is not None:
                        state["trips"][0]["last_lat"] = body_data["lat"]
                        state["trips"][0]["last_lng"] = body_data["lng"]
                    return ok(evt, 201)
                return ok(state["trip_events"])
            if path == "/dispatch/board":
                return ok({
                    "organisation_id": ORG_ID,
                    "total_active": len(state["duties"]),
                    "filtered_total": len(state["duties"]),
                    "page_count": len(state["duties"]),
                    "status_counts": {"IN_TRANSIT": len(state["duties"])},
                    "lanes": {"IN_TRANSIT": state["duties"]},
                })
            if path == "/tracking/public/demo-token":
                return ok({
                    "trip_number": "TR-2026-000001",
                    "status": "IN_TRANSIT",
                    "booking_type": "ETS",
                    "driver_name": "Ramesh Kumar",
                    "vehicle_registration": "KA-01-AB-1234",
                    "latest_latitude": state["trips"][0]["last_lat"],
                    "latest_longitude": state["trips"][0]["last_lng"],
                    "latest_location_at": "2026-12-01T09:10:00Z",
                    "pickup_address": "Electronic City",
                    "drop_address": "Manyata Tech Park",
                    "stops": [],
                    "expires_at": "2026-12-02T00:00:00Z",
                })
            if path == "/invoices":
                return ok(state["invoices"])
            if path == "/invoices/mark-overdue" and method == "POST":
                marked = 0
                for inv in state["invoices"]:
                    if inv["status"] == "FINALIZED":
                        inv["status"] = "OVERDUE"
                        marked += 1
                return ok({"marked_overdue_count": marked})
            if path == "/adjustments":
                qs = url.split("?", 1)[1] if "?" in url else ""
                if "invoice_id=" in qs:
                    inv_id = qs.split("invoice_id=", 1)[1].split("&", 1)[0]
                    return ok([a for a in state["adjustments"] if a["invoice_id"] == inv_id])
                return ok(state["adjustments"])
            if path == "/payments":
                return ok(state["payments"])
            if path.startswith("/payments/") and path.endswith("/allocate") and method == "POST":
                pay_id = path.split("/")[2]
                allocs = body_data.get("allocations", [])
                total_alloc = sum(float(a.get("amount_allocated", 0)) for a in allocs)
                for pay in state["payments"]:
                    if pay["id"] == pay_id:
                        pay["unallocated_amount"] = max(0.0, float(pay["unallocated_amount"]) - total_alloc)
                        for a in allocs:
                            for inv in state["invoices"]:
                                if inv["id"] == a.get("invoice_id"):
                                    inv["amount_paid"] = float(inv.get("amount_paid", 0)) + float(a["amount_allocated"])
                                    inv["amount_due"] = max(0.0, float(inv["amount_due"]) - float(a["amount_allocated"]))
                                    inv["status"] = "PAID" if inv["amount_due"] == 0 else "PARTIALLY_PAID"
                        return ok(pay)
                return ok({"detail": "Payment not found"}, 404)
            if path == "/payables":
                if method == "POST":
                    lines = body_data.get("lines", [])
                    subtotal = sum(float(l.get("amount", 0)) for l in lines if not l.get("is_deduction"))
                    deductions = sum(float(l.get("amount", 0)) for l in lines if l.get("is_deduction"))
                    new_pay = {
                        "id": f"payb-{len(state['payables']) + 1}",
                        "vendor_id": body_data.get("vendor_id"),
                        "vendor_name": "Alpha Fleet Vendors" if body_data.get("vendor_id") else None,
                        "driver_id": body_data.get("driver_id"),
                        "driver_name": "Ramesh Kumar" if body_data.get("driver_id") else None,
                        "duty_id": body_data.get("duty_id"),
                        "duty_number": "DT-2026-000001" if body_data.get("duty_id") else None,
                        "reference_number": body_data.get("reference_number", "PAY-NEW"),
                        "status": "DRAFT",
                        "currency": body_data.get("currency", "INR"),
                        "subtotal": subtotal,
                        "deductions": deductions,
                        "grand_total": subtotal - deductions,
                        "settled_amount": 0.0,
                        "lines": [
                            {"id": f"pl-new-{i}", **l}
                            for i, l in enumerate(lines, start=1)
                        ],
                    }
                    state["payables"].append(new_pay)
                    return ok(new_pay, 201)
                return ok(state["payables"])
            if path.startswith("/payables/") and path.endswith("/cancel") and method == "POST":
                payb_id = path.split("/")[2]
                for p in state["payables"]:
                    if p["id"] == payb_id:
                        p["status"] = "CANCELLED"
                        return ok(p)
                return ok({"detail": "Payable not found"}, 404)
            if path == "/payables/statements":
                if method == "POST":
                    stmt = {
                        "id": f"vss-{len(state['settlement_statements']) + 1}",
                        "statement_number": f"VSS-2026-000{len(state['settlement_statements']) + 1}",
                        "vendor_id": body_data.get("vendor_id"),
                        "vendor_name": "Alpha Fleet Vendors",
                        "statement_date": "2026-12-10",
                        "gross_payable": 900.0,
                        "total_deductions": 50.0,
                        "net_payable": 850.0,
                    }
                    state["settlement_statements"].append(stmt)
                    return ok(stmt, 201)
                return ok(state["settlement_statements"])
            if path.startswith("/payables/statements/") and path.endswith("/pdf") and method == "POST":
                return ok({"pdf_url": "https://files.zolexora.test/vss-1.pdf"})
            if path == "/expenses":
                if method == "POST":
                    exp = {
                        "id": f"exp-{len(state['expenses']) + 1}",
                        "category": body_data.get("category", "FUEL"),
                        "amount": body_data.get("amount", 0),
                        "notes": body_data.get("notes"),
                        "duty_id": body_data.get("duty_id"),
                        "expense_date": body_data.get("expense_date", "2026-12-10"),
                        "attachment_url": body_data.get("attachment_url"),
                        "created_at": "2026-12-10T10:00:00Z",
                    }
                    state["expenses"].append(exp)
                    return ok(exp, 201)
                return ok(state["expenses"])
            if path == "/finance/toll-statements":
                return ok(state["toll_statements"])
            if path.startswith("/finance/toll-statements/") and path.endswith("/reconcile") and method == "POST":
                stmt_id = path.split("/")[3]
                for ts in state["toll_statements"]:
                    if ts["id"] == stmt_id:
                        ts["reconciliation_status"] = "RECONCILED"
                return ok({
                    "statement_id": stmt_id,
                    "reconciliation_status": "RECONCILED",
                    "total_rows": 4,
                    "matched_rows": 3,
                    "synced_rows": 2,
                    "duplicate_rows": 1,
                    "unmatched_rows": 1,
                    "errors": ["Row 4 tag KA-99-XX not mapped"],
                })
            if method == "GET":
                return ok([])
            return ok({})

        ctx.route("**/*", handle_route)
        ctx.on("weberror", lambda err: errors.append(f"weberror: {err.error}"))
        return ctx

    def test_01_live_backend_health_and_new_routes(self):
        status_code, body = _fetch_json(f"{BACKEND_URL}/health")
        self.assertEqual(status_code, 200)
        self.assertEqual(body.get("status"), "ok")

        status_openapi, openapi = _fetch_json(f"{BACKEND_URL}/openapi.json")
        self.assertEqual(status_openapi, 200)
        paths = openapi.get("paths", {})
        for expected in [
            "/api/v1/booking-field-schemas/master-sheet",
            "/api/v1/services",
            "/api/v1/rate-cards",
            "/api/v1/rate-cards/{rate_card_id}/vendor-schedules",
            "/api/v1/bookings",
            "/api/v1/bookings/bulk-confirm",
            "/api/v1/bookings/bulk-create-duties",
            "/api/v1/trips/{trip_id}/events",
            "/api/v1/trips/{trip_id}/share-link",
            "/api/v1/invoices/mark-overdue",
            "/api/v1/payments/{payment_id}/allocate",
            "/api/v1/payables/{payable_id}/cancel",
            "/api/v1/payables/statements/{statement_id}/pdf",
            "/api/v1/finance/toll-statements/{statement_id}/reconcile",
            "/api/v1/pl/audit-logs",
        ]:
            self.assertIn(expected, paths, f"Missing live OpenAPI route: {expected}")

        # Unauthenticated calls fail closed
        for protected in [
            "/api/v1/booking-field-schemas/master-sheet",
            "/api/v1/rate-cards",
            "/api/v1/bookings",
            "/api/v1/invoices",
            "/api/v1/payments",
            "/api/v1/payables",
            "/api/v1/pl/audit-logs",
            "/api/v1/finance/toll-statements",
        ]:
            code, _ = _fetch_json(f"{BACKEND_URL}{protected}")
            self.assertIn(code, (401, 403), f"Expected auth failure for {protected}, got {code}")

    def test_02_public_landing_and_admin_portal_live(self):
        self._require_playwright()
        page_errors: list[str] = []
        ctx = self.browser.new_context(viewport={"width": 1280, "height": 800})
        try:
            page = ctx.new_page()
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))
            page.route("**/env-config.js", lambda r: r.fulfill(
                status=200,
                content_type="application/javascript",
                body='window.__ENV__ = { FLEETCORES_AUTH_SERVICE_PUBLIC_URL: "http://auth.zolexora.local", FLEETCORES_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" };',
            ))

            page.goto(f"{WEB_URL}/", wait_until="domcontentloaded")
            page.wait_for_selector("h1", timeout=10000)
            self.assertGreater(len(page.locator("h1").inner_text().strip()), 5)

            page.goto(f"{WEB_URL}/our-services", wait_until="domcontentloaded")
            page.wait_for_selector("h1", timeout=10000)

            page.goto(f"{ADMIN_URL}/", wait_until="domcontentloaded")
            page.wait_for_selector("text=Zolexora", timeout=10000)
            self.assertEqual(page_errors, [], f"Uncaught page errors: {page_errors}")
        finally:
            ctx.close()

    def test_03_master_sheet_service_builder_booking_no_defaults_and_vendorless_rate_card(self):
        self._require_playwright()
        state = _make_initial_state()
        errors: list[str] = []
        ctx = self._create_authenticated_web_context(state, errors)
        try:
            page: Page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            # 1. Configure Master Sheet from Services page
            page.goto(f"{WEB_URL}/create-services", wait_until="domcontentloaded")
            page.get_by_role("button", name="Configure Master Sheet").first.click()
            page.wait_for_selector("text=Configure Master Sheet (bookings table)", timeout=10000)

            # 2-tab Master Sheet & JSONB sub-field explanations
            self.assertGreater(page.locator("text=TIMESTAMPTZ").count(), 0)
            self.assertGreater(page.locator("text=Locked by DB type (TIMESTAMPTZ)").count(), 0)
            self.assertGreater(page.locator("text=route_info.route_code").count(), 0)
            self.assertGreater(page.locator("text=route_info.passengers[].pickup_address").count(), 0)
            self.assertGreater(page.locator("text=route_info.passengers[].pickup_lat").count(), 0)
            self.assertGreater(page.locator("text=route_info.passengers[].actual_pickup_time").count(), 0)
            self.assertEqual(page.locator("text=route_info.name").count(), 0)
            self.assertEqual(page.locator("text=route_info.pickup_address").count(), 0)

            page.get_by_role("button", name="Cargo Service Master Sheet").click()
            page.wait_for_selector("text=route_info.cargo_items[].pickup_address", timeout=10000)
            page.get_by_role("button", name="Passenger Service Master Sheet").click()
            page.wait_for_selector("text=route_info.passengers[].pickup_address", timeout=10000)

            # Add Cost Center (DECIDING_FACTOR), Client Sell Amount & Vendor Cost Amount (VALUE_STORING), Service Tax (CALCULATE_VALUE) + Project Code via CSV
            self.assertEqual(page.locator("text=Quick add:").count(), 0)
            self.assertEqual(page.locator("text=Role / Rate Mode").count(), 0)
            role_labels = {
                "DECIDING_FACTOR": "RateCard Deciding Factor",
                "VALUE_STORING": "RateCard Storing Value",
            }
            type_labels = {
                "select": "Select",
                "number": "Number",
            }
            for col_label, expected_key, col_type, col_allowed, col_role in (
                ("Cost Center", "cost_center", "select", "IT, OPS, FINANCE", "DECIDING_FACTOR"),
                ("Client Sell Amount", "client_sell_amount", "number", "", "VALUE_STORING"),
                ("Vendor Cost Amount", "vendor_cost_amount", "number", "", "VALUE_STORING"),
            ):
                page.get_by_role("button", name="Add Column").click()
                row = page.locator("tr", has=page.locator('input[placeholder="e.g. Cost Center"]')).last
                row.locator('input[placeholder="e.g. Cost Center"]').fill(col_label)
                key_input = row.locator('input[placeholder="auto_generated_key"]')
                self.assertTrue(key_input.is_disabled())
                self.assertEqual(key_input.input_value(), expected_key)
                self._pick_option(page, row.locator("button[aria-haspopup='listbox']").nth(0), type_labels[col_type])
                if col_allowed:
                    row.locator('input[placeholder="Comma-separated (optional)"]').first.fill(col_allowed)
                self._pick_option(
                    page,
                    row.locator(f'button[aria-label="{col_label} Master Sheet Action"]'),
                    role_labels[col_role],
                )

            # Add a Calculate Value column and configure 2.4% formula via Calculation Engine modal
            page.get_by_role("button", name="Add Column").click()
            tax_row = page.locator("tr", has=page.locator('input[placeholder="e.g. Cost Center"]')).last
            tax_row.locator('input[placeholder="e.g. Cost Center"]').fill("Service Tax")
            self._pick_option(page, tax_row.locator('button[aria-label="Service Tax Master Sheet Action"]'), "Calculated Value")
            page.wait_for_selector("text=Calculation Engine — Service Tax", timeout=10000)
            page.locator('textarea[aria-label="Formula expression"]').fill("PCT(client_sell_amount, 2.4)")
            page.get_by_role("button", name="Save Formula").click()
            page.wait_for_selector("text=Calculation Engine — Service Tax", state="detached", timeout=10000)
            page.wait_for_selector("text== PCT(client_sell_amount, 2.4)", timeout=10000)

            page.locator('input[aria-label="Import additional columns CSV"]').set_input_files({
                "name": "columns.csv",
                "mimeType": "text/csv",
                "buffer": b"Column Header,Type,Use in Export,Allowed Values,Not Allowed Values\nProject Code,time,Yes,,\n",
            })
            page.wait_for_function(
                """() => {
                    const els = document.querySelectorAll('input[placeholder="e.g. Cost Center"]');
                    return els.length === 5 && els[4].value === 'Project Code';
                }""",
                timeout=10000,
            )
            csv_row = page.locator("tr", has=page.locator('input[placeholder="auto_generated_key"]')).last
            self.assertEqual(csv_row.locator('input[placeholder="e.g. Cost Center"]').input_value(), "Project Code")
            self.assertEqual(csv_row.locator('input[placeholder="auto_generated_key"]').input_value(), "project_code")
            self.assertEqual(csv_row.locator("button[aria-haspopup='listbox']").nth(0).inner_text().strip(), "Time")
            self.assertGreater(csv_row.locator('button[aria-label="Drag Project Code row"]').count(), 0)
            csv_row.locator('button[aria-label="Move Project Code up"]').click()
            extra_inputs = page.locator('input[placeholder="e.g. Cost Center"]')
            self.assertEqual(extra_inputs.nth(3).input_value(), "Project Code")
            self.assertEqual(extra_inputs.nth(4).input_value(), "Service Tax")
            # Verify Additional Master Sheet Columns table columns align with Database Columns table
            tables = page.locator("form table")
            self.assertGreaterEqual(tables.count(), 2)
            tables.nth(0).evaluate("el => { if (el.parentElement) el.parentElement.scrollLeft = 0; }")
            tables.nth(1).evaluate("el => { if (el.parentElement) el.parentElement.scrollLeft = 0; }")
            db_ths = [tables.nth(0).locator("thead th").nth(i + 1).bounding_box() for i in range(7)]
            extra_ths = [tables.nth(1).locator("thead th").nth(i).bounding_box() for i in range(7)]
            for db_b, ex_b in zip(db_ths, extra_ths):
                self.assertIsNotNone(db_b)
                self.assertIsNotNone(ex_b)
                self.assertAlmostEqual(db_b["width"], ex_b["width"], delta=2.0)

            # Merge Passenger Pickup Address + Passenger Drop Address into one export column (dialog opens in viewport)
            page.locator("tr", has_text="route_info.passengers[].pickup_address").get_by_role("button", name="Merge").click()
            merge_dialog = page.locator('[role="dialog"][aria-label="Merge Columns for Export"]')
            merge_dialog.wait_for(state="visible", timeout=10000)
            mbox = merge_dialog.bounding_box()
            vp = page.viewport_size
            self.assertIsNotNone(mbox)
            self.assertGreaterEqual(mbox["y"], 0)
            self.assertLess(mbox["y"], vp["height"])
            self._pick_option(page, merge_dialog.locator('button[aria-label="Merge separator"]'), "Arrow")
            self._pick_option(page, merge_dialog.locator('button[aria-label="Merge second column"]'), "route_info.passengers[].drop_address")
            merge_dialog.get_by_role("button", name="Save", exact=True).click()
            page.wait_for_selector("text=Merged Export Columns (1)", timeout=10000)

            page.get_by_role("button", name="Save Master Sheet").click()
            page.wait_for_selector("text=Configure Master Sheet (bookings table)", state="detached", timeout=10000)

            custom_keys = [c["key"] for c in state["master_sheet"]["columns"] if c["source"] == "CUSTOM"]
            self.assertIn("cost_center", custom_keys)
            self.assertIn("client_sell_amount", custom_keys)
            self.assertIn("vendor_cost_amount", custom_keys)
            self.assertIn("project_code", custom_keys)
            self.assertEqual(len(state["master_sheet"]["merged_columns"]), 1)
            self.assertEqual(state["master_sheet"]["merged_columns"][0]["separator"], " -> ")

            # 2. Service Builder selects strictly from Master Sheet (no "+ Add Field" button)
            page.get_by_role("button", name="Add Service").click()
            page.wait_for_selector("text=Booking Columns (from Master Sheet)", timeout=10000)
            self.assertEqual(page.get_by_role("button", name="Add Field").count(), 0)
            page.wait_for_selector("text=Booking Table Database Columns (bookings)", timeout=10000)
            page.wait_for_selector("text=route_info.passengers[].pickup_address", timeout=10000)
            page.wait_for_selector("text=Merged Export Columns (1)", timeout=10000)
            page.wait_for_selector("text=Allowed Values (Software)", timeout=10000)

            page.fill('input[placeholder*="Airport Transfer"]', "Corporate Shuttle")
            self._pick_option(page, page.locator('button[aria-label="Operating Unit"]'), "Bengaluru Hub")
            self._pick_option(page, page.locator('button[aria-label="Client"]'), "Infosys BPM")

            # Enable Duty Start Time, Passenger Pickup/Drop Address, and Cost Center on this service
            self._pick_option(page, page.locator('button[aria-label="Duty Start Time Requirement Stage"]'), "Booking Requirements")
            self._pick_option(page, page.locator('button[aria-label="Passenger Pickup Address Requirement Stage"]'), "Booking Requirements")
            self._pick_option(page, page.locator('button[aria-label="Passenger Drop Address Requirement Stage"]'), "Booking Requirements")
            self.assertEqual(page.locator("text=Role / Rate Mode").count(), 0)
            self._pick_option(page, page.locator('button[aria-label="Cost Center Requirement Stage"]'), "Booking Requirements")
            self.assertGreater(page.locator("tr", has_text="Client Sell Amount").locator("text=Calculated field").count(), 0)
            self.assertGreater(page.locator("tr", has_text="Vendor Cost Amount").locator("text=Calculated field").count(), 0)

            page.locator('button[type="submit"]:has-text("Add Service")').click()
            page.wait_for_selector("text=Corporate Shuttle", timeout=10000)
            self.assertEqual(state["services"][-1]["operating_unit_id"], OU_ID)
            page.wait_for_selector("text=Bengaluru Hub (BLR-HUB)", timeout=10000)

            # 3. Bookings FormModal uses setup -> form step, keeping default fields hidden until Service is selected
            page.goto(f"{WEB_URL}/bookings?view=bookings", wait_until="domcontentloaded")
            page.get_by_role("button", name="New Booking Request").click()
            sp_create = page.get_by_role("button", name="Create as Service Provider")
            if sp_create.count() > 0:
                sp_create.click()
            page.wait_for_selector("h3:has-text('Create booking')", timeout=15000)

            page.locator('label:has-text("Client") select').first.select_option(CLIENT_ID)
            page.locator('label:has-text("Booking type") select').first.select_option("CORPORATE_SHUTTLE")
            page.get_by_role("button", name="Continue to booking details").click()

            form = page.locator("form")
            page.wait_for_selector("text=Passenger Details", timeout=10000)
            self.assertGreater(form.locator("text=Duty Start Time").count(), 0)
            self.assertGreater(form.locator("text=Cost Center").count(), 0)
            self.assertEqual(form.locator("text=Escort Guard Required").count(), 0)
            self.assertEqual(form.locator("text=Same as first passenger").count(), 0)

            page.fill('input[placeholder="Pickup address"]', "Electronic City Phase 1")
            page.fill('input[placeholder="Drop / destination"]', "Whitefield Campus")
            page.locator('input[type="datetime-local"]:visible').first.fill("2026-12-05T09:00")
            self._pick_option(
                page,
                form.locator("button[aria-haspopup='listbox']", has_text="Select Cost Center").first,
                "IT",
            )
            page.locator('button[type="submit"]:has-text("Create Booking")').click()
            page.wait_for_selector("text=BK-2026-000101", timeout=10000)
            saved_ri = state["bookings"][-1]["route_info"]
            self.assertNotIn("pickup_address", saved_ri)
            self.assertNotIn("drop_address", saved_ri)
            self.assertNotIn("name", saved_ri)
            self.assertNotIn("phone", saved_ri)
            self.assertEqual(saved_ri["passengers"][0]["pickup_address"], "Electronic City Phase 1")
            self.assertEqual(saved_ri["passengers"][0]["drop_address"], "Whitefield Campus")

            # Verify CSV export outputs enabled subfields + merged pickup/drop column
            page.get_by_role("button", name="Export Data", exact=True).click()
            with page.expect_download() as dl_info:
                page.get_by_role("button", name="Export Data (1 matching)").click()
            csv_path = dl_info.value.path()
            with open(csv_path, encoding="utf-8") as csv_file:
                csv_text = csv_file.read()
            header_line = csv_text.splitlines()[0]
            self.assertIn("Route Code", header_line)
            self.assertIn("Passenger Name", header_line)
            self.assertIn("Cost Center", header_line)
            self.assertIn("Passenger Pickup Address -> Passenger Drop Address", header_line)
            self.assertNotIn(",Passenger Pickup Address,", header_line)
            self.assertIn("Electronic City Phase 1 -> Whitefield Campus", csv_text)

            # 4. Separate Client Rate Card & Vendor Rate Card creation linked with the same Rate Card ID
            state["services"].append({
                "id": "svc-2way",
                "organisation_id": ORG_ID,
                "client_id": CLIENT_ID,
                "name": "Zone Cab Shuttle",
                "code": "ZONE_CAB_SHUTTLE",
                "service_category": "PASSENGER",
                "description": None,
                "standard_fields": {},
                "custom_fields": [
                    {"key": "zone", "label": "Zone", "type": "text", "required": True, "field_mode": "REQUIRED", "allowed": ["North", "South"], "not_allowed": []},
                    {"key": "cab_type", "label": "Cab Type", "type": "text", "required": True, "field_mode": "REQUIRED", "allowed": ["Sedan", "SUV"], "not_allowed": []},
                    {"key": "trip_amount", "label": "Trip Amount", "type": "number", "required": False, "field_mode": "CALCULATED", "allowed": [], "not_allowed": []},
                    {"key": "guard_rate", "label": "Guard Rate", "type": "number", "required": False, "field_mode": "CALCULATED", "allowed": [], "not_allowed": []},
                ],
                "is_active": True,
            })
            page.goto(f"{WEB_URL}/rate-cards", wait_until="domcontentloaded")
            page.get_by_role("button", name="Create Client Rate Card", exact=True).click()
            page.wait_for_selector("h3:has-text('Create client rate card')", timeout=15000)
            self.assertEqual(page.locator("text=Vendor cost schedules").count(), 0)
            page.fill('input[placeholder*="North region"]', "Client Only Shuttle Card")
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']").nth(0), "Infosys BPM")
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']").nth(1), "Corporate Shuttle")
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']", has_text="Select a number column").first, "Client Sell Amount")
            page.locator('input[type="number"]').first.fill("1500")
            page.get_by_role("button", name="Save combination").click()
            page.locator('button[type="submit"]:has-text("Create client rate card")').click()
            page.wait_for_selector("text=Client Only Shuttle Card", timeout=15000)
            page.wait_for_selector("text=Rate Card ID: rc-1", timeout=15000)
            self.assertEqual(state["last_rate_card_payload"]["initial_version"]["vendor_schedules"], [])

            # Now create the Vendor Rate Card separately, linked to the same Rate Card ID (rc-1)
            page.get_by_role("button", name="Create Vendor Rate Card", exact=True).click()
            page.wait_for_selector("h3:has-text('Create vendor rate card')", timeout=15000)
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']").nth(0), "Client Only Shuttle Card")
            page.wait_for_selector("text=Linked Rate Card ID: rc-1", timeout=15000)
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']").nth(1), "Alpha Fleet Vendors")
            self._pick_option(page, page.locator("form button[aria-haspopup='listbox']", has_text="Select a number column").first, "Vendor Cost Amount")
            page.locator('input[type="number"]').first.fill("1100")
            page.get_by_role("button", name="Save combination").click()
            page.locator('button[type="submit"]:has-text("Create vendor rate card")').click()
            page.wait_for_selector("text=Alpha Fleet Vendors", timeout=15000)
            self.assertEqual(state["last_vendor_rate_card_request"]["rate_card_id"], "rc-1")
            self.assertEqual(state["rate_cards"][0]["id"], "rc-1")
            self.assertEqual(len(state["rate_cards"][0]["vendor_schedules"]), 1)
            self.assertEqual(state["rate_cards"][0]["vendor_schedules"][0]["vendor_id"], VENDOR_ID)

            # Edit client rate card modal must NOT expose Vendor cost schedules
            page.get_by_role("button", name="Edit rates").first.click()
            page.wait_for_selector("h3:has-text('Edit client rate card')", timeout=15000)
            self.assertEqual(page.locator("text=Vendor cost schedules").count(), 0)
            page.get_by_role("button", name="Cancel").click()

            # Rate Card CSV import modal: Client + Service auto-selects calculation columns & 2-way deciding factors
            page.get_by_role("button", name="Import CSV", exact=True).click()
            page.wait_for_selector("h3:has-text('Import client rate card CSV')", timeout=15000)
            self._pick_option(page, page.locator("button[aria-haspopup='listbox']", has_text="Select client").last, "Infosys BPM")
            self._pick_option(page, page.locator("button[aria-haspopup='listbox']", has_text="Select service").last, "Zone Cab Shuttle")
            page.wait_for_selector("button:has-text('Download client template (8 rows)')", timeout=15000)
            with page.expect_download() as dl_info:
                page.get_by_role("button", name="Download client template (8 rows)").click()
            csv_path = dl_info.value.path()
            with open(csv_path, encoding="utf-8") as fh:
                csv_lines = fh.read().strip().splitlines()
            self.assertEqual(
                csv_lines[0],
                "rate_card_name,client_id,service_id,currency,calculated_value_column,base_amount,zone,cab_type",
            )
            self.assertEqual(len(csv_lines), 9)  # header + (2 zone * 2 cab_type * 2 calculated columns)
            self.assertTrue(any("trip_amount" in line and "North,Sedan" in line for line in csv_lines[1:]))
            self.assertTrue(any("guard_rate" in line and "South,SUV" in line for line in csv_lines[1:]))
            page.get_by_role("button", name="Cancel").click()

            self.assertEqual(page_errors, [], f"Uncaught page errors: {page_errors}")
            self.assertEqual(errors, [], f"Web errors: {errors}")
        finally:
            ctx.close()

    def test_04_compliance_views_gps_tracking_and_light_theme_contrast(self):
        self._require_playwright()
        state = _make_initial_state()
        errors: list[str] = []
        ctx = self._create_authenticated_web_context(state, errors)
        try:
            page: Page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            # 1. Compliance views hide Add / Bulk actions; /settings/members hosts unified Member & Login creation
            for path, heading in [
                ("/compliance/drivers", "Driver Compliance & Management"),
                ("/compliance/customers", "Client Compliance & Management"),
                ("/compliance/vendors", "Vendor Compliance & Management"),
            ]:
                page.goto(f"{WEB_URL}{path}", wait_until="domcontentloaded")
                page.wait_for_selector(f"h1:has-text('{heading}')", timeout=20000)
                self.assertEqual(page.locator("button:has-text('Bulk Import')").count(), 0)

            page.goto(f"{WEB_URL}/settings/members?tab=clients", wait_until="domcontentloaded")
            page.wait_for_selector("input[aria-label='Search members']", timeout=20000)
            self.assertGreater(page.locator("button:has-text('Create Member & Login')").count(), 0)

            # 2. GPS & Tracking pages + FormModal dialogs
            page.goto(f"{WEB_URL}/tracking/live", wait_until="domcontentloaded")
            page.wait_for_selector("text=KA-01-AB-1234", timeout=20000)
            page.get_by_role("button", name="Log GPS Ping").click()
            page.wait_for_selector("text=Log GPS / Milestone Ping", timeout=15000)
            page.get_by_role("button", name="Cancel").click()

            page.goto(f"{WEB_URL}/tracking/devices", wait_until="domcontentloaded")
            page.wait_for_selector("text=GPS-KA-01", timeout=20000)

            page.goto(f"{WEB_URL}/duties", wait_until="domcontentloaded")
            page.wait_for_selector("text=DT-2026-000001", timeout=20000)

            page.goto(f"{WEB_URL}/t/demo-token", wait_until="domcontentloaded")
            page.wait_for_selector("text=TR-2026-000001", timeout=20000)

            # 3. Light theme contrast check on authenticated workspace + FormModal
            page.goto(f"{WEB_URL}/bookings", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Bookings')", timeout=20000)
            light_btn = page.get_by_role("button", name="Switch to light mode")
            if light_btn.count() > 0:
                light_btn.click()
            page.wait_for_selector("html[data-theme='light']", timeout=10000)
            theme_attr = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
            self.assertEqual(theme_attr, "light")

            page.get_by_role("link", name="Create booking").click()
            page.wait_for_selector("h3:has-text('Create booking')", timeout=15000)

            contrast_ok = page.evaluate("""() => {
                const h1 = document.querySelector('h1');
                const h3 = document.querySelector('h3');
                const body = document.body;
                const h1Style = getComputedStyle(h1);
                const h3Style = getComputedStyle(h3);
                const bodyStyle = getComputedStyle(body);
                return {
                    h1Color: h1Style.color,
                    h3Color: h3Style.color,
                    bodyBg: bodyStyle.backgroundColor,
                    distinct: h1Style.color !== bodyStyle.backgroundColor && h3Style.color !== 'rgb(255, 255, 255)'
                };
            }""")
            self.assertTrue(contrast_ok["distinct"], f"Light theme text contrast failure: {contrast_ok}")

            self.assertEqual(page_errors, [], f"Uncaught page errors: {page_errors}")
            self.assertEqual(errors, [], f"Web errors: {errors}")
        finally:
            ctx.close()

    def test_05_rbac_profiles_members_onboarding_and_session_lifecycle(self):
        self._require_playwright()
        # A. Limited Dispatcher role (even with built-in org:profile:view) cannot see Org Profile,
        # gets dynamic dashboard with zero unauthorized API fetches, stays signed in on reload, and
        # clears session on closed/new browser tab.
        state = _make_initial_state()
        errors: list[str] = []
        recorded_paths: list[str] = []
        ctx = self._create_authenticated_web_context(
            state,
            errors,
            is_commander=False,
            role_code="Dispatcher",
            permissions=[
                "org:profile:view",
                "operations.bookings.view",
                "operations.dispatch.view",
                "operations.duties.view",
            ],
            recorded_paths=recorded_paths,
        )
        try:
            page: Page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(f"{WEB_URL}/dashboard", wait_until="domcontentloaded")
            page.wait_for_selector("text=Dispatcher View", timeout=20000)
            page.wait_for_selector("text=Live Duties & Dispatch Queue", timeout=15000)

            for forbidden in ("/crm/clients", "/vendors", "/invoices", "/expenses", "/compliance/records"):
                self.assertNotIn(forbidden, recorded_paths, f"Unexpected unauthorized fetch: {recorded_paths}")

            # Org Profile / Members hidden from top-right menu & blocked on /orgprofile; Manage account link present
            page.locator("button[aria-haspopup='menu']").click()
            page.wait_for_selector("text=Manage account", timeout=10000)
            self.assertEqual(page.locator("button[role='menuitem']:has-text('Org Profile')").count(), 0)
            self.assertEqual(page.locator("button[role='menuitem']:has-text('Members & Access')").count(), 0)
            page.keyboard.press("Escape")

            page.goto(f"{WEB_URL}/orgprofile", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('General settings')", timeout=15000)
            self.assertEqual(page.locator("button:has-text('Organisation profile & security')").count(), 0)
            self.assertEqual(page.locator("button:has-text('Members & access')").count(), 0)

            # Hard reload keeps user signed in via sessionStorage; localStorage has zero auth keys
            page.goto(f"{WEB_URL}/dashboard", wait_until="domcontentloaded")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("text=Dispatcher View", timeout=15000)
            storage_check = page.evaluate("""() => ({
                localBiz: localStorage.getItem('zolexora_business_session'),
                localPersonal: localStorage.getItem('zolexora_session'),
                localOrg: localStorage.getItem('zolexora_active_org_id'),
                sessionBiz: Boolean(sessionStorage.getItem('zolexora_business_session')),
            })""")
            self.assertIsNone(storage_check["localBiz"])
            self.assertIsNone(storage_check["localPersonal"])
            self.assertIsNone(storage_check["localOrg"])
            self.assertTrue(storage_check["sessionBiz"])

            self.assertEqual(page_errors, [], f"Uncaught page errors: {page_errors}")
            self.assertEqual(errors, [], f"Web errors: {errors}")
        finally:
            ctx.close()

        # Simulate closing tab & opening fresh tab (no sessionStorage): user must sign in again
        fresh_ctx = self.browser.new_context(viewport={"width": 1440, "height": 900})
        try:
            fresh_page = fresh_ctx.new_page()
            fresh_page.route(
                "**/env-config.js",
                lambda r: r.fulfill(
                    status=200,
                    content_type="application/javascript",
                    body='window.__ENV__ = { FLEETCORES_AUTH_SERVICE_PUBLIC_URL: "http://auth.zolexora.local", FLEETCORES_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" };',
                ),
            )
            fresh_page.goto(f"{WEB_URL}/dashboard", wait_until="domcontentloaded")
            fresh_page.wait_for_url("**/authentication**", timeout=15000)
        finally:
            fresh_ctx.close()

        # B. Service Recipient workspace renders its dashboard with live stats.
        client_state = _make_initial_state()
        client_state["bookings"] = [
            {
                "id": BOOKING_ID,
                "booking_number": "BK-CL-001",
                "service_provider_id": ORG_ID,
                "customer_id": CLIENT_ID,
                "booking_type": "ETS",
                "service_type": "CORPORATE_SHUTTLE",
                "duty_start_time": "2026-12-05T09:00:00Z",
                "route_info": {"pickup_address": "HQ", "drop_address": "Airport"},
                "status": "REQUESTED",
                "source": "MANUAL",
            }
        ]
        client_errors: list[str] = []
        client_ctx = self._create_authenticated_web_context(
            client_state,
            client_errors,
            is_commander=True,
            role_code="CLIENT",
            permissions=["operations.bookings.view", "operations.bookings.create", "operations.duties.view", "finance.billing.view"],
            workspace_type="SERVICE_RECIPIENT",
        )
        try:
            cpage = client_ctx.new_page()
            cpage.goto(f"{WEB_URL}/dashboard", wait_until="domcontentloaded")
            cpage.wait_for_selector("text=Client Portal", timeout=20000)
            cpage.wait_for_selector("text=Welcome, Service Recipient Corp", timeout=15000)
            cpage.wait_for_selector("text=BK-CL-001", timeout=15000)
            self.assertEqual(cpage.locator("text=—").count(), 0)
            self.assertEqual(client_errors, [], f"Client dashboard errors: {client_errors}")
        finally:
            client_ctx.close()

        # C. Commander flows: Role Builder catalog, Members & Access tabs, Compliance tabs, Org Profile -> Operating Units
        cdr_errors: list[str] = []
        cdr_ctx = self._create_authenticated_web_context(client_state, cdr_errors, is_commander=True)
        try:
            page = cdr_ctx.new_page()
            page.goto(f"{WEB_URL}/settings/roles", wait_until="domcontentloaded")
            page.wait_for_selector("h2:has-text('Roles & Permissions')", timeout=15000)
            page.get_by_role("button", name="Create Role").click()
            page.wait_for_selector("text=fleetcores:compliance_records:verify", timeout=15000)
            page.wait_for_selector("text=fleetcores:finance_rate_cards:create", timeout=15000)
            page.get_by_role("button", name="Cancel").click()

            page.goto(f"{WEB_URL}/settings/members", wait_until="domcontentloaded")
            page.wait_for_selector("input[aria-label='Search members']", timeout=15000)
            self.assertEqual(page.get_by_role("button", name="Drivers", exact=True).count(), 0)
            self.assertEqual(page.get_by_role("button", name="Vendors", exact=True).count(), 0)
            self.assertEqual(page.get_by_role("button", name="Clients", exact=True).count(), 0)
            page.get_by_role("button", name="Create Member & Login").click()
            page.wait_for_selector("text=Legal Name *", timeout=15000)
            page.wait_for_selector("text=Alt Phone (optional)", timeout=15000)
            page.wait_for_selector("text=Customize Permissions (Assign or Remove)", timeout=15000)
            page.get_by_role("button", name="Cancel").click()
            page.get_by_role("button", name="Bulk Create").click()
            page.wait_for_selector("text=Bulk Create Members", timeout=15000)
            page.wait_for_selector("text=Download Template", timeout=15000)
            page.get_by_role("button", name="Cancel").click()

            # In-app ManageMemberModal: Profile, Roles & Permissions, Security & Status
            page.wait_for_selector("text=E2E Driver One", timeout=15000)
            page.locator("tr:has-text('E2E Driver One') button[aria-label='Actions']").click()
            page.get_by_role("menuitem", name="Edit & Manage Access").click()
            page.wait_for_selector("text=Manage E2E Driver One", timeout=15000)
            page.get_by_label("Legal Name").fill("E2E Driver Updated")
            page.get_by_role("button", name="Save Profile").click()
            page.wait_for_selector("text=Manage E2E Driver Updated", timeout=15000)
            page.get_by_role("button", name="Roles & Permissions", exact=True).click()
            page.wait_for_selector("text=Permission Overrides", timeout=15000)
            page.get_by_role("button", name="fleetcores:finance_rate_cards:create").click()
            page.wait_for_selector("text=+granted", timeout=15000)
            page.get_by_role("button", name="Security & Status", exact=True).click()
            page.wait_for_selector("text=Suspend Member", timeout=15000)
            page.get_by_role("button", name="Suspend Member", exact=True).click()
            page.wait_for_selector("text=Reactivate Member", timeout=15000)
            page.get_by_role("button", name="Close", exact=True).click()
            page.wait_for_selector("tr:has-text('E2E Driver Updated'):has-text('suspended')", timeout=15000)

            page.goto(f"{WEB_URL}/compliance", wait_until="domcontentloaded")
            page.wait_for_selector("h2:has-text('Compliance & Party Management')", timeout=15000)
            page.get_by_role("button", name="Clients", exact=True).click()
            page.wait_for_selector("h1:has-text('Client Compliance & Management')", timeout=15000)

            page.goto(f"{WEB_URL}/orgprofile", wait_until="domcontentloaded")
            page.wait_for_selector("text=Manage Operating Units", timeout=15000)
            page.get_by_role("link", name="Manage Operating Units").click()
            page.wait_for_url("**/orgprofile/operating-units", timeout=15000)
            page.wait_for_selector("h1:has-text('Operating Units')", timeout=15000)
            self.assertEqual(cdr_errors, [], f"Commander flow errors: {cdr_errors}")
        finally:
            cdr_ctx.close()

    def test_06_finance_completeness_flows(self):
        self._require_playwright()
        state = _make_initial_state()
        errors: list[str] = []
        ctx = self._create_authenticated_web_context(state, errors, is_commander=True)
        try:
            page: Page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            # 1. Invoices: Mark Overdue + Adjustment History modal
            page.goto(f"{WEB_URL}/invoices", wait_until="domcontentloaded")
            page.wait_for_selector("text=INV-2026-0001", timeout=20000)
            page.get_by_role("button", name="Mark Overdue").click()
            page.wait_for_selector("tr:has-text('INV-2026-0001'):has-text('OVERDUE')", timeout=10000)

            page.locator("tr:has-text('INV-2026-0001') button[aria-label='Actions']").click()
            page.get_by_role("menuitem", name="Adjustment History").click()
            page.wait_for_selector("text=Adjustment Notes · INV-2026-0001", timeout=10000)
            page.wait_for_selector("text=CN-2026-0001 · CREDIT", timeout=10000)
            page.get_by_role("button", name="Close", exact=True).click()

            # 2. Payments: Customer filter, Reconciled column, Allocate modal
            page.goto(f"{WEB_URL}/payments", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Customer Payments')", timeout=20000)
            page.wait_for_selector("th:has-text('Reconciled')", timeout=10000)
            page.wait_for_selector("text=Unreconciled", timeout=10000)
            self.assertGreater(page.locator("select[aria-label='Filter by customer']").count(), 0)

            page.locator("tr:has-text('UTR-9001')").get_by_role("button", name="Allocate").click()
            page.wait_for_selector("text=Allocate Unallocated Balance · UTR-9001", timeout=10000)
            self._pick_option(
                page,
                page.locator("form button[aria-haspopup='listbox']", has_text="Select invoice").first,
                "INV-2026-0001",
            )
            page.locator("form input[placeholder='Amount']").first.fill("1200")
            page.get_by_role("button", name="Apply Allocations").click()
            page.wait_for_selector("tr:has-text('UTR-9001'):has-text('3800')", timeout=10000)
            self.assertEqual(state["invoices"][0]["status"], "PAID")

            # 3. Payables & Vendor Settlements: Create Manual Payable, Line Items, Cancel, VSS PDF
            page.goto(f"{WEB_URL}/payables", wait_until="domcontentloaded")
            page.wait_for_selector("text=PAY-VENDOR-001", timeout=20000)
            page.get_by_role("button", name="Create Payable").click()
            page.wait_for_selector("text=Create Manual Payable", timeout=10000)
            self._pick_option(
                page,
                page.locator("form button[aria-haspopup='listbox']", has_text="Choose vendor").first,
                "Alpha Fleet Vendors",
            )
            page.locator("form input[placeholder='PAY-MANUAL-001']").fill("PAY-MANUAL-001")
            page.locator("form input[placeholder='Description']").first.fill("Extra Toll Reimbursement")
            page.locator("form input[placeholder='Amt']").first.fill("250")
            page.locator("form button[type='submit']:has-text('Create Payable')").click()
            page.wait_for_selector("tr:has-text('PAY-MANUAL-001')", timeout=10000)

            page.locator("tr:has-text('PAY-MANUAL-001') button[aria-label='Actions']").click()
            page.get_by_role("menuitem", name="View Line Items").click()
            page.wait_for_selector("text=Payable Line Items · PAY-MANUAL-001", timeout=10000)
            page.wait_for_selector("text=Extra Toll Reimbursement", timeout=10000)
            page.get_by_role("button", name="Close", exact=True).click()

            page.locator("tr:has-text('PAY-MANUAL-001') button[aria-label='Actions']").click()
            page.get_by_role("menuitem", name="Cancel Payable").click()
            page.wait_for_selector("text=Cancel Payable · PAY-MANUAL-001", timeout=10000)
            page.locator("form button[type='submit']:has-text('Cancel Payable')").click()
            page.wait_for_selector("tr:has-text('PAY-MANUAL-001'):has-text('CANCELLED')", timeout=10000)

            page.goto(f"{WEB_URL}/vendor-settlements", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Vendor Settlement Statements')", timeout=20000)
            page.wait_for_selector("text=VSS-2026-0001", timeout=10000)
            with page.expect_popup() as popup_info:
                page.locator("tr:has-text('VSS-2026-0001')").get_by_role("button", name="PDF").click()
            popup = popup_info.value
            popup.close()

            # 4. Expenses: Receipt column + Log Expense pickers
            page.goto(f"{WEB_URL}/expenses", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Expenses')", timeout=20000)
            page.wait_for_selector("a:has-text('Receipt')", timeout=10000)
            page.get_by_role("button", name="Log Expense").click()
            page.wait_for_selector("form:has-text('-- Unlinked / Select Duty --')", timeout=10000)
            page.wait_for_selector("form:has-text('-- Any Vehicle --')", timeout=10000)
            page.wait_for_selector("form:has-text('-- Any Driver --')", timeout=10000)
            page.get_by_role("button", name="Cancel").click()

            # 5. Toll Statements: Reconcile button & summary banner
            page.goto(f"{WEB_URL}/toll-statements", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Toll statements')", timeout=20000)
            page.wait_for_selector("text=fastag-dec-2026.csv", timeout=10000)
            page.locator("tr:has-text('fastag-dec-2026.csv')").get_by_role("button", name="Reconcile").click()
            page.wait_for_selector(
                "text=Reconciliation (RECONCILED): 3/4 matched · 2 newly synced · 1 duplicates · 1 unmatched",
                timeout=10000,
            )

            self.assertEqual(page_errors, [], f"Uncaught finance page errors: {page_errors}")
            self.assertEqual(errors, [], f"Web finance errors: {errors}")
        finally:
            ctx.close()

    def test_07_vendor_required_vendor_history_and_vendor_only_settlements(self):
        self._require_playwright()
        state = _make_initial_state()
        errors: list[str] = []
        ctx = self._create_authenticated_web_context(state, errors, is_commander=True)
        try:
            page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # 1. Vehicles: Vendor is required, no "Self Owned" option
            page.goto(f"{WEB_URL}/compliance/vehicles", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Vehicle Compliance')", timeout=20000)
            page.get_by_role("button", name="Add Vehicle").click()
            page.wait_for_selector("text=Vendor Zolexora ID *", timeout=10000)
            self.assertEqual(page.locator("text=Self Owned").count(), 0)
            page.get_by_role("button", name="Cancel").click()

            # 2. Vendors: History tab renders before/after audit diff
            page.goto(f"{WEB_URL}/compliance/vendors", wait_until="domcontentloaded")
            page.wait_for_selector("text=Alpha Fleet Vendors", timeout=20000)
            row = page.locator("tr:has-text('Alpha Fleet Vendors')").first
            row.get_by_role("button").last.click()
            page.get_by_role("menuitem", name="View").click()
            page.get_by_role("button", name="History").click()
            page.wait_for_selector("text=VENDOR UPDATED", timeout=10000)
            page.wait_for_selector("text=HDFC Bank", timeout=10000)

            # 3. Vendor Settlements: Vendor-only statement modal (no Driver selector)
            page.goto(f"{WEB_URL}/vendor-settlements", wait_until="domcontentloaded")
            page.wait_for_selector("h1:has-text('Vendor Settlement Statements')", timeout=20000)
            page.get_by_role("button", name="Generate Statement").click()
            page.wait_for_selector("text=Select Vendor *", timeout=10000)
            self.assertEqual(page.locator("form button:has-text('driver')").count(), 0)
            page.get_by_role("button", name="Cancel").click()

            self.assertEqual(page_errors, [], f"Uncaught page errors: {page_errors}")
            self.assertEqual(errors, [], f"Web errors: {errors}")
        finally:
            ctx.close()


if __name__ == "__main__":
    unittest.main()
