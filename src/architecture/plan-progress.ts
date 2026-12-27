// SPDX-License-Identifier: MIT
/** Whether a planned item is done, for every kind of planning record.
 *
 * - A record whose status is `superseded` counts as dropped.
 * - A decision, risk, actor or external system is settled by its status:
 *   `accepted`, `implemented` or `reviewed` (a risk mitigated or accepted).
 *   Code does not settle it, so it is `accepted`, never `built`.
 * - A question answered in words is settled by its status too (`reviewed`).
 * - Any other item is built by its code links (`codeProgress`: a link whose
 *   code is new or changed since the item entered the version), or
 * - through the records that `satisfies` it or its parts (records whose
 *   `parent` is it): built when a satisfier is built or every part that was
 *   not dropped is built; else accepted when a satisfier is accepted or every
 *   such part is built or accepted. Built through either wins. A record
 *   that `requires: parts` goes only by its parts: its own links and
 *   satisfiers do not count, and with no live part it stays planned.
 * `built` therefore always rests on code somewhere.
 * An item that entered the version with code already counts only the
 * satisfiers and parts planned in the same version, so planning it again
 * is not done by earlier work.
 * Each rule is generic over kinds and links; none names a record. */
import type { PlanRecords, ProgressFacts } from "./plan-records-read.js";
import type {
  EntryProgressState,
  ItemLink,
  PlanVersionEntry,
} from "./plan-versions.js";

export const settledStatuses: ReadonlySet<string> = new Set([
  "accepted",
  "implemented",
  "reviewed",
]);
// Records that code never builds: what they describe is outside the project
// or is a choice, so their status settles them.
/** Kinds whose own status settles their progress. */
export const statusSettled: ReadonlySet<string> = new Set([
  "decision",
  "risk",
  "actor",
  "external-system",
]);
/** The status of a question answered in words alone (question.ts),
 * where no decision satisfies it. */
export const answeredInWords = "reviewed";
/** A record its own status settles: one of those kinds, accepted,
 * implemented or reviewed, or a question answered in words. Any other record
 * is settled only by what builds it (`progressContext`). */
export const settledByStatus = (record: { kind: string; status: string }) =>
  (statusSettled.has(record.kind) && settledStatuses.has(record.status)) ||
  (record.kind === "question" && record.status === answeredInWords);

/** The code-link rule alone: built needs a present link whose code differs
 * from the baseline (or no baseline); a link the graph cannot confirm makes
 * it unverified. */
export function codeProgress(
  baseline: PlanVersionEntry["baseline"] | undefined,
  links: readonly ItemLink[],
): "planned" | "built" | "unverified" {
  if (!links.length) return "planned";
  if (links.some((l) => !["ok", "changed", "moved"].includes(l.state)))
    return "unverified";
  // Compared with the code as it was when the item entered the version, not
  // with what the link recorded: a link still "changed" from an earlier
  // version is not new work.
  return links.some((l) => !baseline || baseline[l.id] !== l.fingerprint)
    ? "built"
    : "planned";
}

/** What settled an item's progress:
 * - `version`: the version itself, which left it out, dropped, carried or
 *   finished it;
 * - `status`: its own status;
 * - `code`: its code links; `same-code`: they are there, and their code is as
 *   it was when it entered the version;
 * - `satisfier`, `parts`: the records that satisfy it, or its parts;
 * - `nothing`: there is nothing yet that could build it. */
export type Because =
  | "version"
  | "status"
  | "code"
  | "same-code"
  | "satisfier"
  | "parts"
  | "nothing";

export interface ProgressContext {
  /** What `state` of the item rests on. */
  because: (item: string) => Because;
  /** One item's progress in the version being read. Only the records looked
   * up through `satisfies` or parts are remembered, so streaming a version's
   * entries keeps no per-entry state. */
  state: (item: string) => EntryProgressState;
  /** The parts the built rule counts for an item judged through its parts
   * (none when its own state settles it): what "waits on" may list. */
  countedParts: (item: string) => readonly string[];
}

/** What one item's progress rests on: a state of its own, or the items that
 * satisfy it and its parts. */
type Basis =
  | { state: EntryProgressState; because: Because }
  | ({ by: readonly string[] } & Parts);

/** An item's parts as the walk reads them: the first ones, and with `rest`
 * every part, read only if the walk goes past them. */
interface Parts {
  parts: readonly string[];
  rest?: (() => readonly string[]) | undefined;
}

/** An item being judged: its basis, its Tarjan index and low link. */
interface Open extends Parts {
  by: readonly string[];
  /** Emptied once a part is judged planned (`visit`). */
  parts: readonly string[];
  index: number;
  low: number;
}

/** A context over the plan's records, their code links and the entries of
 * one version. Records not in the version are judged by the same rules
 * with no baseline.
 *
 * Satisfiers and parts can form cycles. Each strongly connected group of
 * them is judged once, together, to its least fixed point (a cycle proves
 * nothing by itself): every item starts planned and rises only, to accepted
 * then built, so each item's basis is read once and each is judged a
 * bounded number of times. */
export function progressContext(
  records: Pick<PlanRecords, "satisfiersOf" | "partsOf"> &
    Partial<Pick<PlanRecords, "firstPartOf">> & {
      /** What a record's progress is judged by (a whole record serves). */
      record: (id: string) => ProgressFacts | undefined;
    },
  linksOf: (item: string) => readonly ItemLink[],
  entryOf: (item: string) => PlanVersionEntry | undefined,
): ProgressContext {
  const memo = new Map<string, EntryProgressState>();
  const open = new Map<string, Open>();
  const stack: string[] = [];
  let counter = 0;

  /** An item's parts that `counted` keeps: the first alone when
   * `firstPartOf` reads it, every one only when the walk asks. */
  const partsOf = (
    item: string,
    counted: (ids: readonly string[]) => readonly string[],
  ): Parts => {
    if (!records.firstPartOf) return { parts: counted(records.partsOf(item)) };
    const first = records.firstPartOf(item);
    if (first === undefined) return { parts: [] };
    const rest = () => counted(records.partsOf(item));
    return counted([first]).length
      ? { parts: [first], rest }
      : { parts: rest() };
  };

  const basis = (item: string): Basis => {
    const entry = entryOf(item);
    if (
      entry?.state === "dropped" ||
      entry?.state === "carried" ||
      entry?.state === "disabled"
    )
      return { state: entry.state, because: "version" };
    const record = records.record(item);
    // A finished version's outcome. One stored as built before `accepted`
    // existed, for a record its status settles, reads as accepted.
    if (entry?.state === "accepted")
      return { state: "accepted", because: "version" };
    if (entry?.state === "built")
      return {
        state:
          record &&
          statusSettled.has(record.kind) &&
          !(entry.links ?? []).length
            ? "accepted"
            : "built",
        because: "version",
      };
    // A superseded record has been replaced: it is no longer to be built,
    // so it counts as dropped (another record carries the work).
    if (record?.status === "superseded")
      return { state: "dropped", because: "status" };
    if (record && statusSettled.has(record.kind))
      return {
        state: settledStatuses.has(record.status) ? "accepted" : "planned",
        because: "status",
      };
    if (record && settledByStatus(record))
      return { state: "accepted", because: "status" };
    // Made only of its parts (`requires: parts`): its own code links and
    // satisfiers never build it, so a direct link cannot skip a clause.
    if (record?.requires === "parts")
      return { by: [], ...partsOf(item, (ids) => ids) };
    const links = linksOf(item);
    const code = codeProgress(entry?.baseline, links);
    if (code !== "planned") return { state: code, because: "code" };
    // An item that entered the version with code already (a baseline) is
    // new work: only satisfiers and parts planned in this version count.
    // An item with no code yet counts whatever already satisfies or makes it.
    const counted = (ids: readonly string[]) =>
      entry?.baseline ? ids.filter((id) => entryOf(id) !== undefined) : ids;
    const by = counted(records.satisfiersOf(item)),
      parts = partsOf(item, counted);
    // Nothing to rest on: planned, as `combine` of nothing judges it, with
    // no node to open (most records of a large plan).
    return by.length || parts.parts.length
      ? { by, ...parts }
      : { state: "planned", because: links.length ? "same-code" : "nothing" };
  };

  /** An item's progress from what its satisfiers and parts are now. */
  const combine = (
    node: Open,
    value: (item: string) => EntryProgressState,
  ): EntryProgressState => {
    // Built by code through either route wins over accepted through either.
    const by = node.by.map(value);
    // A dropped part, or an optional one disabled for this version, is not
    // waited on.
    const live = node.parts
      .map(value)
      .filter((p) => p !== "dropped" && p !== "disabled");
    const parts = (done: (p: EntryProgressState) => boolean) =>
      live.length > 0 && live.every(done);
    if (by.includes("built") || parts((p) => p === "built")) return "built";
    if (
      by.includes("accepted") ||
      parts((p) => p === "built" || p === "accepted")
    )
      return "accepted";
    return "planned";
  };

  /** Judges a group of items that depend on each other, from planned up,
   * re-judging only the items whose satisfiers or parts rose. */
  const settle = (members: readonly string[]) => {
    // One item resting on none of its own: judged once, as the loop below
    // would judge it.
    if (members.length === 1) {
      const item = members[0]!;
      const node = open.get(item)!;
      if (!node.by.includes(item) && !node.parts.includes(item)) {
        memo.set(
          item,
          combine(node, (on) => memo.get(on)!),
        );
        open.delete(item);
        return;
      }
    }
    const values = new Map<string, EntryProgressState>();
    const dependents = new Map<string, string[]>();
    for (const item of members) {
      values.set(item, "planned");
      const node = open.get(item)!;
      for (const on of new Set([...node.by, ...node.parts]))
        if (open.has(on))
          dependents.set(on, [...(dependents.get(on) ?? []), item]);
    }
    const value = (item: string) => values.get(item) ?? memo.get(item)!;
    const work = [...members];
    while (work.length) {
      const item = work.pop()!;
      const next = combine(open.get(item)!, value);
      if (next === values.get(item)) continue;
      values.set(item, next);
      work.push(...(dependents.get(item) ?? []));
    }
    for (const item of members) {
      memo.set(item, values.get(item)!);
      open.delete(item);
    }
  };

  // Tarjan's strongly connected components, depth first from one item. The
  // path is an explicit list of frames, not the call stack: a chain as long
  // as a version can hold is judged without running out of stack.
  const visit = (root: string): void => {
    const path: { item: string; node: Open; next: number }[] = [];
    /** Judges an item by its basis alone, or opens it on the path. */
    const enter = (item: string): void => {
      const found = basis(item);
      if ("state" in found) {
        memo.set(item, found.state);
        return;
      }
      const node: Open = {
        by: found.by,
        parts: found.parts,
        rest: found.rest,
        index: counter,
        low: counter,
      };
      counter++;
      open.set(item, node);
      stack.push(item);
      path.push({ item, node, next: 0 });
    };
    enter(root);
    while (path.length) {
      const frame = path[path.length - 1]!;
      const { node } = frame;
      const { by } = node;
      // Past the parts read so far: every part, walked from the first (one
      // judged already is read from the memo or the path).
      if (node.rest && frame.next === by.length + node.parts.length) {
        node.parts = node.rest();
        node.rest = undefined;
        frame.next = by.length;
      }
      // Its satisfiers then its parts.
      if (frame.next < by.length + node.parts.length) {
        const i = frame.next++;
        const on = i < by.length ? by[i]! : node.parts[i - by.length]!;
        if (!memo.has(on)) {
          const seen = open.get(on);
          if (seen) node.low = Math.min(node.low, seen.index);
          else enter(on);
        }
        // A part judged planned is live and never rises, so the parts
        // route can build or accept nothing: the rest are not judged, and
        // `combine` reads the item as having no parts, as it would judge
        // it with them.
        if (i >= by.length && memo.get(on) === "planned") {
          node.parts = [];
          node.rest = undefined;
        }
        continue;
      }
      path.pop();
      if (node.low === node.index)
        settle(stack.splice(stack.lastIndexOf(frame.item)));
      // Back in the item that opened it: its low reaches what this one
      // still rests on.
      const after = open.get(frame.item);
      const parent = path[path.length - 1];
      if (parent && after)
        parent.node.low = Math.min(parent.node.low, after.low);
    }
  };

  const stateOf = (item: string): EntryProgressState => {
    const known = memo.get(item);
    if (known) return known;
    visit(item);
    const result = memo.get(item)!;
    // Not kept for the item asked about: what it rests on stays, so judging
    // it again, as another item's satisfier or part, reads only its basis.
    memo.delete(item);
    return result;
  };
  return {
    state: stateOf,
    because: (item) => {
      const found = basis(item);
      if ("because" in found) return found.because;
      const state = stateOf(item);
      // Built by one that satisfies it goes before its parts (`combine`).
      if (state === "planned")
        return found.parts.length || found.rest ? "parts" : "satisfier";
      return found.by.some((on) => stateOf(on) === state)
        ? "satisfier"
        : "parts";
    },
    countedParts: (item) => {
      const found = basis(item);
      return "state" in found ? [] : (found.rest?.() ?? found.parts);
    },
  };
}
