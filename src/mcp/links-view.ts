// SPDX-License-Identifier: MIT
import { linkTargetDigest } from "../architecture/code-links.js";
import type {
  CodeLinkDifferenceResult,
  CreateCodeLinksResult,
  LinkCandidatesResult,
} from "../architecture/code-links.js";
import type { PlannedItem } from "../architecture/code-links-planned.js";
import type {
  CheckCodeLinksResult,
  CodeLinkHistoryEntry,
  CodeLinkHistoryResult,
  CodeLinkState,
  CreateCodeLinkResult,
  CreateRequirementResult,
  GraphSummary,
  ListCodeLinksResult,
  NotFollowedCaller,
  RefreshCodeLinkResult,
  RemoveCodeLinkResult,
  RequirementTouch,
  RequirementsForResult,
  ResolvedCodeLink,
  StoredCodeLink,
  SymbolSummary,
  UnlinkedResult,
} from "../architecture/code-links.js";

/** Bounded presentation only: all resolution and mutation stays in code-links. */
export const linkSections = [
  "items",
  "matches",
  "failed_files",
  "not_followed",
  "symbols",
] as const;
export type LinkSection = (typeof linkSections)[number];
type Row = Record<string, unknown>;
export interface LinkSummary {
  action: string;
  status: string;
  counts: Record<CodeLinkState, number> | null;
  passed: boolean | null | undefined;
  libraryPassed: boolean | null;
  allowMoved: boolean;
  failingCount: number;
  orphanedCount: number;
  verificationComplete: boolean;
  graph: {
    complete: boolean;
    syncMode: string;
    failedFileCount: number;
    staleFiles: string[];
    staleFileCount: number;
    warnings: string[];
  } | null;
  impactIncomplete: boolean;
  /** No callers to give yet: ask again (RequirementsForResult). */
  impactWithheld: boolean;
  impactNotes: string[];
  notFollowedCount: number;
  sourceTruncated: boolean;
  message: string;
  publicRule: string | null;
  /** A write's paths the shared design and a private source both hold. */
  privateConflicts?: string[];
  /** candidates: records with no link after those ranked, and the `after`
   * that ranks the next ones (null when none are left). */
  recordsLeft?: number;
  nextAfter?: string | null;
  textClipped: boolean;
  totals: Record<string, number>;
}
export interface LinkView {
  summary: LinkSummary;
  tables: Record<LinkSection, Row[]>;
}

/** The result of any code-links function the links worker runs. */
export type CodeLinksResult =
  | CreateRequirementResult
  | CreateCodeLinkResult
  | RemoveCodeLinkResult
  | RefreshCodeLinkResult
  | ListCodeLinksResult
  | CheckCodeLinksResult
  | RequirementsForResult
  | UnlinkedResult
  | LinkCandidatesResult
  | CreateCodeLinksResult
  | CodeLinkHistoryResult;
/** Every field the view reads from a code-links result; each is optional
 * because each action returns only some of them. */
interface LinkResult {
  status?: string;
  counts?: Record<CodeLinkState, number>;
  passed?: boolean;
  allowMoved?: boolean;
  failing?: string[];
  orphaned?: string[];
  graph?: GraphSummary | null;
  impactIncomplete?: boolean;
  impactWithheld?: boolean;
  impactNotes?: string[];
  notFollowed?: NotFollowedCaller[];
  notFollowedCount?: number;
  symbols?: SymbolSummary[] | null;
  symbolsTruncated?: boolean;
  message?: string;
  publicRule?: string;
  links?: ResolvedCodeLink[];
  touched?: RequirementTouch[];
  entries?: CodeLinkHistoryEntry[];
  requirements?: RecordRef[];
  planned?: PlannedItem[];
  record?: CreateRequirementResult["record"];
  checkpoint?: string;
  link?: StoredCodeLink | null;
  before?: ResolvedCodeLink;
  matches?: SymbolSummary[];
  records?: (string | RecordRef)[];
  linkId?: string;
  state?: string;
  available?: boolean;
  reason?: string;
  difference?: CodeLinkDifferenceResult["difference"];
  candidateRecords?: LinkCandidatesResult["candidateRecords"];
  recordsLeft?: number;
  nextAfter?: string | null;
  results?: CreateCodeLinksResult["results"];
}
interface RecordRef {
  id: string;
  title: string;
}
/** A symbol as the code-links results describe it: a graph match, a stored
 * reference or a caller that was not followed. */
interface SymbolSource {
  graphId?: string | undefined;
  language?: string;
  path: string;
  kind?: string;
  identity: string;
  name?: string;
  line?: number | null | undefined;
  reason?: string;
  doc?: string;
}

export function makeLinkView(
  action: string,
  libraryResult: CodeLinksResult,
  input: Row = {},
): LinkView {
  const result: LinkResult = libraryResult;
  let clippedText = false;
  const preview = (value: string | null | undefined, max = 1200) => {
    const s = value ?? "";
    if (s.length > max) {
      clippedText = true;
      let end = max - 16;
      if (
        /[\uD800-\uDBFF]/.test(s[end - 1] ?? "") &&
        /[\uDC00-\uDFFF]/.test(s[end] ?? "")
      )
        end--;
      return s.slice(0, end) + "… [truncated]";
    }
    return s;
  };
  const symbol = (s: SymbolSource) => ({
    ref: s.graphId ?? null,
    language: s.language,
    path: s.path,
    kind: s.kind,
    identity: preview(s.identity),
    name: preview(s.name),
    line: s.line ?? null,
    ...(s.reason ? { reason: preview(s.reason) } : {}),
    ...(s.doc ? { doc: s.doc } : {}),
  });
  const stored = (s: StoredCodeLink) => ({
    id: s.id,
    // Sent back as expectedTarget with a remove or refresh.
    target: linkTargetDigest(s),
    record: s.record,
    symbol: symbol({
      ...s.symbol,
      graphId: s.hint.graphId,
      line: s.hint.line,
    }),
    removed: s.removed,
  });
  const resolved = (r: ResolvedCodeLink) => ({
    ...stored(r.link),
    state: r.state,
    recordPresent: r.recordPresent,
    recordChanged: r.recordChanged ?? false,
    current: r.current ? symbol(r.current) : null,
    differs: r.differs,
    suggestions: r.suggestions.map(symbol),
    suggestionsBound: 20,
    unverifiableFile: r.unverifiableFile,
    mayBeHiddenBy: r.mayBeHiddenBy.slice(0, 20),
    hiddenFileCount: r.mayBeHiddenBy.length,
    message: preview(r.message),
    next: r.recordChanged
      ? "The planning record changed since this link was reviewed: review the record and the code, then refresh the link."
      : r.state === "ok"
        ? "No refresh needed."
        : r.state === "moved" || r.state === "changed"
          ? "Review current code, then explicitly refresh this link if accepted."
          : "Inspect named files/suggestions; repair code, or refresh with to set to the intended symbol (a suggestion ref works). Suggestions are never applied.",
  });

  const tables: LinkView["tables"] = {
    items: [],
    matches: [],
    failed_files: [],
    not_followed: [],
    symbols: [],
  };
  const graph = result.graph;
  const verificationComplete =
    !graph ||
    (graph.complete &&
      !graph.failedFiles.length &&
      !graph.staleFiles.length &&
      // Informational warnings are shown but do not block.
      !graph.warningsIncomplete);
  const summary = {
    action,
    status:
      result.status ??
      (action === "check"
        ? result.passed && verificationComplete
          ? "ok"
          : "needs-attention"
        : "complete"),
    counts: result.counts ?? null,
    passed: action === "check" ? result.passed && verificationComplete : null,
    libraryPassed: result.passed ?? null,
    allowMoved: result.allowMoved ?? false,
    failingCount: result.failing?.length ?? 0,
    orphanedCount:
      result.orphaned?.length ??
      result.links?.filter((l) => !l.recordPresent).length ??
      0,
    verificationComplete,
    graph: graph
      ? {
          complete: graph.complete,
          syncMode: graph.syncMode,
          failedFileCount: graph.failedFiles.length,
          staleFiles: graph.staleFiles.slice(0, 20),
          staleFileCount: graph.staleFiles.length,
          warnings: graph.warnings.map((w) => preview(w)).slice(0, 20),
        }
      : null,
    impactIncomplete: result.impactIncomplete ?? false,
    impactWithheld: result.impactWithheld ?? false,
    impactNotes: (result.impactNotes ?? []).map((s) => preview(s)).slice(0, 20),
    notFollowedCount: result.notFollowedCount ?? 0,
    sourceTruncated: result.symbolsTruncated ?? false,
    message: preview(
      result.message ??
        (action === "check" && !verificationComplete
          ? "Links could not all be verified. Inspect failed/stale files and warnings; do not treat this as all good."
          : ""),
    ),
    publicRule: result.publicRule ?? null,
    ...(result.recordsLeft !== undefined
      ? { recordsLeft: result.recordsLeft, nextAfter: result.nextAfter ?? null }
      : {}),
  };
  const selectedInputs = [input.file, input.selector, input.symbol].filter(
    (v): v is string => typeof v === "string",
  );
  const isSelected = (path: string) =>
    selectedInputs.some(
      (value) =>
        value === path ||
        (value.startsWith(path + ":") &&
          /^\d+(?::\d+)?$/.test(value.slice(path.length + 1))),
    );
  tables.failed_files = (graph?.failedFiles ?? [])
    .map((f) => ({ ...f, reason: preview(f.reason) }))
    .sort((a, b) => Number(isSelected(b.path)) - Number(isSelected(a.path)));
  if (result.difference !== undefined)
    tables.items = [
      {
        link: result.linkId,
        state: result.state,
        available: result.available,
        reason: preview(result.reason),
        ...(result.difference
          ? {
              complete: result.difference.complete,
              rows: result.difference.entries,
            }
          : {}),
      },
    ];
  else if (result.results)
    // A batch add: one row per pair, in order.
    tables.items = result.results.map((r, index) => ({
      index,
      record: r.record,
      selector: preview(r.selector),
      status: r.status,
      ...(r.link ? { link: stored(r.link) } : {}),
      ...(r.warning ? { warning: preview(r.warning) } : {}),
      ...(r.matches.length
        ? {
            matches: r.matches.slice(0, 5).map(symbol),
            matchesTotal: r.matches.length,
          }
        : {}),
      message: preview(r.message),
    }));
  else if (result.links)
    tables.items = [...result.links]
      .sort(
        (a, b) =>
          Number(b.state !== "ok" || !b.recordPresent) -
          Number(a.state !== "ok" || !a.recordPresent),
      )
      .map(resolved);
  else if (result.touched)
    tables.items = result.touched.map((t) => ({
      ...t,
      title: preview(t.title),
      symbol: symbol(t.symbol),
    }));
  else if (result.entries)
    tables.items = result.entries.map((e) => ({
      ...e,
      symbol: symbol(e.symbol),
    }));
  else if (result.requirements)
    tables.items = [
      ...result.requirements.map((r) => ({
        ...r,
        title: preview(r.title),
        type: "requirement",
      })),
      ...(result.planned ?? []).map((p) => ({
        id: p.id,
        title: preview(p.title),
        kind: p.kind,
        ...(p.location ? { location: p.location } : {}),
        type: "planned",
        suggestions: p.suggestions.map(symbol),
        suggestionsTruncated: p.suggestionsTruncated,
        next: p.suggestions.length
          ? "If a suggested symbol implements this record, call `add` with the record ID and the symbol's `ref` as `selector`. Suggestions are never applied."
          : p.location
            ? "Nothing at the planned location yet; it is still planned."
            : "No symbol of this name yet; it is still planned.",
      })),
    ];
  else if (result.candidateRecords)
    tables.items = result.candidateRecords.map((r) => ({
      id: r.id,
      title: preview(r.title),
      kind: r.kind,
      type: "record",
      candidates: r.candidates.map((c) => ({
        ...symbol(c),
        score: c.score,
        nameWords: c.nameWords,
        ownerWords: c.ownerWords,
        docWords: c.docWords,
        pathWords: c.pathWords,
        bodyWords: c.bodyWords,
        ...(c.named ? { named: true } : {}),
        ...(c.planned ? { planned: c.planned } : {}),
        ...(c.near ? { near: c.near } : {}),
      })),
      clear: r.clear,
      next:
        !r.clear && r.candidates.length
          ? "No code clearly fits; these only come nearest. Search with code_graph for what the record describes, or review these; if one is the record's code, call add with this record and its ref."
          : r.candidates.length
            ? "Review the candidates (read_source or code_graph); if one is the record's code, call add with this record and its ref. Candidates are never applied."
            : "No declaration shares enough words with this record's title and note; search the graph or describe the record more fully.",
    }));
  else if (action === "requirement")
    tables.items = [{ ...result.record, checkpoint: result.checkpoint }];
  else if (result.link)
    tables.items = [
      {
        ...stored(result.link),
        ...(result.before ? { before: resolved(result.before) } : {}),
      },
    ];
  // Graph matches carry a graph ID; record matches are planning records.
  tables.matches = result.matches?.length
    ? result.matches.map(symbol)
    : (result.records ?? [])
        .filter((r): r is RecordRef => typeof r === "object")
        .map((r) => ({ ...r, title: preview(r.title) }));
  tables.symbols = (result.symbols ?? []).map(symbol);
  tables.not_followed = (result.notFollowed ?? []).map((s) => ({
    ...symbol(s),
    certainty: s.certainty,
  }));
  if (!tables.items.length && tables.matches.length) {
    tables.items = tables.matches.map((row) => ({
      ...row,
      type: row.ref ? "selector-match" : "record-match",
    }));
  }
  if (action === "unlinked" && result.symbols) {
    tables.items.push(
      ...tables.symbols.map((row) => ({ ...row, type: "public-symbol" })),
    );
  }
  summary.sourceTruncated ||=
    (result.notFollowedCount ?? 0) > tables.not_followed.length ||
    (result.links ?? []).some(
      (r) => r.suggestions.length >= 20 || r.mayBeHiddenBy.length > 20,
    );
  const totals = Object.fromEntries(
    Object.entries(tables).map(([k, v]) => [k, v.length]),
  );
  return { summary: { ...summary, textClipped: clippedText, totals }, tables };
}
