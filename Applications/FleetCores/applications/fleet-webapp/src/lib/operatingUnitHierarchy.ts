export interface OperatingUnitOption {
  id: string;
  code: string;
  name: string;
  status: string;
  parent_operating_unit_id?: string | null;
}

export function buildOperatingUnitMap(units: OperatingUnitOption[]): Map<string, OperatingUnitOption> {
  return new Map(units.map((ou) => [ou.id, ou]));
}

export function formatOperatingUnitLabel(
  unitMap: Map<string, OperatingUnitOption>,
  ouId: string,
): string {
  const ou = unitMap.get(ouId);
  if (!ou) return 'Operating Unit';
  const parts = [`${ou.name} (${ou.code})`];
  const seen = new Set([ou.id]);
  let parentId = ou.parent_operating_unit_id;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = unitMap.get(parentId);
    if (!parent) break;
    parts.unshift(parent.name);
    parentId = parent.parent_operating_unit_id;
  }
  return parts.join(' / ');
}

export function getRootOperatingUnits(activeUnits: OperatingUnitOption[]): OperatingUnitOption[] {
  const activeOuById = new Map(activeUnits.map((ou) => [ou.id, ou]));
  return activeUnits.filter(
    (ou) => !ou.parent_operating_unit_id || !activeOuById.has(ou.parent_operating_unit_id),
  );
}

export function getRootOperatingUnitId(
  unitMap: Map<string, OperatingUnitOption>,
  ouId?: string | null,
): string {
  if (!ouId) return '';
  let cursor = unitMap.get(ouId);
  const seen = new Set<string>();
  while (cursor?.parent_operating_unit_id && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const parent = unitMap.get(cursor.parent_operating_unit_id);
    if (!parent) break;
    cursor = parent;
  }
  return cursor?.id || ouId;
}

export function getSubUnitOptions(
  activeUnits: OperatingUnitOption[],
  selectedParentOuId: string,
): Array<{ id: string; label: string }> {
  if (!selectedParentOuId) return [];
  const activeOuById = new Map(activeUnits.map((ou) => [ou.id, ou]));
  const childrenMap = new Map<string, OperatingUnitOption[]>();
  for (const ou of activeUnits) {
    if (ou.parent_operating_unit_id && activeOuById.has(ou.parent_operating_unit_id)) {
      const list = childrenMap.get(ou.parent_operating_unit_id) ?? [];
      list.push(ou);
      childrenMap.set(ou.parent_operating_unit_id, list);
    }
  }
  const collected: Array<{ id: string; label: string }> = [];
  const visit = (parentId: string, prefixParts: string[]) => {
    for (const child of childrenMap.get(parentId) ?? []) {
      const nextParts = [...prefixParts, child.name];
      collected.push({
        id: child.id,
        label: `${nextParts.join(' / ')} (${child.code})`,
      });
      visit(child.id, nextParts);
    }
  };
  visit(selectedParentOuId, []);
  return collected;
}
