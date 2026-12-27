// SPDX-License-Identifier: MIT
import { absentBaseAssumptionText } from "../graph/languages/typescript/absent-base.js";
import { createHash } from "node:crypto";
import type { GraphResponse } from "../graph/commands.js";
import type { ToolchainModuleState } from "../graph/command-toolchain.js";
import {
  macroScopeAssumption,
  macroScopeAssumptionText,
} from "../graph/languages/rust/macro-scope-assumption.js";
import {
  statedEntryAssumption,
  statedEntryAssumptionText,
  unbuiltEntryAssumption,
  unbuiltEntryAssumptionText,
} from "../graph/languages/typescript/entry-build.js";
import { textPage } from "./text-pages.js";
import {
  withoutExtensionAssumption,
  withoutExtensionText,
} from "../graph/languages/typescript/import-extension.js";
import { exploreText } from "./graph-explore.js";
import { knownCallers } from "../graph/known-callers.js";
import { uncertaintyReasons } from "../graph/target-lists.js";
import { hasWords, whyNotKnown } from "../shared/not-known-words.js";

const assumptionDescriptions = new Map([
  [macroScopeAssumption, macroScopeAssumptionText],
  [unbuiltEntryAssumption, unbuiltEntryAssumptionText],
  [statedEntryAssumption, statedEntryAssumptionText],
  [withoutExtensionAssumption, withoutExtensionText],
]);

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** The text of a projected fact: scalars as printed, absent facts empty. */
const factText = (v: unknown): string => {
  switch (typeof v) {
    case "string":
      return v;
    case "number":
    case "boolean":
    case "bigint":
      return String(v);
    case "object":
      return v === null ? "" : JSON.stringify(v);
    default:
      return "";
  }
};
const clip = (v: unknown, size = 200) => {
  const text = factText(v);
  let end = size;
  if (
    end > 0 &&
    /[\uD800-\uDBFF]/.test(text[end - 1] ?? "") &&
    /[\uDC00-\uDFFF]/.test(text[end] ?? "")
  )
    end--;
  return text.length <= size ? text : text.slice(0, end) + "… [see detail]";
};
export const graphSections = [
  "answer",
  "symbols",
  "links",
  "possible_callers",
  "frontiers",
  "targets",
  "failed_files",
  "stale_files",
  "warnings",
  "modules",
  "legend",
  "detail",
] as const;
export type GraphSection = (typeof graphSections)[number];
/** A projection of command facts only: no resolution, selection or traversal here. */
export interface GraphView {
  readonly tables: Record<string, Record<string, unknown>[]>;
  readonly details: Map<string, string>;
  summary: Record<string, unknown>;
  readonly reasonCodes: Map<string, string>;
  readonly symbols: Map<string, Record<string, unknown>>;
  readonly linkRows: Map<string, Record<string, unknown>>;
  /** An explore answer's text (also detail ref "explore"), else null. */
  explore: string | null;
}
export function createGraphView(response: GraphResponse): GraphView {
  const view: GraphView = {
    tables: {},
    details: new Map<string, string>(),
    summary: {},
    reasonCodes: new Map<string, string>(),
    symbols: new Map<string, Record<string, unknown>>(),
    linkRows: new Map<string, Record<string, unknown>>(),
    explore: null,
  };
  for (const name of graphSections) view.tables[name] = [];
  // Only the auto-sync worker runs "sync". Its parent never reads pages.
  // Retaining every failure and the full index report here can exceed the
  // job limit after a successful sync. The Rust upgrade still needs its state.
  if (response.command === "sync") {
    const rust = response.toolchain?.rust;
    view.summary = {
      command: response.command,
      status: response.status,
      exitCode: response.exitCode,
      sync: {
        mode: response.sync.mode,
        complete: response.sync.complete,
        revision: response.sync.revision,
      },
      counts: response.counts,
      failedFileCount: response.failedFiles.length,
      staleFileCount: response.staleFiles.length,
      ...(rust ? { toolchain: { rust: { state: rust.state } } } : {}),
    };
    return view;
  }
  const symbol = (input: unknown): string | null => {
    const s = record(input);
    if (typeof s.id !== "string") return null;
    if (!view.symbols.has(s.id)) {
      view.details.set(s.id, JSON.stringify(s));
      const row = {
        ref: s.id,
        name: clip(s.name),
        qualifiedName: clip(s.identity),
        kind: s.kind,
        language: s.module,
        status: s.status,
        ...location(view, s),
        // The declaration's doc comment, as its language module records it.
        ...(typeof record(s.data).doc === "string"
          ? { doc: record(s.data).doc }
          : {}),
      };
      view.symbols.set(s.id, row);
      view.tables.symbols!.push(row);
    }
    return s.id;
  };
  const link = (input: unknown) => {
    const l = record(input);
    if (typeof l.id !== "string") return null;
    if (!view.linkRows.has(l.id)) {
      view.details.set(l.id, JSON.stringify(l));
      const known = knownCallers(l.data);
      const row = {
        ref: l.id,
        kind: l.kind,
        certainty: l.certainty,
        ...(l.decidedBy ? { decidedBy: l.decidedBy } : {}),
        ...(l.derivedFor ? { derivedFor: clip(l.derivedFor) } : {}),
        ...(l.unwrittenMethod
          ? { unwrittenMethod: clip(l.unwrittenMethod) }
          : {}),
        sourceStatus: l.sourceStatus,
        targetStatus: l.targetStatus,
        source: symbol(l.source),
        target: symbol(l.target),
        targetName: clip(l.targetName),
        ...location(view, l),
        // A call through a local or a parameter: no declaration is called.
        ...(l.local ? { through: record(l.local).through } : {}),
        reasons: reasons(view, l.data),
        ...(known ? { possible: known } : {}),
        // Members of a set of several targets (rows in the targets
        // section); a single target or library target is not a set.
        targetCount:
          l.certainty === "library"
            ? 0
            : list(l.targets).length + list(l.libraries).length,
        // Library targets are outside this project, never local symbols.
        ...(l.certainty === "library"
          ? { library: library(view, list(l.libraries)[0]) }
          : {}),
        detailRef: l.id,
      };
      view.linkRows.set(l.id, row);
      for (const c of list(l.targets).map(record))
        view.tables.targets!.push({
          link: l.id,
          symbol: symbol(c.symbol) ?? c.id,
          status: c.status,
        });
      if (l.certainty !== "library")
        for (const c of list(l.libraries))
          view.tables.targets!.push({
            link: l.id,
            library: library(view, c),
          });
    }
    return view.linkRows.get(l.id)!;
  };
  const data = record(response.data);
  const answer: Record<string, unknown>[] = [];
  if (data.library) {
    const library = record(data.library);
    answer.push({
      type: "library",
      unit: clip(library.unit),
      ...(library.symbol === undefined ? {} : { symbol: clip(library.symbol) }),
      place: "outside-project",
    });
  }
  if (data.symbol) answer.push({ type: "selected", ref: symbol(data.symbol) });
  if (data.from) answer.push({ type: "from", ref: symbol(data.from) });
  if (data.to) answer.push({ type: "to", ref: symbol(data.to) });
  for (const s of list(data.matches))
    answer.push({ type: "match", ref: symbol(s) });
  for (const s of list(data.symbols))
    answer.push({ type: "symbol", ref: symbol(s) });
  for (const input of list(data.inputs).map(record)) {
    for (const s of list(input.matches))
      answer.push({
        type: "selection",
        input: clip(input.input),
        ref: symbol(s),
        ambiguous: list(input.matches).length !== 1 || !!input.truncated,
        truncated: input.truncated,
      });
    // Suggestions for a selector that selected nothing; never selected.
    for (const s of list(input.nearMatches))
      answer.push({
        type: "near-match",
        input: clip(input.input),
        ref: symbol(s),
      });
  }
  const regular = new Set<string>();
  const exploreLinks: unknown[] = [];
  for (const l of [
    ...list(data.links),
    ...list(data.observedLinks),
    ...list(data.possibleTraversalLinks),
    ...list(record(data.possiblePath).links),
  ]) {
    const row = link(l);
    if (row && !regular.has(String(row.ref))) {
      regular.add(String(row.ref));
      view.tables.links!.push(row);
    }
  }
  for (const s of list(record(data.possiblePath).symbols)) symbol(s);
  if (data.explore) {
    const explore = record(data.explore);
    for (const item of list(explore.symbols).map(record)) {
      symbol(item.symbol);
      exploreLinks.push(...list(item.callers), ...list(item.callees));
    }
    for (const route of list(explore.routes).map(record))
      exploreLinks.push(...list(route.links));
    view.explore = exploreText(
      data.explore,
      data.inputs,
      response.partial,
      syntaxOnly(response),
    );
    view.details.set("explore", view.explore);
  }
  for (const l of exploreLinks) {
    const row = link(l);
    if (row && !regular.has(String(row.ref))) {
      regular.add(String(row.ref));
      view.tables.links!.push(row);
    }
  }
  // A callers or callees answer lists each call with the symbol at its
  // other end, so the first page names them without a symbols lookup.
  if (response.command === "callers" || response.command === "callees")
    for (const l of list(data.links)) {
      const row = link(l);
      if (!row) continue;
      const callers = response.command === "callers";
      answer.push({
        type: callers ? "caller" : "callee",
        ref: callers ? row.source : row.target,
        certainty: row.certainty,
        targetName: row.targetName,
        ...(row.through ? { through: row.through } : {}),
        ...(row.targetCount ? { targetCount: row.targetCount } : {}),
        ...(row.library ? { library: row.library } : {}),
        call: row.ref,
        callAt: row.at,
      });
    }
  // A references or implementations answer names the symbol at the other
  // end of each link, and each overriding member with the link it rests on.
  if (
    response.command === "references" ||
    response.command === "implementations"
  ) {
    if (response.command === "references")
      for (const l of list(data.links)) {
        const row = link(l);
        if (!row) continue;
        answer.push({
          type: "reference",
          ref: row.source,
          kind: row.kind,
          certainty: row.certainty,
          link: row.ref,
          at: row.at,
        });
      }
    // Each implementer as certain as its path, direct or through others.
    for (const i of list(data.implementers).map(record))
      answer.push({
        type: "implementer",
        ref: symbol(i.symbol),
        certainty: i.certainty,
        distance: i.distance,
        link: i.via,
      });
    for (const o of list(data.overrides).map(record)) {
      const via = link(o.via);
      if (via && !regular.has(String(via.ref))) {
        regular.add(String(via.ref));
        view.tables.links!.push(via);
      }
      answer.push({
        type: "override",
        ref: symbol(o.symbol),
        certainty: o.certainty ?? via?.certainty,
        implementer: via?.source,
        link: via?.ref,
      });
    }
  }
  for (const c of list(data.callers).map(record))
    answer.push({
      type: "impact",
      ref: symbol(c.symbol),
      certainty: c.certainty,
      distance: c.distance,
    });
  for (const group of list(data.possibleCallers).map(record)) {
    const frontier = group.symbol ? symbol(group.symbol) : symbol(data.symbol);
    if (group.links)
      view.tables.frontiers!.push({
        symbol: frontier,
        distance: group.distance,
        classCounts: group.classCounts,
        truncated: group.truncated,
      });
    const links =
      group.links === undefined || group.links === null
        ? [group]
        : list(group.links).map(record);
    for (const l of links) {
      const row = link(l);
      if (row)
        view.tables.possible_callers!.push({
          ...row,
          // A call can be definite to another symbol of the same answer.
          certainty: l.certainty,
          frontier,
          matchKind: l.matchKind,
        });
    }
  }
  view.tables.answer = answer.map((row) => ({
    ...view.symbols.get(String(row.ref)),
    ...row,
  }));
  const requested = [
    data.path,
    record(data.symbol).file,
    record(data.from).file,
    record(data.to).file,
    ...list(data.inputs).map((i) => record(i).input),
  ].filter((v): v is string => typeof v === "string");
  const priority = (path: string) => {
    const index = requested.findIndex(
      (input) =>
        input === path ||
        (input.startsWith(path + ":") &&
          /^\d+(?::\d+)?$/.test(input.slice(path.length + 1))),
    );
    return index < 0 ? Infinity : index;
  };
  const failedFiles = [...response.failedFiles].sort(
    (a, b) => priority(a.path) - priority(b.path),
  );
  view.tables.failed_files = failedFiles.map((f, i) => ({
    path: f.path,
    language: f.language,
    reasons: reasons(view, { reason: f.reason }),
    detailRef: detail(view, `failure:${i}`, f),
    range: f.range,
  }));
  view.tables.stale_files = response.staleFiles.map((f) => ({ ...f }));
  view.tables.warnings = response.warnings.map((w, i) => ({
    code: w.code,
    message: clip(w.message, 400),
    ...(w.example && { example: w.example }),
    fileCount: w.files.length,
    detailRef: detail(view, `warning:${i}`, w),
  }));
  view.tables.modules = response.modules;
  const pick = [
    "found",
    "searchIncomplete",
    "certainty",
    "hasPossibleCallers",
    "classCounts",
    "countsTruncated",
    "countBound",
    "kindCounts",
    "depth",
    "maxNodes",
    "maxEdges",
    "maxPossibleLinks",
    "visited",
    "possibleBounds",
    "includePossible",
    "caseSensitive",
    "caseFolding",
  ];
  const query = Object.fromEntries(
    pick.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]),
  );
  if (data.inputs)
    query.inputs = list(data.inputs)
      .map(record)
      .map((input) => ({
        input: clip(input.input),
        matches: list(input.matches).length,
        truncated: input.truncated,
        totalAtLeast: input.totalAtLeast,
        ...(list(input.nearMatches).length
          ? {
              nearMatches: list(input.nearMatches).map((s) =>
                clip(record(s).identity),
              ),
              nearMatchMeaning:
                "Nothing was selected. These symbols have a similar name; select one by its qualifiedName or ref.",
            }
          : {}),
      }));
  if (data.possiblePath)
    query.possiblePath = {
      certainty: record(data.possiblePath).certainty,
      symbols: list(record(data.possiblePath).symbols).map(symbol),
      links: list(record(data.possiblePath).links).map((l) => record(l).id),
    };
  // The route's state and what it did, not its cache keys, binary paths or
  // compiler probe: those are in section detail (ref "toolchain") and doctor.
  const toolchain = response.toolchain;
  const toolchainView = toolchain
    ? {
        setting: toolchain.setting,
        ...(toolchain.go ? { go: toolchainSummary(toolchain.go) } : {}),
        ...(toolchain.rust ? { rust: toolchainSummary(toolchain.rust) } : {}),
        detailRef: detail(view, "toolchain", toolchain),
      }
    : null;
  view.summary = {
    command: response.command,
    // Defaults (no toolchain, nothing clipped, no sync report, empty
    // sections) are left out, so each reply carries only what is true of it.
    ...(toolchainView ? { toolchain: toolchainView } : {}),
    // D22: the trust that applies on this machine, and how to answer it.
    ...(response.trust ? { trust: response.trust } : {}),
    ...(response.trustAnswer ? { trustAnswer: response.trustAnswer } : {}),
    // graph index: packages that aren't downloaded and what each answer does
    // (the full text is in the dependencies-missing warning).
    ...(response.dependencies
      ? {
          dependencies: response.dependencies.map(({ missing, ...gap }) => ({
            ...gap,
            missing: missing.slice(0, 20),
            missingCount: missing.length,
          })),
        }
      : {}),
    status: response.status,
    exitCode: response.exitCode,
    indexExists: response.indexExists,
    sync: {
      mode: response.sync.mode,
      complete: response.sync.complete,
      ...(response.sync.revision !== null
        ? { revision: response.sync.revision }
        : {}),
      ...(response.sync.report
        ? { reportRef: detail(view, "sync-report", response.sync.report) }
        : {}),
    },
    ...(response.partial ? { partial: response.partial } : {}),
    ...(response.syntaxOnly ? { syntaxOnly: true } : {}),
    counts: response.syntaxOnly
      ? { ...response.counts, unresolved: undefined, library: undefined }
      : response.counts,
    failedFileCount: response.failedFiles.length,
    staleFileCount: response.staleFiles.length,
    warnings: response.warnings.map((w) => w.code),
    truncated: response.truncated,
    query,
    resultCounts: response.resultCounts,
    coreLimit: response.limit,
    sectionCounts: {
      ...Object.fromEntries(
        Object.entries(view.tables)
          .filter(([, v]) => v.length)
          .map(([k, v]) => [k, v.length]),
      ),
      detail: view.details.size,
    },
    ...(nextSteps(response).length ? { next: nextSteps(response) } : {}),
  };
  return view;
}
/** What an answer from a first index that has not finished says of itself. */
const syntaxOnly = (response: GraphResponse): string | undefined =>
  response.warnings.find(({ code }) => code === "syntax-only")?.message;
/** What the reader should do about this answer; none for a complete one. */
function nextSteps(response: GraphResponse): string[] {
  const steps = [];
  if (response.failedFiles.length)
    steps.push(
      "Repair the named failed files: answers touching them are incomplete.",
    );
  if (response.syntaxOnly)
    steps.push(
      `${syntaxOnly(response)!} code_graph status says when it has (summary.sync.autoSync gives the reason when none can run).`,
    );
  else if (response.partial)
    steps.push(
      `Partial: ${response.partial.indexedFiles} of ${response.partial.totalFiles} files indexed, and no index has completed. Ask again once code_graph status reports the index complete (summary.sync.autoSync gives the reason when none can run); until then a missing symbol, caller or link is not absent.`,
    );
  else if (!response.indexExists || !response.sync.complete)
    steps.push(
      "The index is absent or incomplete: run code_graph index (or a query without noSync) and await completion.",
    );
  if (response.data?.searchIncomplete)
    steps.push(
      `The call path search reached its link or symbol limit. A path may still exist. Trace via an intermediate symbol or use pymtheg graph path with --limit above ${String(response.data.maxEdges)}.`,
    );
  else if (response.truncated)
    steps.push(
      "Truncated: narrow the selector, depth or file, or raise limit; later pages cannot recover what the query left out.",
    );
  return steps;
}

/** One language route's state, version and link counts. */
function toolchainSummary(state: ToolchainModuleState) {
  const kept: Record<string, unknown> = { state: state.state };
  if (state.reason !== undefined) kept.reason = clip(state.reason, 400);
  for (const key of [
    "pending",
    "go",
    "version",
    "configuration",
    "gapNote",
    "secondRunNote",
    "nestedNote",
    "upgradedLinks",
    "upgradedSeen",
    "upgradedNoneSeen",
    "confirmedLinks",
    "disagreements",
    "withheld",
    "libraryAnswers",
    "libraryOffered",
  ] as const)
    if (state[key] !== undefined) kept[key] = state[key];
  for (const [key, items] of [
    ["errorCount", state.errors],
    ["partialCount", state.partial],
    ["degradedCount", state.degraded],
  ] as const)
    if (items?.length) kept[key] = items.length;
  return kept;
}

/** A library target: unit and symbol outside this project, clipped. */
function library(view: GraphView, value: unknown) {
  const l = record(value);
  return {
    ref: l.id,
    ecosystem: l.ecosystem,
    unit: clip(l.unit),
    ...(l.symbol === undefined ? {} : { symbol: clip(l.symbol) }),
    ...(l.version === undefined
      ? {}
      : { version: clip(l.version), versionSource: clip(l.versionSource) }),
    evidence: l.evidence,
    place: "outside-project",
  };
}

function detail(view: GraphView, ref: string, value: unknown) {
  view.details.set(ref, JSON.stringify(value));
  return ref;
}

function location(view: GraphView, s: Record<string, unknown>) {
  return {
    file: s.file,
    at:
      typeof s.line === "number"
        ? `${factText(s.file)}:${s.line}:${factText(s.column)}`
        : null,
    line: s.line,
    column: s.column,
    endLine: s.endLine,
    endColumn: s.endColumn,
    // UTF-16 offsets stay in section detail, not on every row.
  };
}

/** What a value of the legend says in words, where it has any. */
function describe(field: string, value: unknown): string | undefined {
  const text = field === "open" ? record(value).reason : value;
  if (typeof text !== "string") return undefined;
  if (field === "assumes")
    return assumptionDescriptions.get(text) ?? absentBaseAssumptionText(text);
  if (!["reason", "uncertainty", "open"].includes(field)) return undefined;
  const terms = uncertaintyReasons(text);
  if (!terms.some((term) => hasWords(term))) return undefined;
  const { why, help } = whyNotKnown(terms);
  return help ? `${why} ${help}` : why;
}

function reasons(view: GraphView, value: unknown) {
  const data = record(value);
  const codes = [];
  for (const field of [
    "reason",
    "uncertainty",
    "open",
    "overflow",
    "opaqueAttributes",
    "reasons",
    "assumes",
    "conditions",
    "cause",
  ]) {
    const value = data[field];
    if (value === undefined) continue;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const v of values) {
      const key = JSON.stringify([field, v]);
      let code = view.reasonCodes.get(key);
      if (!code) {
        code = `r${view.reasonCodes.size + 1}`;
        view.reasonCodes.set(key, code);
        const description = describe(field, v);
        view.tables.legend!.push({
          code,
          field,
          value: clip(typeof v === "string" ? v : JSON.stringify(v), 400),
          ...(description ? { description } : {}),
          detailRef: detail(view, code, {
            field,
            value: v,
            ...(description ? { description } : {}),
          }),
        });
      }
      codes.push(code);
    }
  }
  return codes;
}

export function bytes(view: GraphView) {
  // Count rows independently: a retention check must not build a graph-sized string.
  // Include conservative framing overhead and escaped detail strings.
  let bytes = 1024 + Buffer.byteLength(JSON.stringify(view.summary));
  for (const [name, rows] of Object.entries(view.tables)) {
    bytes += Buffer.byteLength(name) + 8;
    for (const row of rows) bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
  }
  for (const entry of view.details)
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
  return bytes;
}

// Consecutive pages of a detail share its full-text digest. Keep only the
// last one per view, using the same string already held in its details.
const lastDetail = new WeakMap<GraphView, { text: string; hash: string }>();
function detailHash(view: GraphView, text: string): string {
  const last = lastDetail.get(view);
  if (last?.text === text) return last.hash;
  const hash = createHash("sha256").update(text).digest("hex");
  lastDetail.set(view, { text, hash });
  return hash;
}

export function page(
  view: GraphView,
  section: GraphSection,
  offset: number,
  limit: number,
  ref?: string,
) {
  if (section === "detail") {
    const text = view.details.get(ref ?? "");
    if (text === undefined)
      throw Error(
        "Unknown detail ref. Use a ref/detailRef from this job's pages.",
      );
    return {
      ...textPage(text, offset, Math.min(limit, 16384)),
      ref,
      totalCharacters: text.length,
      contentHash: detailHash(view, text),
    };
  }
  // An ordinary page can slice the stored rows without copying the section.
  const rows = view.tables[section]!;
  const all = ref
    ? rows.filter(
        (r) =>
          r.link === ref ||
          r.frontier === ref ||
          r.symbol === ref ||
          r.ref === ref ||
          r.code === ref,
      )
    : rows;
  if (offset > all.length)
    throw Error("Offset exceeds this section; use nextOffset.");
  const items = [];
  let bytes = 0;
  for (const row of all.slice(offset, offset + limit)) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (bytes + size > 24576) break;
    items.push(row);
    bytes += size;
  }
  if (!items.length && offset < all.length)
    throw Error(
      "One item exceeds the compact page budget; use section detail with its ref or narrow the query.",
    );
  return {
    section,
    ref: ref ?? null,
    items,
    total: all.length,
    offset,
    nextOffset:
      offset + items.length < all.length ? offset + items.length : null,
    pageLimited: items.length < Math.min(limit, all.length - offset),
  };
}
