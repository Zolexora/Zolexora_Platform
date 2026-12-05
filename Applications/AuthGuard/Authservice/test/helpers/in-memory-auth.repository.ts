// TEST ONLY. Runs real PostgreSQL (PGlite WASM) with the clean-slate v2 schema.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { PostgresAuthRepository } from "../../src/repositories/postgres-auth.repository.js";
import { Db } from "../../src/db.js";

export const TEST_PASSWORDS = {
  standard: "CorporateSecurePass123!",
  admin: "MasterSuperadminSecret2026!",
};

export const HASHES = {
  standard:
    "scrypt$32768$8$3$8e9d08c4a6de754cf9c41279172dd04e$8a411a1c5a21a5b30c450bf0602ab20887c2bbf27604bc15d838641cef713950d6096bc4d5d4f353bf75866b53440753b2797f16b39a2651ad77fe34da89f5d5",
  admin:
    "scrypt$32768$8$3$ee68b8d95b8a289b0e1bdfaf9a85d991$0397fb49a0ea2dcd502a8c0d9d5ed8a75382a852045071281f2c00c84f3d4f1688549f2fc500fa78d45334da420da24017184450e6a993005549275ed68bf89b",
};

export const SEED = {
  defaultOrg: "org.4b8t9m2k7y4x@zolexora.com",
  secondOrg: "org.9z8y7x6w5v4u@zolexora.com",
  consumerZxId: "u8k9m4p2w7y3x@zolexora.com",
  dispatcherZxId: "u7k2m9p4w2y8x@zolexora.com",
  ids: {
    defaultOrg: "00000000-0000-4000-8000-00000000000a",
    secondOrg: "00000000-0000-4000-8000-00000000000b",
    consumer: "00000000-0000-4000-8000-000000000001",
    dispatcher: "00000000-0000-4000-8000-000000000101",
    admin: "00000000-0000-4000-8000-000000000201",
  },
};

const schema = (name: string) => readFileSync(new URL(`../../../../../CmdHelper/db/${name}`, import.meta.url), "utf8");

const SEED_SQL = `
INSERT INTO zolexora_accounts
  (id, account_type, zolexora_id, email, phone_number, display_name, legal_name, password_hash, email_verified_at, phone_verified_at)
VALUES
  ('${SEED.ids.defaultOrg}', 'organisation', '${SEED.defaultOrg}', 'ops@zolexora-logistics.com', '+919876543200',
   'Zolexora Logistics Ltd', 'Zolexora Logistics Ltd', '${HASHES.standard}', now(), now()),
  ('${SEED.ids.secondOrg}', 'organisation', '${SEED.secondOrg}', 'ops@express-cargo.com', '+919876543201',
   'Zolexora Express Cargo', 'Zolexora Express Cargo', '${HASHES.standard}', now(), now()),
  ('${SEED.ids.consumer}', 'user', '${SEED.consumerZxId}', 'consumer@clarityfi.app', '+919876543210',
   'Consumer Account', NULL, '${HASHES.standard}', now(), now());

INSERT INTO zolexora_accounts
  (id, account_type, zolexora_id, email, display_name, legal_name, password_hash, parent_org_id, product_scope)
VALUES
  ('${SEED.ids.dispatcher}', 'member', '${SEED.dispatcherZxId}', 'dispatcher@zolexora.com',
   'Dispatcher', 'Dispatcher', '${HASHES.standard}', '${SEED.ids.defaultOrg}', 'fleetcores');

INSERT INTO zolexora_member_roles (member_id, scope, role_id)
  SELECT '${SEED.ids.dispatcher}', 'org', r.id
  FROM zolexora_roles r
  WHERE r.organization_id = '${SEED.ids.defaultOrg}' AND r.scope = 'org' AND r.key = 'manager';

INSERT INTO platform_admin_users (id, zolexora_id, username, email, password_hash, role, permissions) VALUES
  ('${SEED.ids.admin}', 'admin.root@zolexora.com', 'superadmin', 'superadmin@zolexora.com', '${HASHES.admin}', 'superadmin', '["*"]');
`;

export function testDb(): Db {
  const pg = new PGlite({ extensions: { pgcrypto } });
  const ready = (async () => {
    await pg.exec(schema("auth-service-schema.sql"));
    await pg.exec(schema("auth-service-admin-schema.sql"));
    await pg.exec(SEED_SQL);
  })();
  const wrap = (q: { query: PGlite["query"] }): Db["query"] => async (sql, params) => {
    const r = await q.query<any>(sql, params as any[]);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  };
  let inTx = false;
  const db: Db = {
    query: async (sql, params) => {
      await ready;
      return wrap(pg)(sql, params);
    },
    tx: async (fn) => {
      await ready;
      if (inTx) return fn(db);
      return pg.transaction(async (t) => {
        inTx = true;
        try {
          return await fn({ query: wrap(t), tx: (f) => f(db), close: async () => {} });
        } finally {
          inTx = false;
        }
      });
    },
    close: async () => {},
  };
  return db;
}

export class InMemoryAuthRepository extends PostgresAuthRepository {
  constructor(db: Db = testDb()) {
    super(db, db);
  }
}
