import { NextRequest, NextResponse } from 'next/server';

const COOKIE_NAME = 'admincore_session';
const PUBLIC_PATHS = new Set(['/auth/start', '/auth/callback']);

function publicOrigin(request: NextRequest): string {
  const proto = (request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(/:$/, ''))
    .split(',')[0]
    .trim();
  const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || request.nextUrl.host)
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.has(pathname)) return NextResponse.next();

  const token = request.cookies.get(COOKIE_NAME)?.value;
  if (!token) return redirectToSignIn(request);

  const authUrl = process.env.AUTH_SERVICE_PUBLIC_URL?.trim();
  if (!authUrl) return NextResponse.json({ error: 'Admin authentication is unavailable.' }, { status: 503 });

  try {
    const response = await fetch(`${authUrl.replace(/\/+$/, '')}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401 || response.status === 403) return redirectToSignIn(request);
    if (!response.ok) return NextResponse.json({ error: 'Admin authentication is temporarily unavailable.' }, { status: 503 });
    const session = await response.json();
    if (session?.user?.is_platform_admin !== true) return redirectToSignIn(request);
    return NextResponse.next();
  } catch {
    return NextResponse.json({ error: 'Admin authentication is temporarily unavailable.' }, { status: 503 });
  }
}

function redirectToSignIn(request: NextRequest) {
  const destination = new URL('/auth/start', publicOrigin(request));
  const response = NextResponse.redirect(destination);
  response.cookies.delete(COOKIE_NAME);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
};
