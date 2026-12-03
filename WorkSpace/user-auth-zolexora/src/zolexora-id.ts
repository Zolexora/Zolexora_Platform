/**
 * Canonical Zolexora ID generators and validators.
 * Re-exported from Layer 2 shared package @zolexora/utils.
 */
import { generateZolexoraHandle } from "@zolexora/utils";

export {
  isValidZolexoraId,
  normalizeZolexoraId,
  isValidZolexoraOrgId,
  normalizeZolexoraOrgId,
  getRandomBytes,
} from "@zolexora/utils";

export function generateZolexoraId(): string {
  return generateZolexoraHandle("u");
}

export function generateZolexoraOrgId(): string {
  return generateZolexoraHandle("u");
}
