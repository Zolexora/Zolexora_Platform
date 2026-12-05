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
                        ActionDef(code="create", name="Create Booking"),
                        ActionDef(code="edit", name="Edit Booking"),
                        ActionDef(code="cancel", name="Cancel Booking"),
                    ]
                ),
                PageDef(
                    code="dispatch",
                    name="Dispatch",
                    actions=[
                        ActionDef(code="view", name="View Dispatch"),
                        ActionDef(code="assign", name="Assign Resources"),
                    ]
                ),
                PageDef(
                    code="duties",
                    name="Duties",
                    actions=[
                        ActionDef(code="view", name="View Duties"),
                        ActionDef(code="edit", name="Update Duty Status"),
                    ]
                ),
                PageDef(
                    code="tracking",
                    name="Live GPS Tracking",
                    actions=[
                        ActionDef(code="view", name="View Live Vehicle Tracking"),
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
                        ActionDef(code="create", name="Add Vehicle"),
                        ActionDef(code="edit", name="Edit Vehicle"),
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
                    ]
                ),
                PageDef(
                    code="vendor_payments",
                    name="Vendor Payments",
                    actions=[
                        ActionDef(code="view", name="View Vendor Payments"),
                        ActionDef(code="process", name="Process Payment"),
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
