function getDevelopmentApiTarget() {
  const value = process.env.ADMINCORE_API_PROXY_TARGET;
  if (!value) {
    throw new Error('ADMINCORE_API_PROXY_TARGET is not set in Infisical for Admincore.');
  }

  let target;
  try {
    target = new URL(value);
  } catch {
    throw new Error('ADMINCORE_API_PROXY_TARGET must be an absolute local API origin from Infisical.');
  }
  if (!['localhost', '127.0.0.1'].includes(target.hostname) || !target.port ||
    !['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
    !['', '/'].includes(target.pathname) || target.search || target.hash) {
    throw new Error('ADMINCORE_API_PROXY_TARGET must be a loopback HTTP(S) origin with an explicit port.');
  }
  return target.origin;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none';" },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    }];
  },
  // Local API routing is configured in Infisical; production routes /api through nginx.
  async rewrites() {
    if (process.env.NODE_ENV !== 'development') return [];
    return [{ source: '/api/:path*', destination: `${getDevelopmentApiTarget()}/api/:path*` }];
  },
};

module.exports = nextConfig;
