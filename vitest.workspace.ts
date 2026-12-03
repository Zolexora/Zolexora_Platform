import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  'WorkSpace/*',
  'Applications/*',
  'Applications/*/*',
  'Applications/*/apps/*',
  'Applications/*/applications/*',
  'Applications/*/packages/*',
  'Applications/*/services/*',
  'Applications/*/fleet-services/*',
  'Applications/CoreOrbit/orbit/{apps,packages,services}/*',
  'Applications/ShopCraft/apps/*/*',
  'Applications/POSLedger/apps/*/frontend',
]);
