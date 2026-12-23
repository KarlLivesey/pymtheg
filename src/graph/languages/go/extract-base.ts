// SPDX-License-Identifier: MIT
// The Go extractor's state and primitives: the file's symbols, links and
// facts, the owner and local scopes of the current position, and the
// signature readers every declaration uses. extract-type-declarations.ts,
// extract-declarations.ts and extract.ts build on it in that order.
import { basename } from "node:path";
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import type {
  Diagnostic,
  Json,
  LinkDraft,
  SourceRange,
  SymbolDraft,
} from "../../types.js";
import { type Desc, type FileFact, KNOWN_GOARCH, KNOWN_GOOS } from "./model.js";
import type { Binding, Declared, ReturnedValue } from "./extract-bindings.js";
import {
  fieldOf,
  fieldsOf,
  named,
  type ParameterGroup,
  parameterGroups,
  range,
} from "./extract-syntax.js";
import { walk } from "./extract.js";
import {
  functionTerm,
  lookupLocal,
  resultDescs,
  typedValue,
  typeRef,
} from "./extract-types.js";

export function fileFacts(path: string): FileFact {
  const fact: FileFact = { imports: [], test: path.endsWith("_test.go") };
  const parts = basename(path, ".go").split("_");
  if (fact.test) parts.pop();
  const last = parts.at(-1);
  const previous = parts.at(-2);
  if (parts.length > 1 && last !== undefined) {
    if (KNOWN_GOARCH.has(last)) {
      fact.goarch = last;
      if (
        parts.length > 2 &&
        previous !== undefined &&
        KNOWN_GOOS.has(previous)
      )
        fact.goos = previous;
    } else if (KNOWN_GOOS.has(last)) fact.goos = last;
  }
  return fact;
}

/**
 * One file's extraction state: what it has found so far and where the walk
 * is. The primitives below are shared by every layer.
 */
export interface GoExtractor {
  readonly path: string;
  readonly text: string;
  readonly symbols: SymbolDraft[];
  readonly diagnostics: Diagnostic[];
  readonly links: LinkDraft[];
  readonly fact: FileFact;
  /**
   * Body facts of each function and method declaration, by symbol key
   * (OBS-0, "Body categories"), so observation never reparses. They are kept
   * out of symbol data: their offsets would change the position-independent
   * surface and implements keys on every edit above a declaration.
   */
  readonly bodies: { [key: string]: Json };
  /** The local scopes in force, innermost last. */
  readonly scopes: Map<string, Desc>[];
  readonly byKey: Map<string, SymbolDraft>;
  owner: string;
  /** Calls through a local binding, decided once every write is seen. */
  readonly localCalls: { link: LinkDraft; binding: Binding }[];
  /**
   * What each `return` of the function or method being walked gives, by
   * position; undefined inside a func literal and outside functions.
   */
  returns: ReturnedValue[][] | undefined;
  // Type declarations (extract-type-declarations.ts).
  readonly localIdentities: Set<string>;
  readonly localStructs: Map<string, number>;
  readonly fieldStructs: Map<string, number>;
  /** Identity of each anonymous struct symbol, by the start offset of its type. */
  readonly anonymousStructs: Map<number, string>;
  /**
   * While inside a field-only anonymous struct: the owner an embedding
   * anonymous struct had in 0.1.0, when such structs were not symbols.
   */
  legacyOwner: string | undefined;
  // The file's top level (extract-declarations.ts).
  /** A `//go:build` line was seen: it alone is the constraint, as in Go. */
  modernBuild: boolean;
  /** Legacy `+build` lines before the package clause, with their rows. */
  readonly legacyLines: { text: string; row: number }[];
  // The walk (extract.ts).
  walkDepth: number;
  /**
   * Set when nesting is deeper than `MAX_WALK_DEPTH`: the file cannot be read in
   * full, so it fails like a file with a syntax error (index.ts).
   */
  truncated: Diagnostic | undefined;
  /**
   * Declarations only (a dependency's source, dependency-table.ts): bodies
   * and package-value initializers are not walked, so no links or locals.
   */
  declarationsOnly?: true;
}

export function createGoExtractor(path: string, text: string): GoExtractor {
  return {
    path,
    text,
    symbols: [],
    diagnostics: [],
    links: [],
    fact: fileFacts(path),
    bodies: {},
    scopes: [],
    byKey: new Map(),
    owner: "file",
    localCalls: [],
    returns: undefined,
    localIdentities: new Set(),
    localStructs: new Map(),
    fieldStructs: new Map(),
    anonymousStructs: new Map(),
    legacyOwner: undefined,
    modernBuild: false,
    legacyLines: [],
    walkDepth: 0,
    truncated: undefined,
  };
}

// ---- symbols and links -------------------------------------------------
export function addSymbol(
  ex: GoExtractor,
  kind: string,
  name: string,
  identity: string,
  span: SourceRange,
  data?: { [key: string]: Json },
): string {
  const key = `${kind}:${span.start}:${identity}`;
  const symbol: SymbolDraft = {
    key,
    name,
    kind,
    identity,
    range: span,
    ...(data ? { data } : {}),
  };
  ex.symbols.push(symbol);
  ex.byKey.set(key, symbol);
  return key;
}

export function addLink(
  ex: GoExtractor,
  kind: string,
  targetName: string,
  span: SourceRange,
  data?: { [key: string]: Json },
  source = ex.owner,
): void {
  ex.links.push({
    sourceKey: source,
    kind,
    targetName,
    range: span,
    ...(data ? { data } : {}),
  });
}

export function contains(
  ex: GoExtractor,
  parent: string,
  child: string,
  span: SourceRange,
): void {
  const symbol = ex.byKey.get(child)!;
  addLink(ex, "contains", symbol.identity, span, { child }, parent);
}

export function within(
  ex: GoExtractor,
  owner: string,
  action: () => void,
): void {
  const previous = ex.owner;
  ex.owner = owner;
  try {
    action();
  } finally {
    ex.owner = previous;
  }
}

export function scoped(
  ex: GoExtractor,
  action: () => void,
  initial?: Map<string, Desc>,
): void {
  ex.scopes.push(initial ?? new Map<string, Desc>());
  try {
    action();
  } finally {
    ex.scopes.pop();
  }
}

/** Declares a local in the innermost scope; variables become live bindings. */
export function declare(
  ex: GoExtractor,
  name: string,
  desc: Desc,
  declared: Declared = {},
): void {
  if (name === "_" || !ex.scopes.length) return;
  const binding: Binding = {
    d: desc,
    ...(declared.initializer && { initializer: declared.initializer }),
    writes: [],
    opaque: false,
    literalWrites: [],
    ...(declared.at ? { name: { name, ...range(declared.at) } } : {}),
    ...(declared.parameter ? { parameter: true } : {}),
    ...(declared.initialized ? { initialized: true } : {}),
    ...(declared.literal ? { literal: true } : {}),
    ...(declared.namedType ? { namedType: true } : {}),
  };
  ex.scopes
    .at(-1)!
    .set(name, desc.k === "localtype" ? desc : { k: "ref", b: binding });
}

/** Records a write to a local variable; null means the written value is not knowable. */
export function write(
  ex: GoExtractor,
  name: string,
  desc: Desc | null,
  literal = false,
): void {
  const found = lookupLocal(ex.scopes, name);
  if (found?.k !== "ref") return;
  const binding = found.b as Binding;
  if (desc === null) binding.opaque = true;
  else {
    binding.writes.push(desc);
    binding.literalWrites.push(literal);
  }
}

/** Type parameters with their constraint when it is a single named (non-predeclared) type. */
export function typeParams(
  ex: GoExtractor,
  list: Node | null,
): Map<string, Desc> {
  const scope = new Map<string, Desc>();
  for (const declaration of named(list)) {
    const constraint = named(fieldOf(declaration, "type"));
    const ref =
      constraint.length === 1 ? typeRef(ex.scopes, constraint[0]!) : null;
    const desc: Desc =
      ref && ref.q !== ""
        ? { k: "localtype", tp: true, c: ref }
        : { k: "localtype", tp: true };
    for (const name of fieldsOf(declaration, "name"))
      if (name) scope.set(name.text, desc);
  }
  return scope;
}

export function walkTypeParams(ex: GoExtractor, list: Node | null): void {
  for (const declaration of named(list)) {
    const type = fieldOf(declaration, "type");
    if (type) walk(ex, type);
  }
}

/**
 * Links the types of a signature, `node`'s parameters and result, and then
 * (when `bind`) declares their names in the current scope. They are in scope
 * in the function's body only (spec, "Declarations and scope"), so every type
 * is read first: in `func f(status string, next status) status` both later
 * uses are the package's type.
 */
export function walkSignature(ex: GoExtractor, node: Node, bind = true): void {
  const declared: { group: ParameterGroup; value: Desc }[] = [];
  for (const list of [fieldOf(node, "parameters"), fieldOf(node, "result")]) {
    if (!list) continue;
    if (list.type !== "parameter_list") {
      // A single unnamed result type.
      walk(ex, list);
      continue;
    }
    for (const group of parameterGroups(list)) {
      const { type, variadic } = group;
      if (type) walk(ex, type);
      if (!bind || !group.names.length) continue;
      const value: Desc = type ? typedValue(ex.scopes, type) : { k: "local" };
      declared.push({
        group,
        value: variadic ? { k: "cont", e: value } : value,
      });
    }
  }
  for (const { group, value } of declared)
    for (const name of group.names)
      declare(ex, name.text, value, { at: name, parameter: true });
}

export function signatureData(
  ex: GoExtractor,
  parameters: Node | null,
  result: Node | null,
  scope: Map<string, Desc>,
): { [key: string]: Json } {
  ex.scopes.push(scope);
  try {
    const results = resultDescs(ex.scopes, result) as unknown as Json[];
    return {
      results,
      sig: functionTerm(ex.scopes, parameters, result) as unknown as Json,
    };
  } finally {
    ex.scopes.pop();
  }
}

export function walkChildren(ex: GoExtractor, node: Node): void {
  for (const child of node.namedChildren) if (child) walk(ex, child);
}
