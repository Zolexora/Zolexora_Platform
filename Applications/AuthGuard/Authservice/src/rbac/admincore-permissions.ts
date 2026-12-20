import type { FastifyRequest } from "fastify";
import { AppError } from "../plugins/error-handler.js";

export const ADMINCORE_PERMISSION = {
  accountsRead: "admincore:accounts:read",
  accountsManage: "admincore:accounts:manage",
  connectionsRead: "admincore:connections:read",
  connectionsManage: "admincore:connections:manage",
  telemetryRead: "admincore:telemetry:read",
  telemetryManage: "admincore:telemetry:manage",
  storageRead: "admincore:storage:read",
  storageWrite: "admincore:storage:write",
  emailRead: "admincore:email:read",
  emailSend: "admincore:email:send",
  emailManage: "admincore:email:manage",
  identityRead: "admincore:identity:read",
  identityReview: "admincore:identity:review",
  identityDocuments: "admincore:identity:documents",
  identitySettingsRead: "admincore:identity:settings:read",
  identityConfigure: "admincore:identity:configure",
  catalogRead: "admincore:catalog:read",
  catalogManage: "admincore:catalog:manage",
  auditRead: "admincore:audit:read",
  adminsManage: "admincore:admins:manage",
} as const;

export type AdmincorePermission = typeof ADMINCORE_PERMISSION[keyof typeof ADMINCORE_PERMISSION];
type AdmincoreIdentity = {
  is_platform_admin?: boolean;
  role?: string;
  permissions?: string[];
};

const allPermissions = new Set<AdmincorePermission>(Object.values(ADMINCORE_PERMISSION));
const rolePermissions: Record<string, ReadonlySet<AdmincorePermission>> = {
  superadmin: allPermissions,
  operations_admin: new Set([
    ADMINCORE_PERMISSION.accountsRead,
    ADMINCORE_PERMISSION.accountsManage,
    ADMINCORE_PERMISSION.connectionsRead,
    ADMINCORE_PERMISSION.connectionsManage,
    ADMINCORE_PERMISSION.telemetryRead,
    ADMINCORE_PERMISSION.telemetryManage,
    ADMINCORE_PERMISSION.storageRead,
    ADMINCORE_PERMISSION.storageWrite,
  ]),
  security_reviewer: new Set([
    ADMINCORE_PERMISSION.identityRead,
    ADMINCORE_PERMISSION.identityReview,
    ADMINCORE_PERMISSION.identityDocuments,
    ADMINCORE_PERMISSION.auditRead,
  ]),
  security_config_admin: new Set([
    ADMINCORE_PERMISSION.identitySettingsRead,
    ADMINCORE_PERMISSION.identityConfigure,
    ADMINCORE_PERMISSION.catalogRead,
    ADMINCORE_PERMISSION.catalogManage,
  ]),
  email_operator: new Set([
    ADMINCORE_PERMISSION.emailRead,
    ADMINCORE_PERMISSION.emailSend,
    ADMINCORE_PERMISSION.emailManage,
  ]),
  auditor: new Set([ADMINCORE_PERMISSION.auditRead]),
};

export function hasAdmincorePermission(
  user: AdmincoreIdentity | undefined,
  permission: AdmincorePermission,
): boolean {
  return effectiveAdmincorePermissions(user).includes(permission);
}

export function effectiveAdmincorePermissions(
  user: AdmincoreIdentity | undefined,
): AdmincorePermission[] {
  if (!user?.is_platform_admin) return [];
  const ceiling = rolePermissions[user.role ?? ""];
  const grants = user.permissions;
  if (!ceiling || !Array.isArray(grants)) return [];
  return [...ceiling].filter((permission) => grants.includes("*") || grants.includes(permission));
}

export function isFullPlatformAdmin(user: FastifyRequest["user"] | undefined): boolean {
  return user?.is_platform_admin === true
    && user.role === "superadmin"
    && Array.isArray(user.permissions)
    && user.permissions.includes("*");
}

export function requireAdmincorePermission(req: FastifyRequest, permission: AdmincorePermission): void {
  if (!hasAdmincorePermission(req.user, permission)) {
    throw new AppError({ statusCode: 403, code: "AUTH_FORBIDDEN", message: "Admincore permission is not granted." });
  }
}
