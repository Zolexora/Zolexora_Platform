"""Remove legacy roleless members and revoke unsupported pending invitations."""

from alembic import op


revision = "i10000000082"
down_revision = "i10000000081"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Commander is a separate, full-access authority and intentionally has no RoleAssignment.
    # Remove other memberships that cannot resolve to an active organization role.
    op.execute(
        """
        DELETE FROM public.organisation_members AS member
        WHERE member.is_commander IS FALSE
          AND NOT EXISTS (
              SELECT 1
              FROM public.role_assignments AS assignment
              JOIN public.organisation_roles AS role
                ON role.id = assignment.role_id
               AND role.organisation_id = assignment.organisation_id
              WHERE assignment.member_id = member.id
                AND assignment.organisation_id = member.organisation_id
                AND assignment.is_active IS TRUE
                AND role.status = 'ACTIVE'
          )
        """
    )

    # These rows were never emailed and cannot be accepted by the application.
    op.execute(
        "UPDATE public.organisation_invitations SET status = 'REVOKED' WHERE status = 'PENDING'"
    )


def downgrade() -> None:
    # Deleted memberships cannot be reconstructed safely from role assignment data.
    pass
