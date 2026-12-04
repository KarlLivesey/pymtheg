// SPDX-License-Identifier: MIT
// The Go extractor's state and primitives: the file's symbols, links and
// facts, the owner and local scopes of the current position, and the
// signature readers every declaration uses. extract-type-declarations.ts,
// extract-declarations.ts and extract.ts build on it in that order.
import { basename } from "node:path";
import type { Node } from "web-tree-sitter";
import type {
  Diagnostic,
  Json,
  LinkDraft,
  SourceRange,
  SymbolDraft,
} from "../../types.js";
import { type Desc, type FileFact, KNOWN_GOARCH, KNOWN_GOOS } from "./model.js";
import type { Binding, Declared } from "./extract-bindings.js";
import { fieldOf, fieldsOf, named, range } from "./extract-syntax.js";
import {
  functionTerm,
  type LocalLookup,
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

/** The extractor's state and the primitives its layers share. */
export abstract class GoExtractorBase {
  readonly symbols: SymbolDraft[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly links: LinkDraft[] = [];
  readonly fact: FileFact;
  /**
   * Body facts of each function and method declaration, by symbol key
   * (OBS-0, "Body categories"), so observation never reparses. They are kept
   * out of symbol data: their offsets would change the position-independent
   * surface and implements keys on every edit above a declaration.
   */
  readonly bodies: { [key: string]: Json } = {};
  protected scopes: Map<string, Desc>[] = [];
  protected byKey = new Map<string, SymbolDraft>();
  protected owner = "file";
  /** Calls through a local binding, decided once every write is seen. */
  protected localCalls: { link: LinkDraft; binding: Binding }[] = [];

  constructor(
    protected readonly path: string,
    protected readonly text: string,
  ) {
    this.fact = fileFacts(path);
  }

  // ---- symbols and links -------------------------------------------------

  protected symbol(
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
    this.symbols.push(symbol);
    this.byKey.set(key, symbol);
    return key;
  }
  protected link(
    kind: string,
    targetName: string,
    span: SourceRange,
    data?: { [key: string]: Json },
    source = this.owner,
  ): void {
    this.links.push({
      sourceKey: source,
      kind,
      targetName,
      range: span,
      ...(data ? { data } : {}),
    });
  }
  protected contains(parent: string, child: string, span: SourceRange): void {
    const symbol = this.byKey.get(child)!;
    this.link("contains", symbol.identity, span, { child }, parent);
  }
  protected within(owner: string, action: () => void): void {
    const previous = this.owner;
    this.owner = owner;
    try {
      action();
    } finally {
      this.owner = previous;
    }
  }
  protected scoped(action: () => void, initial?: Map<string, Desc>): void {
    this.scopes.push(initial ?? new Map<string, Desc>());
    try {
      action();
    } finally {
      this.scopes.pop();
    }
  }
  /** Declares a local in the innermost scope; variables become live bindings. */
  protected declare(name: string, desc: Desc, declared: Declared = {}): void {
    if (name === "_" || !this.scopes.length) return;
    const binding: Binding = {
      d: desc,
      writes: [],
      opaque: false,
      literalWrites: [],
      ...(declared.at ? { name: { name, ...range(declared.at) } } : {}),
      ...(declared.parameter ? { parameter: true } : {}),
      ...(declared.initialized ? { initialized: true } : {}),
      ...(declared.literal ? { literal: true } : {}),
      ...(declared.namedType ? { namedType: true } : {}),
    };
    this.scopes
      .at(-1)!
      .set(name, desc.k === "localtype" ? desc : { k: "ref", b: binding });
  }
  /** Records a write to a local variable; null means the written value is not knowable. */
  protected write(name: string, desc: Desc | null, literal = false): void {
    const found = this.local(name);
    if (found?.k !== "ref") return;
    const binding = found.b as Binding;
    if (desc === null) binding.opaque = true;
    else {
      binding.writes.push(desc);
      binding.literalWrites.push(literal);
    }
  }

  /** The innermost local of a name, if any (passed to the type and expression readers). */
  protected readonly local: LocalLookup = (name) => {
    for (let index = this.scopes.length - 1; index >= 0; index--) {
      const found = this.scopes[index]!.get(name);
      if (found) return found;
    }
    return undefined;
  };

  /** Type parameters with their constraint when it is a single named (non-predeclared) type. */
  protected typeParams(list: Node | null): Map<string, Desc> {
    const scope = new Map<string, Desc>();
    for (const declaration of named(list)) {
      const constraint = named(fieldOf(declaration, "type"));
      const ref =
        constraint.length === 1 ? typeRef(this.local, constraint[0]!) : null;
      const desc: Desc =
        ref && ref.q !== ""
          ? { k: "localtype", tp: true, c: ref }
          : { k: "localtype", tp: true };
      for (const name of fieldsOf(declaration, "name"))
        if (name) scope.set(name.text, desc);
    }
    return scope;
  }
  protected walkTypeParams(list: Node | null): void {
    for (const declaration of named(list)) {
      const type = fieldOf(declaration, "type");
      if (type) this.walk(type);
    }
  }

  /** Declares parameters in the current scope (when `declare`) and links their types. */
  protected parameters(list: Node | null, declare = true): void {
    if (!list) return;
    if (list.type !== "parameter_list") {
      // A single unnamed result type.
      this.walk(list);
      return;
    }
    for (const parameter of named(list)) {
      const type = fieldOf(parameter, "type");
      if (type) this.walk(type);
      if (!declare) continue;
      const value: Desc = type ? typedValue(this.local, type) : { k: "local" };
      const variadic = parameter.type === "variadic_parameter_declaration";
      for (const name of fieldsOf(parameter, "name"))
        if (name)
          this.declare(name.text, variadic ? { k: "cont", e: value } : value, {
            at: name,
            parameter: true,
          });
    }
  }

  protected signatureData(
    parameters: Node | null,
    result: Node | null,
    scope: Map<string, Desc>,
  ): { [key: string]: Json } {
    this.scopes.push(scope);
    try {
      const results = resultDescs(this.local, result) as unknown as Json[];
      return {
        results,
        sig: functionTerm(this.local, parameters, result) as unknown as Json,
      };
    } finally {
      this.scopes.pop();
    }
  }

  /** Walks a node for links and local scopes (extract.ts). */
  protected abstract walk(node: Node): void;

  protected walkChildren(node: Node): void {
    for (const child of node.namedChildren) if (child) this.walk(child);
  }
}
