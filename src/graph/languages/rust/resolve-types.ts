// SPDX-License-Identifier: MIT
/** The Rust resolver's shared types. */
import type { GraphLink, GraphSymbol, Json } from "../../types.js";
import type { Crate } from "./cargo.js";
import type { LibraryPath } from "./library.js";
import type { MacroInput } from "./macro-rules.js";

export type Data = Record<string, Json>;

export type Namespace =
  | "type"
  | "value"
  | "macro"
  | "any"
  | "import"
  | "importType";

export type AttributeOrigin = {
  name: string;
  scope: string;
  file: string;
  helper?: true;
  nested?: boolean;
};

export type AttributeGate = AttributeOrigin & {
  condition: string;
  explicit: boolean;
};

export interface Place {
  /**
   * C-24: the accessors a lookup passed through globs on the way here. A
   * glob-imported name is only as visible as the more restricted of the glob
   * and the item, so an item must be visible from each of them too.
   */
  viaGlobs?: Place[];
  crate: Crate;
  local: string;
  scope: string;
  directory: string;
  file: string;
  parent: Place | null;
  symbol?: GraphSymbol;
  uncertain?: boolean;
  conditions?: string[];
  opaqueAttributes?: string[];
  shadowableAttributes?: AttributeOrigin[];
  attributeGates?: AttributeGate[];
  noImplicitPrelude?: boolean;
  directoryUnverified?: boolean;
  // A module member path does not restart lookup in the extern prelude.
  libraryModuleMember?: boolean;
  /**
   * C-57: the predicate under which this file is the module's file, when
   * `cfg_attr(…, path = …)` alternatives choose it or one of its ancestor
   * module files (also in `conditions`).
   */
  pathPredicate?: string[];
}

export interface Found {
  symbols: readonly GraphSymbol[];
  complete: boolean;
  reason?: string;
  /**
   * Why other declarations may be missing here, where the reason does not say
   * so. No decision reads it: only the link that stays open (`openReason`).
   */
  unlisted?: string;
  /** Explanation for an empty result that did not make lookup incomplete. */
  emptyReason?: string;
  failedFiles?: string[];
  bound?: boolean;
  /** The scope (`file|local`) whose only possible binding is conditional checkout declarations. */
  onlyDeclarations?: string;
  opaqueAttributes?: readonly string[];
  // Captured import spellings survive even when their target/namespace cannot
  // be resolved. These are shadowing evidence, never semantic target proofs.
  possibleImportNames?: readonly string[];
  library?: LibraryPath;
  libraryScopes?: string[];
  associatedFallback?: true;
  scopeChanges?: number;
  /** C-15: the receiver gap cannot depend on a failed file. */
  unreadReceiver?: true;
}

export type AttributeContext = {
  shadowable: {
    name: string;
    scope: string;
    helper?: true;
    nested?: boolean;
  }[];
  implicit: {
    name: string;
    scope: string;
    condition: string;
    explicit: boolean;
  }[];
};

export type TextMacro = {
  symbol?: GraphSymbol;
  conditions?: string[];
  unseenReason?: string;
  file: string;
  scope: string;
  start: number;
  order: number[];
};

export type ScopeRead = {
  key: string;
  name: string;
  library: boolean;
  allowAssumption: boolean;
  attributeStart: number | undefined;
};

export type ScopeTrace = number | ScopeRead[];

export type Method = {
  symbol: GraphSymbol;
  conditions: string[];
  inherent: boolean;
  implType: string;
  generics: string[];
  uncertain: boolean;
  implKey: string;
  ownerRoot: string;
  declarationPlace: Place;
  argumentPlace: Place;
  argumentScope: string;
  argumentSyntax: string;
  universal: boolean;
  bounded: boolean;
};

// Alias expansion never treats an unexpanded alias as a disjoint nominal.
export type Expansion = {
  text: string;
  loc: Place;
  scope: string;
  unknown: boolean;
  externalShape?: string;
};

export type OpaqueOrigin = {
  loc: Place;
  name: string;
  scope: string;
  start: number;
  input?: MacroInput | undefined;
  attribute?: true;
  conditions?: string[];
  block?: true;
};

export type ArgumentKey = { key: string; alias: boolean };

export type TraitRisk = {
  other: boolean;
  /** Method names of third-party traits in scope, read from their source. */
  names: Set<string>;
  standard: Set<string>;
  standardGlob: boolean;
  glob: boolean;
  /** Checkout traits declared or imported in a scope the walk reached. */
  checkoutTraits: Set<GraphSymbol>;
};

export type Typed = {
  text: string;
  loc: Place;
  scope: string;
  generics: string;
  borrow: string;
  mutable: boolean;
  syntax: string;
  future?: boolean;
};

/** A gap; a trait object or `impl Trait` keeps its written type. */
export type Typing = Typed | { gap: string; object?: Typed };

export type Refusal = { detail: string; scopes: string[] };

export type ScopeRetry = {
  link: GraphLink;
  data: Data;
  libraryEligible: boolean;
  retry: boolean;
  adjusted: boolean;
  associatedFallback?: true;
  trace?: ScopeTrace;
  selected?: true;
  /** Kept for the resolution alone: the link keeps the reason the loop gave. */
  resolveOnly?: true;
};

export type MacroRetry = {
  link: GraphLink;
  ordinary: Data;
  checkoutChanges: number;
  libraryChanges: number;
  libraryEligible: boolean;
  fallbackHidLibrary: boolean;
};
