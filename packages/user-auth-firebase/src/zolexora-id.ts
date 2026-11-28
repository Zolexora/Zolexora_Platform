/**
 * Canonical Zolexora ID generators and validators.
 * Re-exported from Layer 2 shared package @zolexora/utils.
 */
import { generateZolexoraHandle } from "@zolexora/utils/zolexora-id"; // browser-safe subpath (the index also exports node:crypto helpers)

export {
  isValidZolexoraId,
  normalizeZolexoraId,
  isValidZolexoraOrgId,
  normalizeZolexoraOrgId,
  getRandomBytes,
} from "@zolexora/utils/zolexora-id"; // browser-safe subpath (the index also exports node:crypto helpers)

export function generateZolexoraId(): string {
  return generateZolexoraHandle("u");
}

export function generateZolexoraOrgId(): string {
  return generateZolexoraHandle("u");
}
