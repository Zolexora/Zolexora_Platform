"""Write role-specific CRM data into the shared Party and PartyProfile tables."""
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import func, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.crm.clients.models import Party, PartyProfile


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
        profile_map.update({"payment_terms_days": "payment_terms_days", "credit_limit": "credit_limit", "is_zolexora_user": "is_zolexora_user", "zolexora_org_id": "zolexora_org_id"})
    else:
        profile_map.update({"vendor_type": "vendor_type", "bank_account_name": "bank_account_name", "bank_account_number": "bank_account_number", "bank_ifsc": "bank_ifsc", "bank_name": "bank_name"})
    profile_values = {target: values[source] for source, target in profile_map.items() if source in selected and source in values}
    party_table = Party.__table__
    profile_table = PartyProfile.__table__
    now = datetime.now(timezone.utc)

    if only is None:
        if role == "client":
            profile_values.setdefault("payment_terms_days", 30)
            profile_values.setdefault("credit_limit", 0)
            profile_values.setdefault("client_status", "ACTIVE")
            profile_values.setdefault("is_zolexora_user", False)
        else:
            profile_values.setdefault("vendor_status", "ACTIVE")
        party_insert = insert(party_table).values(id=party_id, organisation_id=organisation_id, created_at=now, updated_at=now, **party_values)
        party_set = {
            key: getattr(party_insert.excluded, key) if key == "name" else func.coalesce(getattr(party_insert.excluded, key), party_table.c[key])
            for key in party_values
        }
        await db.execute(party_insert.on_conflict_do_update(
            index_elements=[party_table.c.id],
            set_={**party_set, "updated_at": now},
            where=party_table.c.organisation_id == organisation_id,
        ))
        role_flag = f"is_{role}"
        profile_insert = insert(profile_table).values(
            id=party_id, organisation_id=organisation_id, is_client=role == "client", is_vendor=role == "vendor",
            created_at=now, updated_at=now, **profile_values,
        )
        profile_set = {
            key: func.coalesce(getattr(profile_insert.excluded, key), profile_table.c[key])
            if key in {"zolexora_id", "gstin", "pan"}
            else getattr(profile_insert.excluded, key)
            for key in profile_values
        }
        await db.execute(profile_insert.on_conflict_do_update(
            index_elements=[profile_table.c.id],
            set_={role_flag: True, **profile_set, "updated_at": now},
            where=profile_table.c.organisation_id == organisation_id,
        ))
        return

    if party_values:
        await db.execute(update(party_table).where(
            party_table.c.id == party_id, party_table.c.organisation_id == organisation_id,
        ).values(**party_values, updated_at=now))
    if profile_values:
        await db.execute(update(profile_table).where(
            profile_table.c.id == party_id, profile_table.c.organisation_id == organisation_id,
            getattr(profile_table.c, f"is_{role}").is_(True),
        ).values(**profile_values, updated_at=now))
