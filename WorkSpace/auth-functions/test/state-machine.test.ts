import { describe, it, expect } from "vitest";
import {
  RegistrationStateMachine,
  type RegistrationAttemptData,
} from "../src/state-machine";

describe("RegistrationStateMachine", () => {
  it("enforces allowed state transitions", () => {
    expect(RegistrationStateMachine.canTransition("identity_pending", "contact_verification")).toBe(true);
    expect(RegistrationStateMachine.canTransition("active", "identity_pending")).toBe(false);
    expect(RegistrationStateMachine.canTransition("cancelled", "active")).toBe(false);
  });

  it("detects expired registration attempts", () => {
    const base: RegistrationAttemptData = {
      attemptId: "att_1",
      signupMethod: "email",
      platform: "web",
      status: "identity_pending",
      emailVerified: false,
      phoneVerified: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:10:00.000Z",
    };

    expect(RegistrationStateMachine.isExpired(base)).toBe(true);
    expect(
      RegistrationStateMachine.isExpired({
        ...base,
        expiresAt: "2099-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("generates 6-digit OTPs", () => {
    const otp = RegistrationStateMachine.generateOtp();
    expect(otp).toMatch(/^\d{6}$/);
  });
});
