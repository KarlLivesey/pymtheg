// SPDX-License-Identifier: MIT
import type { ArchitectureIndex } from "./schema.js";
import { refusedStatus } from "./plan-status.js";
/** Imported conflicts remain inspectable; native editing may not introduce new ones. */
export function planningIntegrityRegression(
  before: ArchitectureIndex,
  after: ArchitectureIndex,
): string | null {
  const count = (index: ArchitectureIndex) => {
    const result = new Map<string, number>();
    for (const entity of index.entities) {
      const id = entity.conflictOf ?? entity.id;
      if (id.startsWith("plan:")) result.set(id, (result.get(id) ?? 0) + 1);
    }
    return result;
  };
  const old = count(before);
  for (const [id, total] of count(after))
    if (total > 1 && total > (old.get(id) ?? 0))
      return `The ID ${id.slice(5)} is already used by another planning record. Choose a unique ID; the saved plan was preserved.`;
  const previous = new Map(before.entities.map((e) => [e.id, e]));
  for (const e of after.entities) {
    if (!e.id.startsWith("plan:")) continue;
    const was = previous.get(e.id);
    const refused =
      (!was || was.status !== e.status || was.kind !== e.kind) &&
      refusedStatus(e.kind, e.status);
    if (refused) return `${refused} The saved plan was preserved.`;
  }
  const looped = partOfLoops(after).filter(
    (id) => !partOfLoops(before).includes(id),
  );
  if (looped.length)
    return `The record ${looped[0]!.slice(5)} would be part of itself through its parent. Choose a parent that is not the record or one of its parts; the saved plan was preserved.`;
  const key = (edge: ArchitectureIndex["edges"][number]) =>
    JSON.stringify([edge.from, edge.kind, edge.to]);
  const existing = new Set(
    before.edges
      .filter((e) => e.from.startsWith("plan:") && e.unresolved)
      .map(key),
  );
  const broken = after.edges.filter(
    (e) => e.from.startsWith("plan:") && e.unresolved && !existing.has(key(e)),
  );
  if (!broken.length) return null;
  const entities = new Map(before.entities.map((e) => [e.id, e]));
  const targets = [...new Set(broken.map((e) => e.targetName))];
  const consumers = [...new Set(broken.map((e) => e.from))].map(
    (id) => `${entities.get(id)?.name ?? id} (${id.replace(/^plan:/, "")})`,
  );
  return `This edit would leave ${broken.length} planning link${broken.length === 1 ? "" : "s"} without a target. Affected records: ${consumers.slice(0, 5).join(", ")}${consumers.length > 5 ? ", …" : ""}. Targets: ${targets
    .slice(0, 3)
    .map((id) => entities.get(id)?.name ?? id)
    .join(
      ", ",
    )}. Restore removed targets or update these records' links before saving. For an intended rename, first add an explicit {#stable-id} anchor to the original heading, then rename it. The saved plan was preserved.`;
}

/** Planning records whose chain of parents comes back to themselves. */
function partOfLoops(index: ArchitectureIndex): string[] {
  const parent = new Map<string, string>();
  for (const edge of index.edges)
    if (edge.kind === "part-of" && edge.from.startsWith("plan:"))
      parent.set(edge.from, edge.to);
  return parentLoops(parent);
}

/** The records (keys of `parent`) whose chain of parents reaches them again. */
export function parentLoops(parent: ReadonlyMap<string, string>): string[] {
  const looped: string[] = [];
  for (const start of parent.keys()) {
    const seen = new Set<string>();
    for (let at = parent.get(start); at && !seen.has(at); at = parent.get(at)) {
      if (at === start) {
        looped.push(start);
        break;
      }
      seen.add(at);
    }
  }
  return looped;
}
