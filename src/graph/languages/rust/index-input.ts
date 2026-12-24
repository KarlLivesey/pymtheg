// SPDX-License-Identifier: MIT
// The Rust phases' inputs: the analysis pass's starting facts, the resolve
// phase's records, and the link data both read.
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { ContextFile, FactsText, GraphFile, Json } from "../../types.js";
import { crates, type Crate } from "./cargo.js";
import type {
  DependencyReader,
  DependencySources,
} from "./dependency-source.js";
import { fileFacts } from "../../identity.js";
import type { WordFilters } from "./name-delta.js";
import { withoutMacroItems } from "./toolchain-macro-items.js";
import type { Labels } from "./positions.js";
import type { SetupSnapshot } from "./analyze-and-resolve.js";

export type RustAnalysisInput = {
  projectId: string;
  files: readonly Pick<GraphFile, "path" | "module" | "result">[];
  /**
   * The files as stored JSON text, for a phase that runs in a worker: they
   * cross as text and are decoded there (`decodedInput`), not cloned.
   */
  facts?: readonly FactsText[];
  contextFiles: Parameters<typeof crates>[0];
  /** Locked dependency source read for this index (dependency-source.ts). */
  dependencySources?: DependencySources;
  /**
   * One reader of those sources shared by the passes of one call, so each
   * dependency file is read and parsed once (its facts depend only on the
   * file). Opened from `dependencySources` when absent.
   */
  dependencyReader?: DependencyReader;
  /**
   * The checkout's crates (`cratesOf`), worked out once for the passes of
   * one call: they depend only on the Cargo files and the file paths.
   */
  crates?: readonly Crate[];
  /**
   * C-43: the toolchain route is on and answered. Links carrying `tc` (a
   * checkout symbol id from the strict join) are decided here.
   */
  toolchain?: {
    rustAnalyzer: string;
    configuration: string;
    /** Design B: each enclosing function's trace (see toolchain-join.ts). */
    functionTraces?: Record<string, { entries: Json[]; at: number[] }>;
    /** Per file, the code that configuration switches off, as offsets. */
    switchedOff?: Record<string, [start: number, end: number][]>;
    /** How Cargo builds each package, in the default and that other pass. */
    builds?: PackageBuilds[];
    allFeaturesBuilds?: PackageBuilds[];
    /** Files the all-features pass answered, with its configuration. */
    configurations?: Record<string, string>;
    /** The conditions of the files the default pass has off as a whole. */
    fileConditions?: Record<string, string[]>;
    /** Why links that wait for a feature have no answer. */
    whyOff?: string;
  };
  /** Where to keep this pass's decisions for the one after it (kept-decisions.ts). */
  keepDecisions?: string;
  /** Where a pass before this one kept them. */
  keptDecisions?: string;
  /** C-36: annotate only these files; every file still supplies facts. */
  scope?: readonly string[];
  /** With `scope`: also make the scope's resolve-phase decisions (analyze-and-resolve.ts). */
  handOverScope?: boolean;
  /**
   * The kept process's per-file results (resident-process.ts), by record:
   * a kept record's analysis input and identities are computed once. Only
   * in that process; never sent.
   */
  perFile?: PerFileResults;
  /**
   * The kept process's resolver setup (index-phases.ts, analyze-and-resolve.ts):
   * the state setup left, and what it was made from. Only in that process;
   * never sent.
   */
  keptSetup?: KeptSetup;
  /** With `keptSetup`: its key for this run (index-phases.ts `setupKeyOf`). */
  setupKey?: string;
};

/** A resolver setup kept for later runs, with what it was made from. */
export interface KeptSetup {
  snapshot?: SetupSnapshot;
  /** The project, its context files and dependency sources. */
  key?: string;
  /** Each file's labelled surface digest and the facts setup saw, by path. */
  files?: Map<string, { surface: string; facts: ReturnType<typeof fileFacts> }>;
}

/** Each record's analysis input and identities, kept with the record. */
export type PerFileResults = WeakMap<
  object,
  {
    /** The project and the file's own crate entry they were computed for. */
    key: string;
    input: Pick<GraphFile, "path" | "result"> | undefined;
    facts?: ReturnType<typeof fileFacts>;
    /** Its positions as labels (positions.ts), when they fit. */
    labels?: Labels | null;
    /** Its labelled surface's digest (index-phases.ts surfaceOf). */
    surface?: string;
    /**
     * Each of its links' data as the resolve phase reads the stored record
     * (index-phases.ts `resolvedData`), for a scope it is outside.
     */
    stored?: readonly (Json | undefined)[];
  }
>;

/** The input with its text-encoded files (`facts`) decoded into `files`. */
export function decodedInput<T extends RustAnalysisInput>(
  input: T,
): Omit<T, "facts"> {
  if (!input.facts) return input;
  const { facts, ...rest } = input;
  return {
    ...rest,
    files: [
      ...rest.files,
      ...facts.map(({ path, module, result }) => ({
        path,
        module,
        result: JSON.parse(result) as GraphFile["result"],
      })),
    ],
  };
}

/** Toolchain answers by outcome, and the first disagreements. */
export interface ToolchainDecisions {
  counts: Record<string, number>;
  disagreements: Json[];
}
export const beyondTest = (gates: readonly Json[] | undefined) =>
  (gates ?? []).some((gate) => gate !== "test");
/**
 * The reasons a source-only link records, one by one: the resolver joins
 * several with "; " (`uncertainty`). Every reason test reads this list,
 * never the joined string.
 */
export const uncertaintyReasons = (value: Json | undefined): string[] =>
  typeof value === "string" && value
    ? value
        .split(";")
        .map((reason) => reason.trim())
        .filter(Boolean)
    : [];
/** Link data that explains an open link; dropped when the toolchain decides it. */
export const OPEN_DATA = [
  "uncertainty",
  "targets",
  "targetCount",
  "opaqueAttributes",
  "cause",
  "assumes",
  "blocked",
  "receiverGap",
  "stdFallbackBlocked",
];

export const cargoInputs = (files: readonly ContextFile[]) =>
  files.map(({ path, status, text }) => ({ path, status, text }));

type Crates = ReadonlyMap<string, Crate>;
/** The checkout's crates, from its Cargo files and the paths of its files. */
export const cratesOf = (
  contextFiles: Parameters<typeof crates>[0],
  files: readonly Pick<GraphFile, "path">[],
): readonly Crate[] => crates(contextFiles, new Set(files.map((f) => f.path)));
export const rootsOf = (list: readonly Crate[]): Crates =>
  new Map(list.map((c) => [c.root, c]));

/** Link data an earlier analysis or toolchain run added, decided again. */
const EARLIER_LINK_FACTS = new Set([
  "targets",
  "targetCount",
  "possibleLibrary",
  "uncertainty",
  "assumes",
  "cause",
  "opaqueAttributes",
  "receiverTyping",
  // C-43: a previous run's toolchain record and outcome are decided again
  // (and re-added last, as in a cold run, so stored rows compare byte for
  // byte).
  "toolchain",
  "toolchainOutcome",
  "featureGate",
  // D24: a previous run's library offer too; the resolve phase applies any
  // offer it finds, so a stale one must not survive a run that is partial,
  // failed or off.
  "toolchainLibrary",
]);
const EARLIER_SYMBOL_FACTS = new Set([
  "underOpaqueAttribute",
  "opaqueAttributes",
]);

/**
 * A copy of `fields` without the `dropped` names, in the same key order as
 * a spread followed by deletes (without the slow object deletes).
 */
function without(
  fields: Record<string, Json>,
  dropped: ReadonlySet<string>,
): Record<string, Json> {
  const kept: Record<string, Json> = {};
  for (const name in fields)
    if (Object.hasOwn(fields, name) && !dropped.has(name))
      kept[name] = fields[name]!;
  return kept;
}

/**
 * The facts the analysis pass starts from: the parse facts without earlier
 * annotations. With `route`, the items this run's toolchain found stay.
 */
export function analysisInput(
  f: Pick<GraphFile, "path" | "result">,
  roots: Crates,
  route = false,
): Pick<GraphFile, "path" | "result"> {
  if (!route) f = { ...f, result: withoutMacroItems(f.result) };
  const crate = roots.get(f.path);
  const metadata = (f.result.data ?? {}) as Record<string, Json>;
  const contexts = (metadata.attributeContexts ?? []) as {
    sourceConditions?: string[];
  }[];
  const initialConditions = (d: Record<string, Json>): string[] => [
    ...new Set(
      metadata.hasSourceConditions
        ? (contexts[Number(d.attributeContext)]?.sourceConditions ?? [])
        : ((d.conditions ?? []) as string[]),
    ),
  ];
  const { decisions, ...data } = metadata;
  void decisions;
  return {
    path: f.path,
    result: {
      ...f.result,
      // Of a pass without the toolchain: only the scoped analysis reads it.
      ...(route && f.result.data ? { data } : {}),
      links: f.result.links.map((l) => {
        const previous = (l.data ?? {}) as Record<string, Json>;
        const record = (previous.toolchainLibrary ?? previous.toolchain) as
          | Record<string, Json>
          | undefined;
        // Restore cleared parse facts without losing this run's freshly
        // joined tc/tcl/trace or any newer facts on the incoming link.
        const source = {
          ...((record?.routeOff ?? {}) as Record<string, Json>),
          ...previous,
        };
        const data = without(source, EARLIER_LINK_FACTS);
        // Assigned in place, it keeps the position a spread would keep.
        data.conditions = initialConditions(data);
        return { ...l, data };
      }),
      symbols: f.result.symbols.map((s) => {
        const rest = without(
          (s.data ?? {}) as Record<string, Json>,
          EARLIER_SYMBOL_FACTS,
        );
        return {
          ...s,
          data: {
            ...rest,
            conditions: initialConditions(rest),
            ...(s.key === "file"
              ? {
                  unitKind: crate ? "crate" : "module",
                  crateName: crate?.name ?? "",
                  targetKind: crate?.kind ?? "",
                  edition: crate?.edition ?? null,
                  manifest: crate?.manifest ?? "",
                  workspace: crate?.workspace ?? null,
                }
              : {}),
          },
        };
      }),
    },
  };
}

export type RustRecord = Pick<GraphFile, "path" | "module" | "result">;

/**
 * The resolve phase's input, built from stored file records exactly as the
 * store presents it: every Rust symbol and parsed link, unresolved. The resolve
 * phase orders them by path and position (C-24).
 */
export function resolutionInput(
  projectId: string,
  records: readonly RustRecord[],
  contextFiles: Parameters<typeof crates>[0],
  dependencySources?: DependencySources,
) {
  const rust = records.filter((file) => file.module === "rust");
  const facts = rust.map((file) => fileFacts(projectId, file));
  return {
    projectId,
    contextFiles,
    ...(dependencySources ? { dependencySources } : {}),
    files: rust.map(({ path, module, result }) => {
      const { status, diagnostics, data } = result;
      return {
        path,
        module,
        result: {
          status,
          diagnostics,
          ...(data === undefined ? {} : { data }),
        },
      };
    }),
    symbols: facts.flatMap((fact) => fact.symbols),
    links: facts.flatMap((fact) => fact.links),
  };
}

export type ScopedRequest = RustAnalysisInput & {
  scope: readonly string[];
  /** The stored record of every edited file, before the edit. */
  previous: readonly RustRecord[];
  /**
   * The kept process's word filters of its records (name-delta.ts). Only in
   * that process; never sent.
   */
  wordFilters?: WordFilters;
};
