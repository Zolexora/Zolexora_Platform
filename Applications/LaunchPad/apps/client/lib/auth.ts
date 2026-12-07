import { createZolexoraAuth, type ZolexoraUser, type StoredZolexoraUser } from '@zolexora/user-auth-zolexora'
import { createNextAuthHelpers } from '@zolexora/user-auth-zolexora/next'
import { SESSION_COOKIE_NAME } from '@/lib/auth-constants'

export type { ZolexoraUser, StoredZolexoraUser }
export { SESSION_COOKIE_NAME }

// Required env vars (set in Infisical):
//   ZOLEXORA_AUTHENTICATION_DATABASE_URL
//   APP_SUITE_AUTH_APP_URL
// Email: ADMINCORE_EMAIL_ROUTER_URL + ADMINCORE_EMAIL_PRODUCT_KEY, or
//        ZOLEXORA_PRODUCTION_RESEND_API_KEY + AUTH_FROM_EMAIL.
const globalForAuth = globalThis as unknown as {
  zolexoraAuth?: ReturnType<typeof createZolexoraAuth>
}

export function getZolexoraAuth() {
  if (!globalForAuth.zolexoraAuth) {
    globalForAuth.zolexoraAuth = createZolexoraAuth({
      // Infisical key is APP_SUITE_AUTH_APP_URL; package reads AUTH_APP_URL by default
      appUrl: process.env.APP_SUITE_AUTH_APP_URL,
    })
  }
  return globalForAuth.zolexoraAuth
}

// getCurrentUser() lives in @zolexora/user-auth-zolexora/next — lazy evaluated
export const { getCurrentUser } = createNextAuthHelpers(
  getZolexoraAuth,
  SESSION_COOKIE_NAME,
)
