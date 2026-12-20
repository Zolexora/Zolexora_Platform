export interface AdmincoreAccess {
  role: string | null;
  permissions: string[];
}

export function pagePermission(pathname: string): string[] | null {
  if (pathname === '/') return ['admincore:telemetry:read', 'admincore:accounts:read'];
  if (pathname === '/databases') return ['admincore:telemetry:read'];
  if (pathname === '/accounts') return ['admincore:accounts:read'];
  if (pathname === '/email') return ['admincore:email:read'];
  if (pathname === '/verifications') return ['admincore:identity:read'];
  if (pathname === '/verification-documents' || pathname === '/activity-groups') {
    return ['admincore:identity:settings:read'];
  }
  if (pathname === '/catalog') return ['admincore:catalog:read'];
  if (pathname === '/admin-audit') return ['admincore:audit:read'];
  if (pathname === '/users') return ['admincore:admins:manage'];
  return null;
}
