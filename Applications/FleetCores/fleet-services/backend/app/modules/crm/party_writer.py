"""Write role-specific CRM data into the unified Party table."""
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import func, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.crm.clients.models import Party


_PARTY_FIELDS = {"name", "contact_person", "email", "phone", "address", "billing_address"}


async def save_party_role(
    db: AsyncSession,
    *,
    role: str,
    organisation_id: UUID,
    party_id: UUID,
    values: dict[str, Any],
    only: set[str] | None = None,
) -> None:
    """Insert or update one role while preserving the Party's other role."""
    if role not in {"client", "vendor"}:
        raise ValueError(f"Unsupported Party role: {role}")
    selected = set(values) if only is None else set(only)
    party_values = {key: values[key] for key in selected & _PARTY_FIELDS if key in values}
    profile_map = {
        "zolexora_id": "zolexora_id",
        f"{role}_code": f"{role}_code",
        "gstin": "gstin",
        "pan": "pan",
        "notes": f"{role}_notes",
        "status": f"{role}_status",
    }
    if role == "client":
        profile_map.update({
            "payment_terms_days": "payment_terms_days",
            "credit_limit": "credit_limit",
            "is_zolexora_user": "is_zolexora_user",
            "zolexora_org_id": "zolexora_org_id",
        })
    else:
        profile_map.update({
            "vendor_type": "vendor_type",
            "bank_account_name": "bank_account_name",
            "bank_account_number": "bank_account_number",
            "bank_ifsc": "bank_ifsc",
            "bank_name": "bank_name",
        })
    role_values = {target: values[source] for source, target in profile_map.items() if source in selected and source in values}
    party_table = Party.__table__
    now = datetime.now(timezone.utc)

    if only is None:
        if role == "client":
            role_values.setdefault("payment_terms_days", 30)
            role_values.setdefault("credit_limit", 0)
            role_values.setdefault("client_status", "ACTIVE")
            role_values.setdefault("is_zolexora_user", False)
        else:
            role_values.setdefault("vendor_status", "ACTIVE")
        role_flag = f"is_{role}"
        merged_values = {**party_values, **role_values}
        stmt = insert(party_table).values(
            id=party_id,
            organisation_id=organisation_id,
            is_client=role == "client",
            is_vendor=role == "vendor",
            created_at=now,
            updated_at=now,
            **merged_values,
        )
        coalesce_keys = (_PARTY_FIELDS - {"name"}) | {"zolexora_id", "gstin", "pan"}
        set_map = {
            key: func.coalesce(getattr(stmt.excluded, key), party_table.c[key])
            if key in coalesce_keys
            else getattr(stmt.excluded, key)
            for key in merged_values
        }
        await db.execute(stmt.on_conflict_do_update(
            index_elements=[party_table.c.id],
            set_={role_flag: True, **set_map, "updated_at": now},
            where=party_table.c.organisation_id == organisation_id,
        ))
        return

    update_values = {**party_values, **role_values}
    if update_values:
        await db.execute(update(party_table).where(
            party_table.c.id == party_id,
            party_table.c.organisation_id == organisation_id,
            getattr(party_table.c, f"is_{role}").is_(True),
        ).values(**update_values, updated_at=now))
