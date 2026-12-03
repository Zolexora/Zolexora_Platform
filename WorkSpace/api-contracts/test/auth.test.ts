import { describe, it, expect } from "vitest";
import type {
  ApiResponse,
  AuthenticatedUser,
  StandardizedAuthError,
} from "../src/index";

describe("@zolexora/api-contracts", () => {
  it("constructs a valid ApiResponse<AuthenticatedUser> payload", () => {
    const user: AuthenticatedUser = {
      uid: "usr_123",
      zolexora_id: "alice@zolexora.com",
      email: "alice@example.com",
      email_verified: true,
      phone_verified: false,
      onboarding_completed: true,
      status: "active",
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-03T00:00:00Z",
      providers: ["password"],
    };

    const response: ApiResponse<AuthenticatedUser> = {
      success: true,
      data: user,
    };

    expect(response.success).toBe(true);
    expect(response.data.zolexora_id).toBe("alice@zolexora.com");
  });

  it("constructs a StandardizedAuthError payload", () => {
    const err: StandardizedAuthError = {
      code: "AUTH_UNAUTHORIZED",
      message: "Authentication required",
      statusCode: 401,
    };
    expect(err.statusCode).toBe(401);
  });
});
