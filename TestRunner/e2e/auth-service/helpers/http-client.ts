import { FIXTURES } from "./fixtures";
import { startRealService, type RealService } from "./real-service";

export interface ZolexoraFetchOptions extends RequestInit {
  organisationId?: string | null;
  zolexoraId?: string | null;
  skipAuth?: boolean;
}

/** One real auth service per test file; `resetState()` restarts it with fresh seed data. */
export class TestHarness {
  private static instance: TestHarness | null = null;
  public service!: RealService;
  public baseUrl = "";

  private constructor() {}

  public static async getInstance(): Promise<TestHarness> {
    if (!TestHarness.instance) {
      TestHarness.instance = new TestHarness();
      await TestHarness.instance.start();
    }
    return TestHarness.instance;
  }

  private async start() {
    this.service = await startRealService();
    this.baseUrl = this.service.url;
  }

  /** Authorization header with a real session token for `claims`. */
  public bearer(claims: Record<string, unknown>) {
    return { Authorization: `Bearer ${this.service.token(claims)}` };
  }

  /** The seeded consumer (consumer@clarityfi.app, u8k9m4p2w7y3x@zolexora.com). */
  public userAuth() {
    return this.bearer({
      uid: FIXTURES.uids.consumer,
      account_type: "user",
      zolexora_id: FIXTURES.ids.validUser,
      email: FIXTURES.emails.publicUser,
    });
  }

  /** The seeded organisation owner (org.4b8t9m2k7y4x@zolexora.com). */
  public orgAdminAuth() {
    return this.bearer({
      uid: FIXTURES.uids.defaultOrg,
      account_type: "organisation",
      zolexora_id: FIXTURES.ids.validOrg,
      org_id: FIXTURES.ids.validOrg,
      role: "owner",
      permissions: ["*"],
    });
  }

  /** A platform admin (Platform Admin Track 2). */
  public platformAdminAuth() {
    return this.bearer({
      uid: FIXTURES.uids.admin,
      is_platform_admin: true,
      type: "platform_admin",
      role: "superadmin",
      permissions: ["*"],
    });
  }

  /** Provisions a scoped member under `orgId` via v2 `/api/v1/organizations/:org/members`. */
  public async inviteEmployee(orgId: string, email: string, password: string, extra: Record<string, unknown> = {}) {
    let orgRoleId = extra.org_role_id;
    if (orgRoleId === undefined) {
      const rolesRes = await fetch(`${this.baseUrl}/api/v1/organizations/${encodeURIComponent(orgId)}/roles`, {
        headers: this.platformAdminAuth(),
      });
      if (rolesRes.ok) {
        const { roles } = await rolesRes.json();
        orgRoleId = roles.find((r: any) => r.key === "member" && r.scope === "org")?.id;
      }
    }
    return fetch(`${this.baseUrl}/api/v1/organizations/${encodeURIComponent(orgId)}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.platformAdminAuth() },
      body: JSON.stringify({
        email,
        password,
        product_scope: (extra.product_scope as string | undefined) ?? "fleetcores",
        ...(orgRoleId ? { org_role_id: orgRoleId } : {}),
        ...extra,
      }),
    });
  }

  public async resetState() {
    await this.service.stop();
    await this.start();
  }

  public async teardown() {
    await this.service?.stop();
    TestHarness.instance = null;
  }
}

/** The real `@zolexora/auth-client` fetch wrapper (source), used against the real service. */
export { createZolexoraFetch as createTestZolexoraFetch } from "../../../../WorkSpace/auth-client/src/client/index";
