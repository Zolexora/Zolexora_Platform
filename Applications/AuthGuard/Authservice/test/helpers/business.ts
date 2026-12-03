import { SEED, TEST_PASSWORDS } from "./in-memory-auth.repository.js";
import { TURNSTILE, testTokens } from "./fakes.js";
import { FastifyInstance } from "fastify";

export const ACCOUNTS = {
  consumer: { id: SEED.ids.consumer, zx: SEED.consumerZxId, email: "consumer@clarityfi.app" },
  defaultOrg: { id: SEED.ids.defaultOrg, zx: SEED.defaultOrg, email: "ops@zolexora-logistics.com" },
  secondOrg: { id: SEED.ids.secondOrg, zx: SEED.secondOrg, email: "ops@express-cargo.com" },
  dispatcher: { id: SEED.ids.dispatcher, zx: SEED.dispatcherZxId, email: "dispatcher@zolexora.com", org: SEED.defaultOrg },
};

export const adminAuth = () => ({
  authorization: `Bearer ${testTokens().signJwt({ uid: SEED.ids.admin, is_platform_admin: true, type: "platform_admin" })}`,
});

export async function loginAs(app: FastifyInstance, identifier: string, password = TEST_PASSWORDS.standard, product?: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: product ? { "x-target-product": product } : {},
    payload: { identifier, password, ...(product ? { product } : {}), turnstile_token: TURNSTILE.VALID_TOKEN },
  });
  return res;
}

export async function bearerFor(app: FastifyInstance, identifier: string, product?: string): Promise<{ authorization: string }> {
  const res = await loginAs(app, identifier, TEST_PASSWORDS.standard, product);
  if (res.statusCode !== 200 || !res.json().access_token) {
    throw new Error(`Failed test login for ${identifier}: ${res.statusCode} ${res.body}`);
  }
  return { authorization: `Bearer ${res.json().access_token}` };
}
