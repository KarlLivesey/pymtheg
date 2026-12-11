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

/** A typed name is usable only when it selects exactly one retained record. */
export function resolveArchitectureTarget(
  entities: Iterable<FrozenEntity>,
  input: string,
) {
  const value = input.trim();
  const matches: FrozenEntity[] = [];
  for (const e of entities) {
    if (e.id === value) return { ok: true as const, id: e.id };
    if (e.key === value || e.name === value) matches.push(e);
  }
  if (matches.length === 1) return { ok: true as const, id: matches[0]!.id };
  return {
    ok: false as const,
    message: matches.length
      ? `“${value}” names several records. Choose a specific record ID from the list.`
      : `No record called “${value}”. Choose a retained record from the list.`,
  };
}
