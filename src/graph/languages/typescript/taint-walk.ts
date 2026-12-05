// SPDX-License-Identifier: MIT
import ts from "typescript";
import { CheckerInstantiationLimit } from "./checker-bound.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual } from "./project.js";
import { bindingSpecifier } from "./symbols.js";
import {
  enterTaintRead,
  leaveTaintRead,
  type TaintRetry,
} from "./taint-retry.js";
import {
  aliasChain,
  aliasDeclared,
  DEPENDENCIES,
  symbolOfDeclaration,
  usesOwnerTypeParameters,
} from "./taint-dependencies.js";
import {
  BUDGET_REACHED,
  DirectCauses,
  EMPTY,
  exhaustedFor,
  memo,
  skipFor,
  STACK_LIMIT,
  taintStatistics,
  unanswered,
  UNKNOWN_CAUSE,
  unknownTaints,
  walkProgress,
  type Taint,
  type TaintInput,
} from "./taint-state.js";
import { moduleCauseReader } from "./taint-walk-modules.js";
import { causeAdder } from "./taint-walk-sets.js";
import { argumentsMatter, isTypeArgument } from "./taint-walk-types.js";

/** A destructured binding depends on the property it takes. */
const DESTRUCTURED = true;
/** A reference inside a type argument taints weakly. */
const WEAK_ARGUMENTS = true;
/** A call's arguments taint its result weakly, and only for a generic or overloaded callee. */
const CALL_ARGUMENTS = true;
/** Weak taint passes on only through a value itself, not through the object of a member access. */
const WEAK_THROUGH_VALUE_ONLY = true;
/** The parameters of a signature in a type taint weakly. */
const WEAK_SIGNATURE_PARAMETERS = true;
/** An unresolved name a failed file declares taints like a binding. */
const UNREAD_NAMES = true;
/** A function literal counts by its signature only, not its body. */
const SIGNATURE_ONLY = true;
/** An import type of a failed module is a seed. */
const IMPORT_TYPES = true;

export function computeTaint(
  input: TaintInput,
  step: () => void,
  grow: (edges: number) => void,
  retry: TaintRetry,
): Taint {
  const { program, checker, captured, invalid, failedNames } = input;
  const seeds = new Map<ts.Symbol, Set<string>>();
  const all = new Map<ts.Symbol, Set<string>>();
  const weak = new Map<ts.Symbol, Set<string>>();
  const add = causeAdder(step);
  const { moduleCauses, resolvedAlias, direct } = moduleCauseReader(input);
  try {
    return walk();
  } catch (error) {
    // A stack limit outside one declaration's parts (the seeds): the whole
    // walk is unknown, as at the budget.
    if (error !== BUDGET_REACHED && error !== STACK_LIMIT) throw error;
    walkProgress.lastStop = `${error === STACK_LIMIT ? "stack" : "budget"} in ${walkProgress.phase}`;
    // Unknown, not empty: the module turns every link of this program
    // that consults it into `taint-budget-exhausted` (taintExhausted),
    // except a link that binds a failed file directly, which keeps its
    // cause.
    if (!skipFor.has(checker)) taintStatistics.exhausted++;
    exhaustedFor.add(checker);
    const causes = new DirectCauses(direct);
    const unknown: Taint = { seeds: causes, all: causes, weak: new Map() };
    unknownTaints.add(unknown);
    memo.set(checker, unknown);
    return unknown;
  }
  function walk(): Taint {
    // program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
    const sources = program.getSourceFiles().filter((source) => {
      const path = fromVirtual(source.fileName);
      return path !== undefined && captured.has(path) && !invalid(path);
    });
    // ----- seeds -----
    const declarations: ts.Node[] = [];
    for (const source of sources) {
      // In source order without recursion: a deep expression (the compiler's
      // own stress tests) cannot exhaust the walk's stack (C-52).
      const pending: ts.Node[] = [source];
      while (pending.length) {
        const node = pending.pop()!;
        const children: ts.Node[] = [];
        ts.forEachChild(node, (child) => {
          children.push(child);
        });
        for (let i = children.length - 1; i >= 0; i--)
          pending.push(children[i]!);
        visitSeed(node);
      }
    }
    leaveTaintRead(retry);
    function visitSeed(node: ts.Node): void {
      try {
        if (enterTaintRead(retry, "seed", node)) throw STACK_LIMIT;
        readSeed(node);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        if (!(error === STACK_LIMIT || error instanceof RangeError))
          throw error;
        // A stack limit on this node: its binding (if it has one) is
        // unknown, and it is read again as a declaration, where a limit
        // makes only its own symbol unknown (C-52).
        let symbol: ts.Symbol | undefined;
        try {
          symbol =
            aliasDeclared(node, checker) ?? symbolOfDeclaration(node, checker);
        } catch (inner) {
          if (inner === STACK_LIMIT || inner instanceof RangeError)
            throw STACK_LIMIT;
          throw inner;
        }
        if (!symbol) throw STACK_LIMIT;
        add(seeds, symbol, [UNKNOWN_CAUSE]);
        add(all, symbol, [UNKNOWN_CAUSE]);
        declarations.push(node);
      }
    }
    function readSeed(node: ts.Node): void {
      {
        step();
        const symbol = aliasDeclared(node, checker);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          const causes = moduleCauses(
            bindingSpecifier(symbol),
            resolvedAlias(symbol),
          );
          if (causes.length) {
            add(seeds, symbol, causes);
            add(all, symbol, causes);
          }
        }
        // `const b = require("./bad")`, `module.exports = require("./bad")`,
        // `const m = await import("./bad")`.
        if (
          ts.isCallExpression(node) &&
          ((ts.isIdentifier(node.expression) &&
            node.expression.text === "require") ||
            isDynamicImportCallee(node.expression)) &&
          node.arguments.length >= 1
        ) {
          const causes = moduleCauses(node.arguments[0], false);
          let holder: ts.Node = node.parent;
          while (
            ts.isAwaitExpression(holder) ||
            ts.isParenthesizedExpression(holder)
          )
            holder = holder.parent;
          const target =
            holder &&
            (ts.isVariableDeclaration(holder) ||
              (ts.isBinaryExpression(holder) && holder.left !== node))
              ? symbolOfDeclaration(holder, checker)
              : undefined;
          if (causes.length && target) {
            add(seeds, target, causes);
            add(all, target, causes);
          }
        }
        if (
          Object.values(DEPENDENCIES).some(
            (parts) => parts(node, checker).length > 0,
          )
        )
          declarations.push(node);
        // JSDoc `@typedef`/`@callback` tags are declarations too.
        for (const doc of (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? [])
          for (const tag of doc.tags ?? [])
            if (
              (ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) &&
              tag.typeExpression
            )
              declarations.push(tag);
      }
    }

    // ----- closure -----
    walkProgress.phase = "references";
    /** A dependence of one declaration's symbol on another symbol's taint. */
    interface Edge {
      target: ts.Symbol;
      /** How the other symbol's strong taint reaches the target. */
      fromAll: "strong" | "weak";
      /** Whether its weak taint reaches the target. */
      fromWeak: boolean;
    }
    const dependents = new Map<ts.Symbol, Edge[]>();
    const depend = (on: ts.Symbol, edge: Edge) => {
      // A member of an instantiated generic type depends through its
      // declaration's own symbol.
      const keys = new Set<ts.Symbol>([on]);
      for (const declaration of on.declarations ?? []) {
        const declared = (declaration as { symbol?: ts.Symbol }).symbol;
        if (declared) keys.add(declared);
      }
      for (const key of keys) {
        const edges = dependents.get(key);
        if (edges) edges.push(edge);
        else dependents.set(key, [edge]);
      }
    };
    /**
     * Records what a part of a declaration refers to (aliases followed):
     * strong when a reference decides what the declaration is, weak when it
     * sits in a type argument; a name no declaration answers that a failed
     * file declares taints the target directly.
     */
    const reference = (target: ts.Symbol, part: ts.Node) => {
      const visit = (node: ts.Node, inArgument: boolean): void => {
        step();
        if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
          let symbol: ts.Symbol | undefined;
          try {
            symbol = checker.getSymbolAtLocation(node);
          } catch (error) {
            symbol = unanswered(error);
          }
          // The object of a member access gives the member's value only its
          // strong taint (which members exist); its type arguments do not
          // reach a member whose own type does not depend on them.
          const parent = node.parent;
          const object =
            WEAK_THROUGH_VALUE_ONLY &&
            node !== part &&
            ts.isPropertyAccessExpression(parent) &&
            parent.expression === node &&
            !usesOwnerTypeParameters(
              checker,
              checker.getSymbolAtLocation(parent.name),
            );
          // An unresolved name (in a type, the compiler's "unknown" symbol).
          const resolved =
            symbol &&
            (symbol.declarations?.length ||
              symbol.flags & ts.SymbolFlags.Alias);
          if (symbol && resolved)
            for (const step of aliasChain(checker, symbol))
              depend(step, {
                target,
                fromAll: inArgument ? "weak" : "strong",
                fromWeak: !object,
              });
          else if (UNREAD_NAMES && ts.isIdentifier(node)) {
            const files = failedNames.get(node.text);
            if (files?.length) add(inArgument ? weak : all, target, files);
          }
        }
        // `x as T`, `<T>x`: the asserted type replaces the expression's.
        if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
          visit(node.type, inArgument);
          return;
        }
        // A function literal's type is its signature: its parameters'
        // annotations (or defaults) and its return type (or what it returns),
        // never what its body mentions.
        if (
          SIGNATURE_ONLY &&
          (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
        ) {
          for (const parameter of node.parameters) {
            if (parameter.type) visit(parameter.type, true);
            else if (parameter.initializer) visit(parameter.initializer, true);
          }
          if (node.type) visit(node.type, inArgument);
          else
            for (const returned of DEPENDENCIES.inferredReturn!(node, checker))
              visit(returned, inArgument);
          return;
        }
        // `import("./bad")`, `typeof import("./bad")`, `import("./bad").X`.
        if (
          IMPORT_TYPES &&
          ts.isImportTypeNode(node) &&
          ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteralLike(node.argument.literal)
        ) {
          const causes = moduleCauses(node.argument.literal, false);
          if (causes.length) add(inArgument ? weak : all, target, causes);
        }
        if (
          CALL_ARGUMENTS &&
          (ts.isCallExpression(node) || ts.isNewExpression(node))
        ) {
          // The callee decides the result; its arguments only through
          // inferred type arguments (weak), and only when they can.
          visit(node.expression, inArgument);
          for (const typeArgument of node.typeArguments ?? [])
            visit(typeArgument, true);
          if (argumentsMatter(node, checker))
            for (const argument of node.arguments ?? []) visit(argument, true);
          return;
        }
        // The parameters of a signature in a type (a function, constructor or
        // method type) decide only what it accepts: weak, through inference.
        const signatureParameter =
          WEAK_SIGNATURE_PARAMETERS &&
          ts.isParameter(node) &&
          (ts.isFunctionTypeNode(node.parent) ||
            ts.isConstructorTypeNode(node.parent) ||
            ts.isCallSignatureDeclaration(node.parent) ||
            ts.isConstructSignatureDeclaration(node.parent) ||
            ts.isMethodSignature(node.parent));
        ts.forEachChild(node, (child) =>
          visit(
            child,
            inArgument ||
              signatureParameter ||
              (WEAK_ARGUMENTS && isTypeArgument(child, checker)),
          ),
        );
      };
      visit(part, false);
    };
    for (const node of declarations) {
      let symbol: ts.Symbol | undefined;
      try {
        if (enterTaintRead(retry, "declaration-symbol", node))
          throw STACK_LIMIT;
        symbol = symbolOfDeclaration(node, checker);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        // No symbol to mark: the walk is unknown, as before.
        if (error === STACK_LIMIT || error instanceof RangeError)
          throw STACK_LIMIT;
        throw error;
      }
      if (!symbol) continue;
      try {
        if (enterTaintRead(retry, "declaration", node)) throw STACK_LIMIT;
        readDeclaration(node, symbol);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        // The compiler (or this walk's own recursion) ran out of stack on
        // one of its parts: this declaration's dependence is unknown, and
        // only what depends on it (C-52).
        if (!(error === STACK_LIMIT || error instanceof RangeError))
          throw error;
        add(all, symbol, [UNKNOWN_CAUSE]);
        continue;
      }
    }
    leaveTaintRead(retry);
    function readDeclaration(node: ts.Node, symbol: ts.Symbol): void {
      const binding = ts.isBindingElement(node);
      for (const parts of Object.values(DEPENDENCIES))
        for (const part of parts(node, checker)) {
          // Sibling bindings can read the same initializer. Its references
          // are determined by its syntax and checker, so share its stop.
          if (binding && enterTaintRead(retry, "binding-input", part)) {
            add(all, symbol, [UNKNOWN_CAUSE]);
            continue;
          }
          reference(symbol, part);
          if (binding) enterTaintRead(retry, "declaration", node);
        }
      // `const { job } = tree`: the destructured property's own taint.
      if (DESTRUCTURED && binding && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (!ts.isIdentifier(key)) return;
        // Each binding asks for the same pattern type. A stop there is shared,
        // while a stop reading one property is specific to that binding.
        if (enterTaintRead(retry, "destructuring-type", node.parent))
          throw STACK_LIMIT;
        const type = checker.getTypeAtLocation(node.parent);
        if (enterTaintRead(retry, "destructuring-property", node))
          throw STACK_LIMIT;
        const property = checker.getPropertyOfType(type, key.text);
        if (property)
          depend(property, {
            target: symbol,
            fromAll: "strong",
            fromWeak: true,
          });
      }
    }
    walkProgress.lastDeclarations = declarations.length;
    walkProgress.lastEdges = [...dependents.values()].reduce(
      (n, list) => n + list.length,
      0,
    );
    grow(walkProgress.lastEdges);
    walkProgress.phase = "fixpoint";
    // Nothing reaches a failed file (no binding, import type or global name).
    if (!all.size && !weak.size) {
      memo.set(checker, EMPTY);
      return EMPTY;
    }
    // A worklist to the true fixpoint: taint only grows, over finitely many
    // symbols and causes, so it ends; there is no pass limit.
    const queue = [...new Set([...all.keys(), ...weak.keys()])];
    while (queue.length) {
      const changed = queue.pop()!;
      for (const edge of dependents.get(changed) ?? []) {
        step();
        let grew = false;
        const strong = all.get(changed);
        if (strong?.size)
          grew =
            add(edge.fromAll === "strong" ? all : weak, edge.target, strong) ||
            grew;
        const weakCauses = weak.get(changed);
        if (edge.fromWeak && weakCauses?.size)
          grew = add(weak, edge.target, weakCauses) || grew;
        if (grew) queue.push(edge.target);
      }
    }
    const taint = { seeds, all, weak };
    memo.set(checker, taint);
    return taint;
  }
}
