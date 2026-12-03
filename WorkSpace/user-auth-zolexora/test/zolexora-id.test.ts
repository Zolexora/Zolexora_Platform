import { describe, it, expect } from "vitest";
import {
  generateZolexoraId,
  isValidZolexoraId,
  normalizeZolexoraId,
} from "../src/zolexora-id";

describe("@zolexora/user-auth-zolexora zolexora-id", () => {
  it("generates a valid Zolexora handle", () => {
    const handle = generateZolexoraId();
    expect(isValidZolexoraId(handle)).toBe(true);
  });

  it("normalizes case and whitespace in handles", () => {
    expect(normalizeZolexoraId("  Alice.123@Zolexora.COM ")).toBe("alice.123@zolexora.com");
  });
});
