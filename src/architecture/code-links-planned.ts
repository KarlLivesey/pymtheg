// SPDX-License-Identifier: MIT
/** Planned code items (a plan's module, type, function… records) that no code
 * link reaches yet, each with the graph symbols that could be it. Suggestions
 * are never applied: linking stays an explicit `add` with the suggestion's
 * `symbol:` reference.
 *
 * Which symbols: the record's intended `location` when it has one (its
 * `symbol` name or qualified identity, in its `path` file when given; or the
 * record title in its `path` file), otherwise symbols named like the title.
 * `location.signature` is not compared. */
import type { PlanningRecords } from "./plan-entities.js";
import {
  canonicalPlanPath,
  planPathKey,
  type FrozenEntity,
  type PlanLocation,
} from "./schema.js";
import type { ArchitectureStore } from "./store.js";
import { planRecord, planRowsFresh } from "./plan-rows.js";
import { projectRoot, withStore } from "./code-links-store.js";
import { kindFits } from "../shared/plan-code-kinds.js";
import {
  graphView,
  scoped,
  syncGraph,
  type GraphView,
} from "./code-links-graph.js";
import { openGraph } from "./stored-graph.js";
import { selectSymbols } from "../graph/command-queries-select.js";
import { queryView } from "../graph/command-queries-view.js";
import type { SqliteGraphStore } from "../graph/store.js";
import type { GraphSymbol } from "../graph/types.js";
import type {
  CodeLinkOptions,
  GraphSummary,
  SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";

/** Plan kinds that name code, so a symbol can be suggested for them. */
const codeKinds = new Set([
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
]);
const suggestionBound = 20;

export interface PlannedItem {
  id: string;
  title: string;
  kind: string;
  /** The record's intended location, when it has one. */
  location?: PlanLocation;
  /** Symbols at the intended location, or named like the title when there is
   * none; same kind first; block-local symbols are not offered. */
  suggestions: SymbolSummary[];
  suggestionsTruncated: boolean;
}

export async function plannedItems(
  root: string,
  records: PlanningRecords,
  linked: ReadonlySet<string>,
  options: CodeLinkOptions,
  store: ArchitectureStore | null,
): Promise<{ planned: PlannedItem[]; graph: GraphSummary | null }> {
  const unlinked: FrozenEntity[] = [];
  for (const r of records.each(codeKinds))
    if (!linked.has(r.id) && !r.conflictOf) unlinked.push(r);
  if (!unlinked.length) return { planned: [], graph: null };
  const { summary } = await syncGraph(root, options);
  const graph = openGraph(root);
  // Rows behind the active revision (a read-only open before any refresh):
  // match by title only.
  const rows = store && planRowsFresh(store.db) ? store.db : null;
  const planned: PlannedItem[] = unlinked.map((r) => {
    const location = rows
      ? planRecord(rows, r.id.replace(/^plan:/, ""))?.location
      : undefined;
    return {
      id: r.id,
      title: r.name,
      kind: r.kind,
      ...(location ? { location } : {}),
      suggestions: [],
      suggestionsTruncated: false,
    };
  });
  if (!graph) return { planned, graph: summary };
  try {
    graphStore.readCommandSnapshot(graph, () => {
      const view = graphView(graph, summary.failedFiles);
      for (const item of planned) {
        const where = item.location;
        const found = locationCandidates(graph, item, suggestionBound * 5).sort(
          (a, b) => Number(b.kind === item.kind) - Number(a.kind === item.kind),
        );
        item.suggestionsTruncated = found.length > suggestionBound;
        item.suggestions = found
          .slice(0, suggestionBound)
          .map((s) =>
            view.summarize(
              s,
              (where ? "at the planned location; " : "") +
                (s.kind === item.kind
                  ? "name and kind match the planned item"
                  : "name matches the planned item"),
            ),
          );
      }
    });
  } finally {
    graphStore.close(graph);
  }
  return { planned, graph: summary };
}

/** Symbols at a planned item's location: its `location.symbol` (else its
 * title) read as `graph symbol` reads a selector (a name, a qualified
 * identity, `Type::method`, Go `T.M`), only in `location.path` when given
 * (that file, or the files under that folder); block-local symbols are left
 * out. */
export function locationCandidates(
  graph: SqliteGraphStore,
  item: { title: string; location?: PlanLocation | undefined },
  limit: number,
): GraphSymbol[] {
  const where = item.location;
  const selector = (where?.symbol ?? item.title).trim();
  // A planned path is a file, or a folder whose files hold the symbol; the
  // project root (the empty key) holds every file. A name is looked up only
  // there, so same-named symbols elsewhere never use up the limit.
  const key = where?.path === undefined ? undefined : planPathKey(where.path);
  let found: GraphSymbol[];
  try {
    found = selectSymbols(
      graph,
      queryView(graph, limit),
      selector,
      limit,
      key ?? "",
    );
  } catch {
    found = []; // not a selector (e.g. a malformed path:line)
  }
  return found.filter(
    (s) =>
      !scoped(s) && (!key || s.file === key || s.file.startsWith(key + "/")),
  );
}

/** A link the plan's own location proposes for an unlinked record. Never
 * applied: accepting it is an explicit `link add` with the symbol's ref. */
export type LinkProposal =
  | { status: "proposed"; symbol: SymbolSummary; reason: string }
  | { status: "ambiguous"; candidates: SymbolSummary[]; reason: string }
  | { status: "missing" | "unverifiable"; reason: string }
  /** The planned location is a folder in the code: there is no symbol to
   * link; it is built through its parts. */
  | { status: "present"; reason: string };

/** The link a record's planned location proposes: proposed only when exactly
 * one symbol is there; null when the record has no symbol or path planned. */
export function proposeLink(
  graph: SqliteGraphStore,
  view: GraphView,
  planned: {
    title: string;
    kind?: string;
    location?: PlanLocation | undefined;
  },
): LinkProposal | null {
  // Records stored before paths were canonicalised at input read the same way.
  const item =
    planned.location?.path === undefined
      ? planned
      : {
          ...planned,
          location: {
            ...planned.location,
            path: canonicalPlanPath(planned.location.path),
          },
        };
  const where = item.location;
  if (!where || (where.symbol === undefined && where.path === undefined))
    return null;
  const at = [where.symbol ?? item.title, where.path && `in ${where.path}`]
    .filter(Boolean)
    .join(" ");
  // Matched by its key: the project root is a folder, never a file.
  const key = where.path === undefined ? undefined : planPathKey(where.path);
  const file = key ? view.fileStatus(key) : null;
  if (file?.status === "failed")
    return {
      status: "unverifiable",
      reason: `${where.path} failed to parse (${file.reason}); the planned location (${at}) cannot be checked.`,
    };
  // Only symbols whose kind can carry the record's (the `link add` kind rule).
  const located = locationCandidates(graph, item, 21);
  let found = located.filter((s) => kindFits(item.kind, s.kind));
  // A file planned with no symbol and nothing in it named like the record:
  // the file's own symbol (the one spanning it, e.g. a Go file or a
  // TypeScript module), when its kind can carry the record.
  let whole = false;
  if (!found.length && file && where.symbol === undefined) {
    const length = (
      graphStore.fileSnapshot(graph, where.path!)?.text ?? ""
    ).trimEnd().length;
    const own = graphStore
      .findSymbols(graph, { file: where.path! })
      .filter(
        (s) =>
          s.range.start === 0 &&
          s.range.end >= length &&
          kindFits(item.kind, s.kind),
      );
    if (own.length === 1) {
      found = own;
      whole = true;
    }
  }
  if (!found.length && located.length)
    return {
      status: "missing",
      reason: `No compatible symbol at the planned location (${at}): ${located
        .slice(0, 3)
        .map((s) => `${s.kind} ${s.identity}`)
        .join(
          ", ",
        )}${located.length > 3 ? ", …" : ""} cannot carry a planned ${item.kind}.`,
    };
  if (found.length === 1)
    return {
      status: "proposed",
      symbol: view.summarize(found[0]!),
      reason: whole
        ? `The file at the planned location (${where.path}).`
        : `The only symbol at the planned location (${at}).`,
    };
  if (found.length)
    return {
      status: "ambiguous",
      candidates: found.slice(0, 5).map((s) => view.summarize(s)),
      reason: `${found.length > 20 ? "More than 20" : found.length} symbols match the planned location (${at}); link the intended one explicitly.`,
    };
  if (file?.reason && file.status !== "failed")
    return {
      status: "unverifiable",
      reason: `${where.path} parsed only partially (${file.reason}); the planned location (${at}) cannot be checked.`,
    };
  // A folder planned with no symbol is built through its parts; a symbol
  // named explicitly that is not there is missing, in a folder as at the
  // project root.
  const folder =
    where.path !== undefined &&
    file === null &&
    graphStore.hasFilesUnder(graph, key!);
  if (folder && where.symbol === undefined)
    return {
      status: "present",
      reason: `${where.path} is a folder in the code; a folder has no symbol to link. It is built through its parts (records whose parent is this one).`,
    };
  const followed = followPlannedSymbol(graph, view, item, file !== null);
  if (followed) return followed;
  return {
    status: "missing",
    reason:
      where.path !== undefined && file === null && !folder
        ? `${where.path} is not in the code yet (planned: ${at}).`
        : where.path !== undefined && where.symbol === undefined
          ? `${where.path} has no symbol named ${item.title} that can carry a planned ${item.kind ?? "record"}.`
          : `No symbol at the planned location (${at}) yet.`,
  };
}

/** A planned symbol not at its planned place may have been written
 * elsewhere or under a longer name: the only symbol of a fitting kind with
 * the planned name in another file (moved), or else the only one in the
 * planned file whose name begins with or contains the planned name
 * (renamed). Proposed with the reason saying which; never applied. */
function followPlannedSymbol(
  graph: SqliteGraphStore,
  view: GraphView,
  item: { title: string; kind?: string; location?: PlanLocation | undefined },
  fileExists: boolean,
): LinkProposal | null {
  const where = item.location;
  if (!where?.symbol || where.path === undefined) return null;
  const planned = `${where.symbol} in ${where.path}`;
  const elsewhere = locationCandidates(
    graph,
    { title: item.title, location: { symbol: where.symbol } },
    21,
  ).filter((s) => kindFits(item.kind, s.kind) && s.file !== where.path);
  if (elsewhere.length === 1)
    return {
      status: "proposed",
      symbol: view.summarize(elsewhere[0]!),
      reason: `Moved? Planned as ${planned}; the only ${where.symbol} that can carry it is in ${elsewhere[0]!.file}.`,
    };
  if (!fileExists) return null;
  const name = where.symbol.split(/[.:]/).at(-1)!.toLowerCase();
  const longer = graphStore
    .findSymbols(graph, { file: where.path })
    .filter(
      (s) =>
        !scoped(s) &&
        kindFits(item.kind, s.kind) &&
        s.name.toLowerCase() !== name &&
        s.name.toLowerCase().includes(name),
    );
  if (longer.length === 1)
    return {
      status: "proposed",
      symbol: view.summarize(longer[0]!),
      reason: `Renamed? Planned as ${planned}; ${longer[0]!.name} there is the only symbol whose name contains ${where.symbol}.`,
    };
  return null;
}

type ReadPlanned<T> = (
  graph: SqliteGraphStore,
  /** Reads every indexed file: made for who needs it. */
  view: () => GraphView,
  item: NonNullable<ReturnType<typeof planRecord>> & {
    location: PlanLocation;
  },
) => T;
/** Reads the code for one record with a planned location, from the last code
 * index (`noSync`) or after a sync; null when it has none to read (it has no
 * location, or the plan rows are behind the active revision). */
async function readPlanned<T>(
  input: CodeLinkOptions & { record: string },
  read: ReadPlanned<T>,
): Promise<T | null> {
  const root = await projectRoot(input.root);
  return withStore(
    root,
    false,
    input.writer,
    async (store) => {
      const rows = store && planRowsFresh(store.db) ? store.db : null;
      const item = rows
        ? planRecord(rows, input.record.replace(/^plan:/, ""))
        : null;
      if (!item?.location) return null;
      const { location } = item;
      const { summary } = await syncGraph(root, input);
      const graph = openGraph(root);
      if (!graph) return null;
      try {
        return graphStore.readCommandSnapshot(graph, () =>
          read(graph, () => graphView(graph, summary.failedFiles), {
            ...item,
            location,
          }),
        );
      } finally {
        graphStore.close(graph);
      }
    },
    false,
    input.designLoaded,
  );
}

/** The link one record's planned location proposes. */
export const recordLinkProposal = (
  input: CodeLinkOptions & { record: string },
): Promise<LinkProposal | null> =>
  readPlanned(input, (graph, view, item) => proposeLink(graph, view(), item));

/** Whether one of these symbols is what the record's planned location names:
 * the only one of that name there, or with no name planned, one in that file
 * or folder. Two that the name fits are not told apart. */
export async function isLinkedWherePlanned(
  input: CodeLinkOptions & { record: string; refs: readonly string[] },
): Promise<boolean> {
  const answer = await readPlanned(input, (graph, _view, item) => {
    const { path, symbol } = item.location;
    if (symbol !== undefined) {
      const found = locationCandidates(graph, item, 21);
      return found.length === 1 && input.refs.includes(found[0]!.id);
    }
    if (path === undefined) return false;
    const key = planPathKey(path);
    return input.refs.some((ref) => {
      const file = graphStore.getSymbol(graph, ref)?.file;
      return (
        file !== undefined &&
        (!key || file === key || file.startsWith(key + "/"))
      );
    });
  });
  return answer ?? false;
}
