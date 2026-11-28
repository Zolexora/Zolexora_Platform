import { describe, it, expect } from "vitest";
import {
  generateZolexoraId,
  isValidZolexoraId,
  normalizeZolexoraId,
  generateZolexoraOrgId,
  isValidZolexoraOrgId,
} from "../src/zolexora-id";

describe("Zolexora ID & Org ID Generation", () => {
  it("generates valid individual user Zolexora handles", () => {
    const id = generateZolexoraId();
    expect(id).toMatch(/^u[0-9]{8}@zolexora\.com$/);
    expect(isValidZolexoraId(id)).toBe(true);
    expect(normalizeZolexoraId(id.toUpperCase())).toBe(id);
  });

  it("generates valid organization Zolexora handles", () => {
    const orgId = generateZolexoraOrgId();
    expect(orgId).toMatch(/^u[0-9]{8}@zolexora\.com$/);
    expect(isValidZolexoraOrgId(orgId)).toBe(true);
  });
});
