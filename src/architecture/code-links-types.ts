// SPDX-License-Identifier: MIT
/** Shared data shapes and the error type of the code-link commands. */
import type { GraphResponse } from "../graph/commands.js";
import type { HistoryWriter } from "../storage/recorded-history.js";

export const codeLinkSchema = "pymtheg.code-links/v1" as const;

/** The graph's position-independent symbol identity, plus a file-local ordinal. */
export interface CodeSymbolRef {
  /** Graph language module: "go", "rust" or "typescript". */
  language: string;
  /** Project-relative POSIX path. */
  path: string;
  kind: string;
  /** Scoped identity as the graph records it, e.g. `(*Repo).Load`, `impl Index::lookup`. */
  identity: string;
  name: string;
  /** Position among same kind+identity symbols in the file (graph ordinal). */
  ordinal: number;
  /** How many same kind+identity symbols the file held at link (or refresh)
   * time. When that count changes, the ordinal no longer identifies the
   * declaration. Absent on links made before it was recorded. */
  siblings?: number;
  /** A macro call declares it: the graph has it only while the toolchain's
   * answers are up to date. */
  macroCall?: true;
  /** A lexical scope can have indistinguishable siblings in the same file. */
  scope?: { fileHash: string; count: number };
}

/** Whitespace-normalised source hashes of the symbol at link (or refresh) time. */
export interface CodeFingerprint {
  /** `tokens`: signature and body hash the symbol's syntax-tree tokens
   * (formatting and comments ignored; see src/graph/token-fingerprint.ts).
   * Absent: they hash its normalised text (links made before tokens were
   * recorded, or code whose module records none). */
  basis?: "tokens";
  /** Text before the first `{` (the declaration head/signature). */
  signature: string;
  /** Text from the first `{` (the body); empty if none. */
  body: string;
  /** Outer attributes/directives attached above the symbol (Rust `#[...]`, Go
   * `//go:`/`//export` lines); empty string when none. Absent on links made
   * before attributes were fingerprinted (they read `changed` once). */
  attributes?: string;
}

export interface StoredCodeLink {
  /** Shared record UUID (stable; re-adding after removal gets a new one). */
  id: string;
  /** Planning record ID as the architecture projects it, e.g. `plan:R1`. */
  record: string;
  symbol: CodeSymbolRef;
  fingerprint: CodeFingerprint;
  /** Hints only; never used for identity. */
  hint: { line: number; graphId: string };
  /** Same-identity symbols in other files at link/refresh time (never move
   * targets). `null`: not recorded or over the bound, so `moved` is never claimed. */
  twins: { path: string; fingerprint: CodeFingerprint }[] | null;
  /** Prior symbol references keyed by the receipt's content hash, not wall time. */
  pathHistory?: Record<string, CodeSymbolRef>;
  created: string;
  refreshed: string | null;
  note: string;
  removed: boolean;
  /** The symbol's source when linked or last refreshed, the baseline a
   * changed link is compared with. Absent on older links and on symbols
   * over `reviewedTextLimit` characters. */
  reviewedText?: string;
  /** The planning record's content hash when the link was made or last
   * refreshed; a different current hash means its design changed since. */
  reviewedRecordHash?: string;
}

/** Symbols longer than this keep no reviewed text (a diff then says why). */
export const reviewedTextLimit = 1024 * 1024;
/** The stored baseline for a symbol's text, or nothing when it is too long. */
export const reviewedTextField = (text: string): { reviewedText?: string } =>
  text.length <= reviewedTextLimit ? { reviewedText: text } : {};

export type CodeLinkState =
  | "ok"
  | "changed"
  | "moved"
  | "ambiguous"
  | "missing"
  | "unverifiable";
export interface SymbolSummary {
  graphId: string;
  language: string;
  path: string;
  kind: string;
  identity: string;
  name: string;
  line: number | null;
  /** Why a suggestion is offered (suggestions only; never applied). */
  reason?: string;
  /** A linked symbol's doc comment, as its language module records it. */
  doc?: string;
}

export interface ResolvedCodeLink {
  link: StoredCodeLink;
  /** Current declaration shown for review, when requested by the caller. */
  sourceDigest?: string;
  /** The planning record as it was read with it, for the same. */
  recordDigest?: string;
  state: CodeLinkState;
  /** The planning record still exists in the current architecture. */
  recordPresent: boolean;
  /** The planning record changed since the link was reviewed (made or
   * refreshed). False when unknown (older links record no hash); absent
   * where the reader does not compare records (plan progress). */
  recordChanged?: boolean;
  /** Current symbol for ok/changed/moved. */
  current: SymbolSummary | null;
  /** What differs from the recorded fingerprint/location. */
  differs: ("attributes" | "signature" | "body" | "path")[];
  /** For missing: candidates to relink by hand. Never applied automatically. */
  suggestions: SymbolSummary[];
  /** For unverifiable: the failed or partial file, always named. */
  unverifiableFile: { path: string; reason: string } | null;
  /** Failed/partial files that may hide the target (missing/moved assessments). */
  mayBeHiddenBy: string[];
  message: string;
}

export interface GraphSummary {
  complete: boolean;
  syncMode: string;
  failedFiles: GraphResponse["failedFiles"];
  staleFiles: string[];
  warnings: string[];
  /** Some warning says answers may be incomplete (GraphResponse warnings). */
  warningsIncomplete: boolean;
}

export interface CodeLinkOptions {
  /** Project directory (any directory inside it). Default: current directory. */
  root?: string;
  /** Skip syncing the graph with current files (answers may be stale). */
  noSync?: boolean;
  /** Read the graph as last indexed without checking files at all (no
   * sync and no stale-file list), for link states shown "as of the last
   * index". Implies `noSync`. */
  storedGraph?: boolean;
  /** The graph as it was brought up to date before the design lock was taken
   * (`syncedFirst`): nothing syncs it again. */
  synced?: GraphSummary;
  /** A read whose caller has already loaded the committed design folder
   * into the store (`loadDesignText`) for this one answer: it reads the
   * store as loaded then, without checking the folder again. Ignored by
   * writes, which load under the design lock. */
  designLoaded?: boolean;
  signal?: AbortSignal;
  /** Tests inject a writer/clock; production uses `.pymtheg/local/writer.json`. */
  writer?: HistoryWriter;
}

/** Machine-readable failure codes for wrappers (`error.code`). */
export type CodeLinkErrorCode =
  | "invalid-input"
  | "link-not-found"
  | "link-ambiguous"
  | "ambiguous-selector"
  | "selector-not-found"
  | "locked"
  | "graph-changed"
  | "record-conflict"
  | "link-changed";
export class CodeLinkError extends Error {
  constructor(
    readonly code: CodeLinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CodeLinkError";
  }
}
