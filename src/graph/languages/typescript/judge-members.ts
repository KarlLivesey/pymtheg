// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  type Judged,
  type Env,
  DENY_TYPE,
  DENY_ELEMENT,
  DENY_AWAIT,
  CLEAN,
  EMPTY,
  NONE,
  failed,
  LIBRARY_ITERABLES,
  LIBRARY_ENTRIES,
  PROMISES,
  FUNCTION_MEMBERS,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

/** Members, elements and awaited values of a judged value. */
export function createJudgeMembers(
  judge: JudgeScope,
): Pick<
  JudgeScope,
  "tupleElement" | "member" | "memberOf" | "elementOf" | "awaited"
> {
  const { checker, input } = judge;
  function tupleElement(tuple: Judged & { k: "tuple" }, index: number): Judged {
    return (
      tuple.elements[index] ??
      tuple.rest ??
      failed(`no element ${index} of the tuple`)
    );
  }
  function member(
    object: Judged,
    name: ts.Node,
    text: string,
    at: ts.Node,
    known?: ts.Symbol,
  ): Judged {
    if (object.k === "failed" || object.k === "clean") return object;
    const symbol = known ?? judge.symbolAt(name);
    return memberOf(object, symbol?.declarations ?? [], text, at);
  }
  /** The owner (class, interface or type literal) a member is declared in. */
  function ownerOf(declaration: ts.Node): ts.Symbol | undefined {
    const parent = declaration.parent;
    if (!parent) return undefined;
    if (
      (ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent)) &&
      parent.name
    )
      return judge.symbolAt(parent.name);
    return (parent as { symbol?: ts.Symbol }).symbol;
  }
  /** The environment of a base `owner` reached from `object` through heritage. */
  function envFor(
    object: Judged & { k: "object" },
    owner: ts.Symbol | undefined,
  ): Env | undefined {
    if (!owner) return undefined;
    if (owner === object.symbol) return object.env;
    const self = object.self ?? object;
    const seen = new Set<ts.Symbol>([object.symbol]);
    const queue: [ts.Symbol, Env][] = [[object.symbol, object.env]];
    while (queue.length) {
      const [symbol, env] = queue.shift()!;
      for (const declaration of symbol.declarations ?? []) {
        if (
          !ts.isClassLike(declaration) &&
          !ts.isInterfaceDeclaration(declaration)
        )
          continue;
        for (const clause of declaration.heritageClauses ?? [])
          for (const heritage of clause.types) {
            const base0 = judge.symbolAt(heritage.expression);
            if (!base0 || judge.seed(base0)) continue;
            const base = judge.resolved(base0);
            if (seen.has(base)) continue;
            seen.add(base);
            const baseEnv = judge.bind(
              judge.typeParametersOf(base),
              heritage.typeArguments,
              { env, self, visiting: NONE },
              EMPTY,
            );
            if (base === owner) return baseEnv;
            queue.push([base, baseEnv]);
          }
      }
    }
    return undefined;
  }
  function memberOf(
    object: Judged,
    declarations: readonly ts.Declaration[],
    name: string,
    at: ts.Node,
  ): Judged {
    switch (object.k) {
      case "failed":
      case "clean":
        return object;
      case "opaque":
        return judge.unhandled(DENY_TYPE, "type", `member of ${object.why}`);
      case "checked": {
        const property = checker.getPropertyOfType(object.type, name);
        return property
          ? judge.fromType(checker.getTypeOfSymbol(property))
          : failed(`no member ${name}`);
      }
      case "union": {
        const parts: Judged[] = [];
        for (const part of object.parts) {
          const own = declarations.filter((declaration) =>
            belongs(part, declaration),
          );
          if (
            part.k === "checked" ||
            part.k === "function" ||
            part.k === "opaque" ||
            part.k === "tuple"
          )
            parts.push(memberOf(part, own, name, at));
          else if (own.length) parts.push(memberOf(part, own, name, at));
        }
        return parts.length ? judge.join(parts) : failed(`no member ${name}`);
      }
      case "tuple":
        if (/^\d+$/.test(name)) return tupleElement(object, Number(name));
        return memberOf(
          judge.container("Array", () =>
            judge.join([...object.elements, object.rest ?? CLEAN]),
          ),
          declarations,
          name,
          at,
        );
      case "function":
        if (name === "call" || name === "apply" || name === "bind")
          return { ...object, relay: name };
        if (FUNCTION_MEMBERS.has(name)) return CLEAN;
        return declarations[0] && declarations.length === 1
          ? judge.declaration(declarations[0], EMPTY, undefined, at)
          : failed(`no member ${name}`);
      case "static": {
        if (name === "prototype")
          return { k: "object", symbol: object.symbol, env: EMPTY };
        if (!declarations.length) return failed(`no member ${name}`);
        return memberValue(declarations, EMPTY, object, at);
      }
      case "objectLiteral": {
        const own = declarations.filter(
          (declaration) => declaration.parent === object.node,
        );
        return own.length
          ? memberValue(own, EMPTY, object, at)
          : failed(`no member ${name} of the object literal`);
      }
      case "literal": {
        const own = declarations.filter(
          (declaration) => declaration.parent === object.node,
        );
        return own.length
          ? memberValue(own, object.env, object.self ?? object, at)
          : failed(`no member ${name} of the type literal`);
      }
      case "object": {
        if (!declarations.length)
          return failed(`no member ${name} of ${object.symbol.name}`);
        const owners = new Set(declarations.map(ownerOf));
        const own = owners.size === 1 && owners.has(object.symbol);
        // O1: through a member set that reaches a failed file, only members
        // declared directly in the receiver's own declarations stand.
        if (!own && input.memberSetTainted(object.symbol))
          return failed(
            `inherited member ${name} of ${object.symbol.name}, whose member set reaches the failed file`,
          );
        const owner = [...owners][0];
        const env = owners.size === 1 ? envFor(object, owner) : undefined;
        if (!env)
          return failed(
            `member ${name} of ${object.symbol.name} whose owner is not reached`,
          );
        return memberValue(declarations, env, object.self ?? object, at);
      }
    }
  }
  function belongs(part: Judged, declaration: ts.Declaration): boolean {
    switch (part.k) {
      case "object":
        return !!envFor(part, ownerOf(declaration));
      case "literal":
      case "objectLiteral":
        return declaration.parent === part.node;
      case "static":
        return ownerOf(declaration) === part.symbol;
      default:
        return false;
    }
  }
  function memberValue(
    declarations: readonly ts.Declaration[],
    env: Env,
    self: Judged,
    at: ts.Node,
  ): Judged {
    const functions = declarations.filter(
      (declaration) =>
        ts.isMethodDeclaration(declaration) ||
        ts.isMethodSignature(declaration) ||
        ts.isFunctionDeclaration(declaration),
    ) as ts.SignatureDeclaration[];
    if (functions.length && functions.length === declarations.length)
      return { k: "function", decls: functions, env, self };
    return declarations[0]
      ? judge.declaration(declarations[0], env, self, at)
      : failed("no member declaration");
  }

  // ---------------- iteration and await ----------------
  function elementOf(judged: Judged): Judged {
    switch (judged.k) {
      case "failed":
      case "clean":
        return judged;
      case "union":
        return judge.join(judged.parts.map(elementOf));
      case "tuple":
        return judge.join([...judged.elements, judged.rest ?? CLEAN]);
      case "checked": {
        const element = checker.getIndexTypeOfType(
          judged.type,
          ts.IndexKind.Number,
        );
        return element
          ? judge.fromType(element)
          : judge.unhandled(DENY_ELEMENT, "element", "checked type");
      }
      case "object": {
        const name = judged.symbol.name;
        const isLibrary = (judged.symbol.declarations ?? []).every(
          judge.library,
        );
        if (isLibrary && LIBRARY_ITERABLES.has(name))
          return judge.firstArgument(judged);
        if (isLibrary && LIBRARY_ENTRIES.has(name)) {
          const [key, value] = judge
            .typeParametersOf(judged.symbol)
            .map((parameter) => {
              const symbol = judge.symbolAt(parameter.name);
              return (symbol && judged.env.get(symbol)?.()) ?? CLEAN;
            });
          return { k: "tuple", elements: [key ?? CLEAN, value ?? CLEAN] };
        }
        if (isLibrary && name === "String") return CLEAN;
        return judge.unhandled(DENY_ELEMENT, "element", name);
      }
      default:
        return judge.unhandled(DENY_ELEMENT, "element", judged.k);
    }
  }
  function awaited(judged: Judged): Judged {
    switch (judged.k) {
      case "failed":
      case "clean":
        return judged;
      case "union":
        return judge.join(judged.parts.map(awaited));
      case "checked": {
        const value = checker.getAwaitedType(judged.type);
        return value
          ? judge.fromType(value)
          : judge.unhandled(DENY_AWAIT, "await", "checked type");
      }
      case "object": {
        const isLibrary = (judged.symbol.declarations ?? []).every(
          judge.library,
        );
        if (isLibrary && PROMISES.has(judged.symbol.name))
          return awaited(judge.firstArgument(judged));
        const declared = checker.getDeclaredTypeOfSymbol(judged.symbol);
        return checker.getPropertyOfType(declared, "then")
          ? judge.unhandled(DENY_AWAIT, "await", judged.symbol.name)
          : judged;
      }
      case "literal":
        return judged.node.members.some(
          (member) =>
            member.name &&
            ts.isIdentifier(member.name) &&
            member.name.text === "then",
        )
          ? judge.unhandled(DENY_AWAIT, "await", "a thenable type literal")
          : judged;
      case "opaque":
        return judge.unhandled(DENY_AWAIT, "await", judged.why);
      default:
        return judged;
    }
  }
  return { tupleElement, member, memberOf, elementOf, awaited };
}
