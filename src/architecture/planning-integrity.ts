// SPDX-License-Identifier: MIT
import type { DatabaseSync as Database } from "node:sqlite";
import type { FrozenEdge, FrozenIndex } from "./schema.js";
import { asView, type ArchitectureView } from "./view.js";
import { refusedStatus } from "./plan-status.js";
import { openVersion, versionEntry } from "./plan-versions-table.js";
import { codeLinkRows } from "./store-records.js";
import type { ArchitectureStore } from "./store.js";

/** States in which an open version still counts on its record. */
const liveEntry = new Set(["planned", "built"]);
/**
 * An edit may not delete a planning record that work still refers to: an
 * active code link, or an entry the open version still counts. Otherwise the
 * link would point at nothing and the version would count a record that no
 * longer exists.
 */
type Source = FrozenIndex | ArchitectureView;

export function removedRecordsInUse(
  store: ArchitectureStore,
  before: Source,
  after: Source,
): string | null {
  return recordsInUse(store, removedRecords(before, after));
}
/** The planning records (`plan:R1`) `before` has and `after` does not. */
export function removedRecords(before: Source, after: Source): string[] {
  const ids = (source: Source) => {
    const found = new Set<string>();
    for (const e of asView(source).listing())
      if (e.id.startsWith("plan:") && !e.conflictOf) found.add(e.id);
    return found;
  };
  const kept = ids(after);
  return [...ids(before)].filter((id) => !kept.has(id));
}
/** Which of the `removed` records cannot be deleted, and what uses each. */
export function usesOf(
  db: Database,
  removed: readonly string[],
): { id: string; isLinked: boolean; inVersion?: string; state?: string }[] {
  if (!removed.length) return [];
  // The stored rows themselves: a save asks this, and the code links' own
  // reads (code-links-store.ts) load the design, which saves.
  const linked = new Set(
    codeLinkRows(db)
      .filter((row) => !row.removed)
      .map((row) => (JSON.parse(row.body) as { record: string }).record),
  );
  const open = openVersion(db);
  return removed.flatMap((id) => {
    // Only what is planned: a catalogue can have a type of the same name.
    if (!id.startsWith("plan:")) return [];
    const entry = open && versionEntry(db, open.id, id.slice(5)),
      isLinked = linked.has(id),
      isPlanned = !!entry && liveEntry.has(entry.state);
    return isLinked || isPlanned
      ? [
          {
            ...{ id, isLinked },
            ...(isPlanned ? { inVersion: open.id, state: entry.state } : {}),
          },
        ]
      : [];
  });
}
/** Why deleting the `removed` records is refused (`removedRecordsInUse`),
 * or null. */
export function recordsInUse(
  store: ArchitectureStore,
  removed: readonly string[],
): string | null {
  const used = usesOf(store.db, removed).map(
    ({ id, isLinked, inVersion, state }) =>
      `${id.slice(5)} (${[
        ...(isLinked ? ["a code link"] : []),
        ...(inVersion ? [`${state} in open version ${inVersion}`] : []),
      ].join(", ")})`,
  );
  if (!used.length) return null;
  return `This edit would delete planning records still in use: ${used.slice(0, 5).join("; ")}${used.length > 5 ? "; …" : ""}. Remove their code links and mark them dropped in the open version first. The saved plan was preserved.`;
}
/** Imported conflicts remain inspectable; native editing may not introduce
 * new ones. `before` and `after` may hold only the records a save can have
 * touched (record-changes.ts): `whole` then gives both designs, whose
 * records the checks look up (a record's parents, the names a refusal
 * shows). Refused or not, the answer is the one the whole designs give; a
 * refusal may then name another record of the same problem. */
export function planningIntegrityRegression(
  beforeSource: Source,
  afterSource: Source,
  whole?: { before: Source; after: Source },
): string | null {
  const before = asView(beforeSource),
    after = asView(afterSource);
  const all = whole
    ? { before: asView(whole.before), after: asView(whole.after) }
    : { before, after };
  const count = (view: ArchitectureView) => {
    const result = new Map<string, number>();
    for (const entity of view.entities()) {
      const id = entity.conflictOf ?? entity.id;
      if (id.startsWith("plan:")) result.set(id, (result.get(id) ?? 0) + 1);
    }
    return result;
  };
  const old = count(before);
  for (const [id, total] of count(after))
    if (total > 1 && total > (old.get(id) ?? 0))
      return `The ID ${id.slice(5)} is already used by another planning record. Choose a unique ID; the saved plan was preserved.`;
  // A record's earlier self, among the records the save can have touched
  // (every record of its ID is among them), else in the whole design: those
  // are looked up together.
  const missing = new Set<string>();
  if (all.before !== before)
    for (const e of after.entities())
      if (e.id.startsWith("plan:") && !before.withId(e.id).length)
        missing.add(e.id);
  const elsewhere = missing.size
    ? all.before.withIdMany([...missing])
    : undefined;
  for (const e of after.entities()) {
    if (!e.id.startsWith("plan:")) continue;
    const was = (elsewhere?.get(e.id) ?? before.withId(e.id)).at(-1);
    const refused =
      (!was || was.status !== e.status || was.kind !== e.kind) &&
      refusedStatus(e.kind, e.status);
    if (refused) return `${refused} The saved plan was preserved.`;
  }
  const loopedBefore = partOfLoops(before, all.before);
  const looped = partOfLoops(after, all.after).filter(
    (id) => !loopedBefore.includes(id),
  );
  if (looped.length) return partOfItself(all.before, all.after, looped);
  const key = (edge: FrozenEdge) =>
    JSON.stringify([edge.from, edge.kind, edge.to]);
  // A record connected to itself (its parent is checked above): a new one
  // is refused; one already in an imported plan stays visible.
  const self = (view: ArchitectureView) => {
    const found: FrozenEdge[] = [];
    for (const e of view.edges())
      if (e.from.startsWith("plan:") && e.from === e.to && e.kind !== "part-of")
        found.push(e);
    return found;
  };
  const selfBefore = new Set(self(before).map(key));
  const selfNew = self(after).find((e) => !selfBefore.has(key(e)));
  if (selfNew)
    return `The record ${selfNew.from.slice(5)} would have a ${selfNew.kind} connection to itself. Connect it to another record; the saved plan was preserved.`;
  const existing = new Set<string>();
  for (const e of before.edges())
    if (e.from.startsWith("plan:") && e.unresolved) existing.add(key(e));
  const broken: FrozenEdge[] = [];
  for (const e of after.edges())
    if (e.from.startsWith("plan:") && e.unresolved && !existing.has(key(e)))
      broken.push(e);
  if (!broken.length) return null;
  // The last of an ID listed more than once, as a map of the index keeps.
  const entities = { get: (id: string) => all.before.withId(id).at(-1) };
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

/** Planning records of `view` whose chain of parents (in `whole`, the
 * design `view` may hold some records of) comes back to themselves. */
function partOfLoops(
  view: ArchitectureView,
  whole: ArchitectureView = view,
): string[] {
  const isParent = (edge: FrozenEdge) =>
    edge.kind === "part-of" && edge.from.startsWith("plan:");
  const parent = new Map<string, string>();
  for (const edge of view.edges())
    if (isParent(edge)) parent.set(edge.from, edge.to);
  // A record outside `view` is looked up in `whole` once, however many
  // chains pass through it (the parts of one parent share it).
  const outside = new Map<string, string | undefined>();
  return parentLoops(
    parent,
    whole === view
      ? undefined
      : (id) => {
          if (parent.has(id)) return parent.get(id);
          if (!outside.has(id))
            outside.set(id, whole.edgesFrom(id).filter(isParent).at(-1)?.to);
          return outside.get(id);
        },
  );
}

/** Which record would be part of itself, and by what. */
function partOfItself(
  before: ArchitectureView,
  after: ArchitectureView,
  looped: readonly string[],
): string {
  const parentIn = (view: ArchitectureView, id: string) =>
    view
      .edgesFrom(id)
      .filter((edge) => edge.kind === "part-of")
      .at(-1)?.to;
  // Of those in the loop the one that was given another parent.
  const id =
      looped.find((one) => parentIn(before, one) !== parentIn(after, one)) ??
      looped[0]!,
    parent = parentIn(after, id)!,
    through = parentIn(after, parent);
  if (parent === id) return `${id.slice(5)} cannot be part of itself.`;
  const name = after.entity(parent)?.name;
  return `${id.slice(5)} would be part of itself: ${name ? `“${name}” (${parent.slice(5)})` : parent.slice(5)} is part of it already${through && through !== id ? `, through ${through.slice(5)}` : ""}.`;
}

/** The records (keys of `parent`) whose chain of parents reaches them
 * again; `up` gives a record's parent (by default, from `parent`). */
export function parentLoops(
  parent: ReadonlyMap<string, string>,
  up: (id: string) => string | undefined = (id) => parent.get(id),
): string[] {
  // Each record is walked once, however many chains pass through it: a chain
  // ends at a record an earlier one walked, or closes on its own.
  const walked = new Set<string>();
  const looped = new Set<string>();
  for (const start of parent.keys()) {
    const chain = new Set<string>();
    let at: string | undefined = start;
    for (; at && !walked.has(at); at = up(at)) {
      walked.add(at);
      chain.add(at);
    }
    if (!at || !chain.has(at)) continue;
    // The loop is the chain from the record it came back to.
    let inLoop = false;
    for (const id of chain) if ((inLoop ||= id === at)) looped.add(id);
  }
  return [...parent.keys()].filter((id) => looped.has(id));
}
