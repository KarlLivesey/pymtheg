// SPDX-License-Identifier: MIT
import type { ArchitectureEntity, FrozenEntity, PlanItem } from "./schema.js";
export function newPlanItem(id: string): PlanItem {
  return {
    id,
    kind: "requirement",
    title: "",
    owner: "unassigned",
    status: "proposed",
    detail: "",
    acceptance: "",
    evidence: "",
    evidenceRevision: "",
    links: [],
  };
}
/** The first readable record ID (`R1`, `R2`, …) that `taken` does not
 * hold: what a new record gets when it is not given an ID. */
export function nextRecordId(taken: (id: string) => boolean): string {
  let n = 1;
  while (taken(`R${n}`)) n++;
  return `R${n}`;
}
/** A proposal is separate from the retained contract, tied to its exact baseline. */
export function proposeContractChange(
  id: string,
  entity: ArchitectureEntity,
  revision: string,
): PlanItem {
  return {
    ...newPlanItem(id),
    kind: "decision",
    title: "Change " + entity.key,
    owner: entity.owner,
    originRevision: revision,
    links: [{ kind: "depends-on", target: entity.id }],
  };
}

/** Full IDs take precedence. A short planning ID can also be the name
 * of a different record, so it must be unique among all matches. */
export function resolveArchitectureTarget(
  entities: Iterable<Pick<FrozenEntity, "id" | "key" | "name" | "conflictOf">>,
  input: string,
) {
  const value = input.trim();
  const planId = "plan:" + value;
  let match: string | undefined;
  let ambiguous = false;
  for (const e of entities) {
    if (e.id === value) return { ok: true as const, id: e.id };
    if (e.conflictOf === planId) ambiguous = true;
    if (
      e.key === value ||
      e.name === value ||
      (!e.conflictOf && e.id === planId)
    ) {
      if (match !== undefined) ambiguous = true;
      match = e.id;
    }
  }
  if (!ambiguous && match !== undefined)
    return { ok: true as const, id: match };
  return {
    ok: false as const,
    message: ambiguous
      ? `“${value}” names several records. Choose a specific record ID from the list.`
      : `No record called “${value}”. Choose a retained record from the list.`,
  };
}
