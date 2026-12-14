from pydantic import BaseModel
from typing import List

class ActionDef(BaseModel):
    code: str
    name: str

class PageDef(BaseModel):
    code: str
    name: str
    actions: List[ActionDef]

class ModuleDef(BaseModel):
    code: str
    name: str
    pages: List[PageDef]

class AppDef(BaseModel):
    code: str
    name: str
    modules: List[ModuleDef]

# The Canonical Capability Registry
# This is the authoritative source of truth for all FleetCores capabilities.
FLEETCORES_CAPABILITY_REGISTRY = AppDef(
    code="fleetcores",
    name="Zolexora FleetCores",
    modules=[
        ModuleDef(
            code="operations",
            name="Operations",
            pages=[
                PageDef(
                    code="routes",
                    name="Routes",
                    actions=[
                        ActionDef(code="view", name="View Routes"),
                        ActionDef(code="create", name="Create Route"),
                        ActionDef(code="edit", name="Edit Route"),
                        ActionDef(code="cancel", name="Cancel Route"),
                    ]
                ),
                PageDef(
                    code="bookings",
                    name="Bookings",
                    actions=[
                        ActionDef(code="view", name="View Bookings"),
                        ActionDef(code="create", name="Create & Import Bookings"),
                        ActionDef(code="edit", name="Edit Bookings"),
                        ActionDef(code="confirm", name="Confirm Bookings"),
                        ActionDef(code="cancel", name="Cancel Bookings"),
                    ]
                ),
                PageDef(
                    code="dispatch",
                    name="Dispatch Board",
                    actions=[
                        ActionDef(code="view", name="View Dispatch Board"),
                        ActionDef(code="assign", name="Assign Resources"),
                    ]
                ),
                PageDef(
                    code="duties",
                    name="Duties",
                    actions=[
                        ActionDef(code="view", name="View Duties"),
                        ActionDef(code="create", name="Create Duties"),
                        ActionDef(code="assign", name="Assign Vehicle & Driver to Duties"),
                        ActionDef(code="edit", name="Edit Duties & Update Status"),
                        ActionDef(code="dispatch", name="Dispatch Duties"),
                        ActionDef(code="complete", name="Complete Duties & POD"),
                        ActionDef(code="cancel", name="Cancel Duties"),
                    ]
                ),
                PageDef(
                    code="vehicle_driver_assignments",
                    name="Driver-Vehicle Pairing",
                    actions=[
                        ActionDef(code="view", name="View Driver-Vehicle Pairings"),
                        ActionDef(code="assign", name="Assign & Edit Vehicle-Driver Pairings"),
                    ]
                ),
                PageDef(
                    code="trips",
                    name="Trips & POD",
                    actions=[
                        ActionDef(code="view", name="View Trips"),
                        ActionDef(code="create", name="Start Trips"),
                        ActionDef(code="complete", name="Complete Trips & POD"),
                    ]
                ),
                PageDef(
                    code="rosters",
                    name="Shift Rosters",
                    actions=[
                        ActionDef(code="access", name="Open Recurring Schedules"),
                        ActionDef(code="view", name="View Shift Rosters"),
                        ActionDef(code="create", name="Create Shift Rosters"),
                        ActionDef(code="edit", name="Edit Shift Rosters"),
                    ]
                ),
                PageDef(
                    code="tracking",
                    name="Live GPS Tracking",
                    actions=[
                        ActionDef(code="view", name="View Live Vehicle Tracking"),
                        ActionDef(code="create", name="Send GPS Tracking Updates"),
                    ]
                ),
                PageDef(
                    code="services",
                    name="Services & Master Sheet",
                    actions=[
                        ActionDef(code="view", name="View Services"),
                        ActionDef(code="create", name="Create Service"),
                        ActionDef(code="edit", name="Edit Service"),
                    ]
                ),
                PageDef(
                    code="devices",
                    name="GPS Devices",
                    actions=[
                        ActionDef(code="view", name="View GPS Devices"),
                        ActionDef(code="manage", name="Manage GPS Devices"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="fleet",
            name="Fleet",
            pages=[
                PageDef(
                    code="vehicles",
                    name="Vehicles",
                    actions=[
                        ActionDef(code="view", name="View Vehicles"),
                        ActionDef(code="view_all", name="View All Fleet Vehicles (Across Units)"),
                        ActionDef(code="create", name="Add Vehicle"),
                        ActionDef(code="edit", name="Edit Vehicle"),
                        ActionDef(code="transfer_request", name="Request Vehicle Unit Transfer"),
                        ActionDef(code="transfer_approve", name="Approve Vehicle Unit Transfers"),
                    ]
                ),
                PageDef(
                    code="drivers",
                    name="Drivers",
                    actions=[
                        ActionDef(code="view", name="View Drivers"),
                        ActionDef(code="create", name="Add Driver"),
                        ActionDef(code="edit", name="Edit Driver"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="crm",
            name="Organizational FleetCores Data",
            pages=[
                PageDef(
                    code="operating_units",
                    name="Operating Units",
                    actions=[
                        ActionDef(code="view", name="View OUs"),
                        ActionDef(code="create", name="Add OU"),
                        ActionDef(code="edit", name="Edit OU"),
                    ]
                ),
                PageDef(
                    code="clients",
                    name="Clients",
                    actions=[
                        ActionDef(code="view", name="View Clients"),
                        ActionDef(code="create", name="Add Client"),
                        ActionDef(code="edit", name="Edit Client"),
                    ]
                ),
                PageDef(
                    code="vendors",
                    name="Vendors",
                    actions=[
                        ActionDef(code="view", name="View Vendors"),
                        ActionDef(code="create", name="Add Vendor"),
                        ActionDef(code="edit", name="Edit Vendor"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="finance",
            name="Finance",
            pages=[
                PageDef(
                    code="billing",
                    name="Billing",
                    actions=[
                        ActionDef(code="view", name="View Billing"),
                        ActionDef(code="generate", name="Generate Invoice"),
                        ActionDef(code="finalize", name="Finalize Invoice"),
                        ActionDef(code="cancel", name="Cancel Invoice"),
                        ActionDef(code="adjust", name="Issue Invoice Adjustment"),
                    ]
                ),
                PageDef(
                    code="vendor_payments",
                    name="Vendor Payments",
                    actions=[
                        ActionDef(code="view", name="View Vendor Payments"),
                        ActionDef(code="record_payment", name="Record Customer Payment"),
                        ActionDef(code="reconcile_statement", name="Reconcile Bank Statement"),
                        ActionDef(code="create_payable", name="Create Vendor Payable"),
                        ActionDef(code="approve_payable", name="Approve Vendor Payable"),
                        ActionDef(code="settle_payable", name="Record Vendor Payment"),
                        ActionDef(code="generate_statement", name="Generate Vendor Settlement Statement"),
                    ]
                ),
                PageDef(
                    code="rate_cards",
                    name="Rate Cards",
                    actions=[
                        ActionDef(code="view", name="View Rate Cards"),
                        ActionDef(code="create", name="Create Rate Card"),
                        ActionDef(code="edit", name="Edit Rate Card"),
                    ]
                ),
                PageDef(
                    code="expenses",
                    name="Expenses",
                    actions=[
                        ActionDef(code="view", name="View Expenses"),
                        ActionDef(code="create", name="Create Expense"),
                        ActionDef(code="approve", name="Approve Expense"),
                    ]
                ),
                PageDef(
                    code="toll_statements",
                    name="Toll Statements",
                    actions=[
                        ActionDef(code="view", name="View Toll Statements"),
                        ActionDef(code="upload", name="Upload Toll Statements"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="compliance",
            name="Compliance & Safety",
            pages=[
                PageDef(
                    code="records",
                    name="Compliance Records & Rules",
                    actions=[
                        ActionDef(code="view", name="View Compliance"),
                        ActionDef(code="verify", name="Verify Compliance Records"),
                        ActionDef(code="override", name="Override / Waive Compliance"),
                        ActionDef(code="manage_rules", name="Manage Compliance Rules"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="reports",
            name="Reports",
            pages=[
                PageDef(
                    code="operations",
                    name="Operations Reports",
                    actions=[
                        ActionDef(code="view", name="View Reports"),
                        ActionDef(code="export", name="Export Reports"),
                    ]
                ),
                PageDef(
                    code="sla_safety",
                    name="Corporate SLA & Night-Shift Safety Audit",
                    actions=[
                        ActionDef(code="view", name="View SLA & Safety Audit"),
                        ActionDef(code="export", name="Export SLA & Safety Audit"),
                    ]
                ),
                PageDef(
                    code="finance",
                    name="Finance Reports",
                    actions=[
                        ActionDef(code="view", name="View Reports"),
                        ActionDef(code="export", name="Export Reports"),
                    ]
                )
            ]
        ),
        ModuleDef(
            code="identity",
            name="Identity & Access",
            pages=[
                PageDef(
                    code="users",
                    name="Users & Roles",
                    actions=[
                        ActionDef(code="view", name="View Users"),
                        ActionDef(code="manage", name="Manage Users & Roles"),
                    ]
                )
            ]
        )
    ]
)
