// SPDX-License-Identifier: MIT
import ts from "typescript";
import { type Judged, type Env, CLEAN, EMPTY, NONE } from "./judge-model.js";
import { type Settled } from "./judge-core.js";
import { type JudgeScope } from "./judge-scope.js";

/** The taint of a judgement, memoised per program by its key. */
export function createJudgeTaint(
  judge: JudgeScope,
): Pick<
  JudgeScope,
  "idOf" | "relevant" | "cycleKey" | "tainted" | "typeNodesOf"
> {
  const { input } = judge;

  // ---------------- taint of a judgement ----------------
  // C-47: a judgement's identity for the cycle check in `tainted`. A literal,
  // function or object judged again for the same node or symbol, with the
  // same `self` and type parameters bound to the same judgements, has the same
  // taint; each pass builds a new environment, so object identity alone never
  // repeated (Arg -> ArgParser -> opts: P & Arg<T, P> -> Arg …).
  const ids = new WeakMap<object, number>();
  let nextId = 1;
  const idOf = (value: object | undefined): number => {
    if (!value) return 0;
    let id = ids.get(value);
    if (id === undefined) ids.set(value, (id = nextId++));
    return id;
  };
  // C-47: the type parameters a node's judgement can read from its
  // environment: those it names. A name declared inside a function or
  // class can name that scope's parameters too, so such a node reads all.
  const namedParameters = new WeakMap<ts.Node, Set<ts.Symbol> | null>();
  function parametersNamed(node: ts.Node): Set<ts.Symbol> | null {
    const known = namedParameters.get(node);
    if (known !== undefined) return known;
    let named: Set<ts.Symbol> | null = new Set();
    const visit = (child: ts.Node): void => {
      if (!named) return;
      // A type query judges its expression, which reads no type parameter.
      if (ts.isTypeQueryNode(child)) {
        child.typeArguments?.forEach(visit);
        return;
      }
      if (ts.isIdentifier(child)) {
        const symbol = judge.symbolAt(child);
        if (symbol && symbol.flags & ts.SymbolFlags.TypeParameter)
          named.add(symbol);
        else if (symbol)
          for (const declaration of judge.resolved(symbol).declarations ?? [])
            if (
              !ts.isTypeParameterDeclaration(declaration) &&
              ts.findAncestor(
                declaration.parent,
                (up) =>
                  ts.isSourceFile(up) ||
                  ts.isFunctionLike(up) ||
                  ts.isClassLike(up),
              )?.kind !== ts.SyntaxKind.SourceFile
            ) {
              named = null;
              return;
            }
        return;
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    namedParameters.set(node, named);
    return named;
  }
  /** The bindings of `env` that judging `nodes` can read (all, without nodes). */
  function relevant(
    env: Env,
    nodes: readonly ts.Node[] | undefined,
  ): [ts.Symbol, () => Judged][] {
    if (!nodes) return [...env];
    const named = new Set<ts.Symbol>();
    for (const node of nodes) {
      const found = parametersNamed(node);
      if (!found) return [...env];
      for (const symbol of found) named.add(symbol);
    }
    return [...env].filter(([symbol]) => named.has(symbol));
  }
  // A bound value is compared by its own key, so a reference judged again
  // (`DefaultContext<Arg<T, P>>`, a new literal each time) still matches. A
  // literal's or function's key holds only the bindings its type nodes name.
  const keys = new WeakMap<Judged, string>();
  // A value whose key is being computed is named by its identity; a key
  // that consulted one begun before it is not cached.
  const computingKey = new Map<Judged, number>();
  function cycleKey(judged: Judged): Judged | string {
    switch (judged.k) {
      case "clean":
        return "clean";
      case "failed":
        return `failed:${judged.why}`;
      case "opaque":
        return `opaque:${judged.why}`;
      case "checked":
        return `checked:${idOf(judged.type)}`;
      case "static":
        return `static:${idOf(judged.symbol)}`;
      case "objectLiteral":
        return `objectLiteral:${idOf(judged.node)}`;
      case "union":
      case "tuple":
        break;
      default:
        break;
    }
    const known = keys.get(judged);
    if (known !== undefined) return known;
    const at = computingKey.get(judged);
    if (at !== undefined) {
      judge.hit(at);
      return `#${idOf(judged)}`;
    }
    const index = judge.flight++;
    computingKey.set(judged, index);
    try {
      const computed = judge.settled(index, () =>
        judge.deeper(() => keyOf(judged)),
      );
      if (computed.final && typeof computed.value === "string")
        keys.set(judged, computed.value);
      return computed.value;
    } finally {
      computingKey.delete(judged);
      judge.flight--;
    }
  }
  function keyOf(judged: Judged): Judged | string {
    if (judged.k === "union" || judged.k === "tuple") {
      const parts =
        judged.k === "union"
          ? // A union's taint is any part's: a repeated part adds nothing
            // (`A & B & B`, which an expanding type builds level by level).
            [...new Set(judged.parts.map(judge.valueKeyOf))].sort()
          : [...judged.elements, judged.rest ?? CLEAN].map(judge.valueKeyOf);
      return `${judged.k}[${parts.join(",")}]`;
    }
    if (
      judged.k !== "literal" &&
      judged.k !== "function" &&
      judged.k !== "object"
    )
      return judged;
    // A function is its whole set of declarations (an overload subset is
    // a different function).
    const anchor =
      judged.k === "literal"
        ? `${idOf(judged.node)}`
        : judged.k === "function"
          ? judged.decls.map(idOf).join("+")
          : `${idOf(judged.symbol)}`;
    // The taint of a literal or function reads its declared type nodes.
    const bindings = relevant(
      judged.env,
      judged.k === "literal"
        ? judged.node.members.flatMap((node) => typeNodesOf(node))
        : judged.k === "function"
          ? judged.decls.flatMap((node) => typeNodesOf(node))
          : undefined,
    )
      .map(([symbol, value]) => `${idOf(symbol)}=${judge.valueKeyOf(value())}`)
      .sort()
      .join(",");
    const self =
      "self" in judged && judged.self ? judge.valueKeyOf(judged.self) : "";
    return `${judged.k}:${anchor}:${self}:${bindings}`;
  }
  // C-47: the taint of a judgement is computed once per program and
  // memoised by its key, under the rule above. Re-entering a check in
  // progress answers "not tainted" for now (the answer comes from the other
  // parts of the outer check). "Tainted" is final at once unless a value
  // judged in progress was consulted (a failed part was found). "Not
  // tainted" that consulted only taint checks in progress is final for its
  // whole group when the group's root finishes not tainted; meanwhile it is
  // answered from `pending`.
  const taintMemo = new Map<string, boolean>();
  const taintIndex = new Map<Judged | string, number>();
  const pending = new Map<string, number>();
  const pendingOrder: string[] = [];
  function tainted(judged: Judged): boolean {
    judge.charge(1);
    const keyed = judge.settled(judge.flight, () => cycleKey(judged));
    const key = keyed.value;
    const memoKey = keyed.final && typeof key === "string" ? key : undefined;
    if (memoKey !== undefined) {
      const known = taintMemo.get(memoKey);
      if (known !== undefined) return known;
    }
    const at =
      taintIndex.get(key) ??
      (memoKey !== undefined ? pending.get(memoKey) : undefined);
    if (at !== undefined) {
      judge.hit(at, true);
      return false;
    }
    const index = judge.flight++;
    taintIndex.set(key, index);
    const pendingFrom = pendingOrder.length;
    let checked: Settled<boolean>;
    try {
      checked = judge.settled(index, () =>
        judge.deeper(() => taintedParts(judged)),
      );
    } catch (error) {
      for (const entry of pendingOrder.splice(pendingFrom))
        pending.delete(entry);
      throw error;
    } finally {
      taintIndex.delete(key);
      judge.flight--;
    }
    const { value: result, final } = checked;
    // The groups rooted here are finished: their members' "not tainted" is
    // final if this check is final and not tainted, and open again otherwise.
    let kept = pendingFrom;
    for (let i = pendingFrom; i < pendingOrder.length; i++) {
      const entry = pendingOrder[i]!;
      if (pending.get(entry)! < index) {
        pendingOrder[kept++] = entry;
        continue;
      }
      pending.delete(entry);
      if (final && !result) taintMemo.set(entry, false);
    }
    pendingOrder.length = kept;
    if (memoKey !== undefined) {
      if (final || (result && checked.lowValue >= index))
        taintMemo.set(memoKey, result);
      else if (!result && checked.lowValue >= index) {
        pending.set(memoKey, checked.low);
        pendingOrder.push(memoKey);
      }
    }
    return result;
  }
  function taintedParts(judged: Judged): boolean {
    switch (judged.k) {
      case "clean":
      case "checked":
      case "opaque":
        return false;
      case "failed":
        return true;
      case "object":
        return (
          input.memberSetTainted(judged.symbol) ||
          judge.typeParametersOf(judged.symbol).some((parameter) => {
            const symbol = judge.symbolAt(parameter.name);
            const value = symbol && judged.env.get(symbol);
            return !!value && tainted(value());
          })
        );
      case "literal":
        return judged.node.members.some((member) =>
          typeNodesOf(member).some((node) =>
            tainted(
              judge.type(node, {
                env: judged.env,
                self: judged.self,
                visiting: NONE,
              }),
            ),
          ),
        );
      case "function":
        return judged.decls.some((declaration) =>
          typeNodesOf(declaration).some((node) =>
            tainted(
              judge.type(node, {
                env: judged.env,
                self: judged.self,
                visiting: NONE,
              }),
            ),
          ),
        );
      case "objectLiteral":
        return judged.node.properties.some((property) =>
          tainted(judge.declaration(property, EMPTY, undefined)),
        );
      case "static":
        return (
          input.memberSetTainted(judged.symbol) || judge.seed(judged.symbol)
        );
      case "union":
        return judged.parts.some((part) => tainted(part));
      case "tuple":
        return [...judged.elements, judged.rest ?? CLEAN].some((element) =>
          tainted(element),
        );
    }
  }
  /** The declared type nodes of a member or signature. */
  function typeNodesOf(node: ts.Node, step?: () => void): ts.TypeNode[] {
    const nodes: ts.TypeNode[] = [];
    const add = (part: ts.TypeNode | undefined) => {
      if (part) nodes.push(part);
    };
    if (ts.isPropertySignature(node) || ts.isIndexSignatureDeclaration(node))
      add(node.type);
    if (ts.isFunctionLike(node)) {
      add(node.type);
      for (const parameter of node.parameters) {
        step?.();
        add(parameter.type);
      }
      for (const parameter of node.typeParameters ?? []) {
        step?.();
        add(parameter.constraint);
      }
    }
    return nodes;
  }
  return { idOf, relevant, cycleKey, tainted, typeNodesOf };
}
