# These imports deliberately register every declarative model in Base.metadata.
# ruff: noqa: F401
from app.db.base import Base
from app.modules.core.platform.models import (
    TenantDatabaseRegistry,
    OrganisationDatabaseAssignment,
    TenantMongodbRegistry,
    OrganisationMongodbAssignment,
    OrganisationStorageAssignment,
    PlatformAuditLog,
    ProviderType,
    RegistryStatus,
    TenantMigrationJob,
    MigrationStatus
)
from app.modules.identity.organisations.models import Organisation, OrganisationStatus, OrganisationType
from app.modules.identity.users.models import Profile
from app.modules.identity.roles.models import (
    PlatformRoleTemplate,
    PlatformRoleTemplatePermission,
    OrganisationRole,
    OrganisationRoleVersion,
    OrganisationRolePermission,
    RoleAssignment,
    UserPermissionOverride,
    RoleStatus,
    RoleSource,
    OverrideType,
)
from app.modules.identity.organisations.membership_models import OrganisationMember, MemberStatus, OrganisationInvitation

from app.modules.core.customization.models import (
    OrganisationApplication,
    ApplicationType,
    ApplicationStatus,
    ConfigType,
    ApplicationModule,
    ApplicationPage,
    ApplicationAction,
    ApplicationConfiguration,
    ApplicationWorkflow,
    ApplicationRule,
    ApplicationForm,
    ApplicationReport,
    ApplicationApproval
)

from app.modules.operations.operating_units.models import (
    OperatingUnit,
    OperatingUnitLocation,
    OperatingUnitMember,
    OperatingUnitStatus
)
from app.modules.fleet.vehicles.models import Vehicle, VehicleTransferRequest
from app.modules.fleet.drivers.models import Driver
from app.modules.core.audit.models import AuditLog
from app.modules.core.compliance.models import ComplianceRequirement, ComplianceRecord, ComplianceVerification
from app.modules.crm.clients.models import (
    Party,
    PartyProfile,
    Client,
    PartyLocation,
    PartyOperatingUnit,
    OperatingUnitsHistory,
    ClientLocation,
    ClientOperatingUnit,
    ClientLocationOUHistory,
    ClientStatus,
)
from app.modules.crm.customers.models import Customer
from app.modules.crm.vendors.models import Vendor, VendorStatus, VendorType
from app.modules.finance.billing.models import (
    BillingRecord,
    FinancialSnapshot,
    FinancialSnapshotLine,
    RateCard,
    RateCardRule,
    RateCardVersion,
)
from app.modules.finance.expenses.models import Expense
from app.modules.finance.invoices.models import (
    FinancialAdjustmentNote,
    FinancialAdjustmentNoteLine,
    FinancialAdjustmentNoteTaxLine,
    Invoice,
    InvoiceLine,
    InvoiceTaxLine,
)
from app.modules.finance.payables.models import Payable, PayableLine, Settlement, PartySettlementStatement, VendorSettlementStatement
from app.modules.finance.payments.models import Payment, PaymentAllocation, PaymentEvent
from app.modules.finance.pl.models import FinancialAuditLog, FinancialPeriod
from app.modules.finance.toll_statements.models import TollStatement
from app.modules.operations.bookings.models import Booking, BookingSequence
from app.modules.operations.bookings.export_templates import BookingExportTemplate
from app.modules.operations.duties.models import Duty, DutyAssignment
from app.modules.operations.ride_requests.models import RideRequest
from app.modules.operations.trips.models import Trip, TripEvent, TripSequence
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment

__all__ = [
    "Base",
    "Vehicle",
    "Driver",
    "TenantDatabaseRegistry",
    "OrganisationDatabaseAssignment",
    "TenantMongodbRegistry",
    "OrganisationMongodbAssignment",
    "OrganisationStorageAssignment",
    "PlatformAuditLog",
    "ProviderType",
    "RegistryStatus",
    "TenantMigrationJob",
    "MigrationStatus",
    "Organisation",
    "OrganisationStatus",
    "OrganisationType",
    "Profile",
    # Prompt 07: RBAC
    "PlatformRoleTemplate",
    "PlatformRoleTemplatePermission",
    "OrganisationRole",
    "OrganisationRoleVersion",
    "OrganisationRolePermission",
    "RoleAssignment",
    "UserPermissionOverride",
    "RoleStatus",
    "RoleSource",
    "OverrideType",
    # Membership
    "OrganisationMember",
    "MemberStatus",
    "OrganisationInvitation",
    # Customization
    "OrganisationApplication",
    "ApplicationType",
    "ApplicationStatus",
    "ConfigType",
    "ApplicationModule",
    "ApplicationPage",
    "ApplicationAction",
    "ApplicationConfiguration",
    "ApplicationWorkflow",
    "ApplicationRule",
    "ApplicationForm",
    "ApplicationReport",
    "ApplicationApproval",
    "OperatingUnit",
    "OperatingUnitLocation",
    "OperatingUnitMember",
    "OperatingUnitStatus"
]

__all__.extend([
    "Client",
    "Party",
    "PartyProfile",
    "ClientLocation",
    "ClientOperatingUnit",
    "ClientLocationOUHistory",
    "PartyLocation",
    "PartyOperatingUnit",
    "OperatingUnitsHistory",
    "ClientStatus",
    "Vendor",
    "VendorStatus",
    "VendorType"
])
__all__.extend([
    "AuditLog", "Customer", "Booking", "BookingSequence", "RideRequest", "Duty", "DutyAssignment", "Trip", "TripEvent", "TripSequence", "VehicleDriverAssignment",
    "BillingRecord", "FinancialSnapshot", "FinancialSnapshotLine", "RateCard", "RateCardVersion", "RateCardRule",
    "Expense", "Invoice", "InvoiceLine", "InvoiceTaxLine",
    "FinancialAdjustmentNote", "FinancialAdjustmentNoteLine", "FinancialAdjustmentNoteTaxLine",
    "Payable", "PayableLine", "Settlement", "PartySettlementStatement", "VendorSettlementStatement",
    "Payment", "PaymentAllocation", "PaymentEvent", "FinancialPeriod", "FinancialAuditLog",
    "TollStatement",
    "ComplianceRequirement", "ComplianceRecord", "ComplianceVerification",
])
