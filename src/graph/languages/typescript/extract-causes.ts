// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDeferredImportCallee } from "./import-syntax.js";
import {
  aliasChain,
  causesOfSymbol,
  usesOwnerTypeParameters,
  taintOf,
  type Taint,
} from "./taint.js";
import {
  createJudge,
  JUDGE_BOUND_REASON,
  JudgeLimit,
  type Judge,
  type Judged,
} from "./judge.js";
import { bindingSpecifier } from "./symbols.js";
import {
  CAPTURED,
  type Causes,
  causesOf,
  type Extraction,
  type ExtractionState,
  isLimit,
  type Targets,
} from "./extract-context.js";

/** One structural judgement per program (its checker), shared by its files. */
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const judges = new WeakMap<ts.TypeChecker, Judge>();
/** A binding's reason when its module is a captured file the compiler did not type. */
export const KIND_REASON = {
  module: "untyped-require",
  script: "not-a-module",
  invalid: "invalid-code",
  unavailable: "target-unavailable",
} as const;
/** A global a failed file augments counts as a member set it changes. */
export const GLOBAL_AUGMENTATION = true;
/** Causes and the dependence that justifies them. */
export interface Dependence {
  causes: Causes;
  via: string;
  /** Only through type arguments: members are found the same way. */
  weak?: boolean;
}

/** Which failed files a usage depends on, and why (taint.ts). */
export function failedFileCauses(state: ExtractionState) {
  const ex = state as Extraction;
  const { captured, checker, context, file, globals, program } = state;

  // ----- failed (invalid) files: nothing in them is a target -----
  const unknownCauses = context.failedFileSummary.length
    ? (context.failedFileSummary as Causes)
    : undefined;
  const currentTaint = (): Taint =>
    taintOf(
      {
        program,
        checker,
        captured,
        resolveModule: (specifier) => ex.specifierResolution(specifier).path,
        invalid: (at) => context.moduleKind(at) === "invalid",
        failedNames: context.failedNames,
      },
      context.anyFailed,
    );
  /**
   * The structural rule, for a member reached through a receiver (P-E,
   * default-deny; judge.ts): when any name in the receiver is tainted, the
   * receiver's type is derived by explicit cases only, and a receiver that
   * is FAILED fails the member. Then the member set (O1): a receiver whose
   * class or interface reaches a failed file through heritage, a merge or a
   * global augmentation keeps only a member declared directly in one of its
   * own declarations; any other answer, or none, fails.
   */
  function structural(
    taint: Taint,
    receiver: ts.Expression,
    result: Targets,
  ): Dependence | undefined {
    const through =
      receiverCauses(taint, receiver) ??
      namesInReceiver(taint, receiver) ??
      reachedFrom(taint, receiver);
    if (through) {
      let judged: Judged | undefined;
      try {
        judged = judgeOf(taint).expression(receiver);
      } catch (error) {
        // C-47: a judgement stopped at its bound, or by a stack overflow, is
        // not an answer: the receiver is failed with the bound as the reason.
        if (error instanceof JudgeLimit)
          judged = { k: "failed", why: error.message };
        else if (isLimit(error))
          judged = { k: "failed", why: new JudgeLimit("depth").message };
        else throw error;
      }
      if (judged?.k === "failed")
        return { causes: through.causes, via: `${through.via}; ${judged.why}` };
    }
    const membership: string[] = [];
    let owner = "";
    try {
      const type = checker.getTypeAtLocation(receiver);
      for (const part of type.isUnionOrIntersection() ? type.types : [type]) {
        const symbol = part.getSymbol();
        if (!symbol) continue;
        const causes = memberSetCauses(taint, symbol);
        if (causes.length) {
          membership.push(...causes);
          owner ||= symbol.name;
        }
      }
    } catch (error) {
      // C-47: an overflow is not "no failed member set": it is unknown.
      if (!(error instanceof JudgeLimit) && !isLimit(error)) throw error;
      return unknownDependence("the receiver's member set");
    }
    const files = causesOf(membership);
    if (!files) return undefined;
    if (
      result.targets.length &&
      !result.reason &&
      ownMembers(result.declarations ?? [], receiver)
    )
      return undefined;
    return {
      causes: files,
      via: result.targets.length
        ? `inherited or merged member of ${owner}, whose member set reaches the failed file`
        : `member of ${owner}, whose member set reaches the failed file`,
    };
  }
  /** The failed files a class's or interface's member set reaches. */
  function memberSetCauses(taint: Taint, symbol: ts.Symbol): string[] {
    return [
      ...causesOfSymbol(taint.all, symbol),
      // A global interface or namespace a failed file augments.
      ...(GLOBAL_AUGMENTATION && isGlobal(symbol)
        ? (context.failedNames.get(symbol.name) ?? [])
        : []),
    ];
  }
  /** Any name in the receiver, at any depth, that is tainted. */
  function namesInReceiver(
    taint: Taint,
    receiver: ts.Expression,
  ): Dependence | undefined {
    let found: Dependence | undefined;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const causes: string[] = [];
        if (
          !symbol ||
          (!symbol.declarations?.length &&
            !(symbol.flags & ts.SymbolFlags.Alias))
        )
          causes.push(...(context.failedNames.get(node.text) ?? []));
        else
          for (const step of aliasChain(checker, symbol))
            causes.push(
              ...(taint.seeds.get(step) ?? []),
              ...causesOfSymbol(taint.all, step),
              ...causesOfSymbol(taint.weak, step),
            );
        const files = causesOf(causes);
        if (files)
          found = { causes: files, via: `name ${node.text} in the receiver` };
        return;
      }
      ts.forEachChild(node, visit);
    };
    try {
      visit(receiver);
    } catch (error) {
      // C-47: an overflow is not "no tainted name": it is unknown, so the
      // receiver is judged (and fails at the bound if the judgement does).
      if (!(error instanceof JudgeLimit) && !isLimit(error)) throw error;
      return unknownDependence("whether a name in the receiver is tainted");
    }
    return found;
  }
  /** The gate at any depth: the failed files the receiver reaches through its names. */
  function reachedFrom(
    taint: Taint,
    receiver: ts.Expression,
  ): Dependence | undefined {
    if (!taint.all.size && !taint.seeds.size) return undefined;
    let files: string[];
    try {
      files = judgeOf(taint).reaches(receiver);
    } catch (error) {
      // C-47: an overflow is not "does not reach": the dependence is unknown.
      if (!(error instanceof JudgeLimit) && !isLimit(error)) throw error;
      return unknownDependence("the receiver's dependence on the failed files");
    }
    const causes = causesOf(files);
    return causes && { causes, via: "the receiver depends on the failed file" };
  }
  /** C-52: report a bounded sample when the failed-file dependence is unknown. */
  function unknownDependence(what: string): Dependence | undefined {
    return (
      unknownCauses && {
        causes: unknownCauses,
        via: `${what} is unknown: ${JUDGE_BOUND_REASON}`,
      }
    );
  }
  function judgeOf(taint: Taint): Judge {
    const known = judges.get(checker);
    if (known) return known;
    const judge = createJudge({
      checker,
      program,
      taint,
      failedNames: context.failedNames,
      failedModule: (specifier) => {
        if (!ts.isStringLiteralLike(specifier)) return undefined;
        const module = ex.specifierResolution(specifier).path;
        return module && context.moduleKind(module) === "invalid"
          ? module
          : undefined;
      },
      memberSetTainted: (symbol) => memberSetCauses(taint, symbol).length > 0,
    });
    judges.set(checker, judge);
    return judge;
  }
  /** A global interface or namespace (lib, a script, or `declare global`). */
  function isGlobal(symbol: ts.Symbol): boolean {
    if (!(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Module)))
      return false;
    return (symbol.declarations ?? []).some((declaration) => {
      const source = declaration.getSourceFile() as ts.SourceFile & {
        externalModuleIndicator?: unknown;
      };
      return (
        !source.externalModuleIndicator ||
        !!ts.findAncestor(
          declaration,
          (node) =>
            ts.isModuleDeclaration(node) &&
            (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0,
        )
      );
    });
  }
  /** Causes when a name's binding (its alias chain) resolves into a failed file. */
  function namedCauses(
    taint: Taint,
    symbol: ts.Symbol,
  ): Dependence | undefined {
    if (!taint.all.size) return undefined;
    const causes: string[] = [];
    // Only bindings that resolve into a failed file (seeds, reached
    // through re-exports and `export =` by the alias chain): a binding of a
    // valid declaration whose type depends on a failed file names that
    // declaration correctly.
    for (const step of aliasChain(checker, symbol))
      causes.push(...(taint.seeds.get(step) ?? []));
    const found = causesOf(causes);
    return found && { causes: found, via: `binding ${symbol.name}` };
  }
  /**
   * Whether a call's result type can depend on its arguments: the callee is
   * generic or overloaded. A non-generic single signature gives the same
   * result whatever the arguments.
   */
  function resultDependsOnArguments(
    call: ts.CallExpression | ts.NewExpression,
  ): boolean {
    const type = checker.getTypeAtLocation(call.expression);
    const signatures = ts.isNewExpression(call)
      ? type.getConstructSignatures()
      : type.getCallSignatures();
    return (
      signatures.length > 1 ||
      signatures.some((signature) => !!signature.typeParameters?.length)
    );
  }
  /** Causes from the names in a call's arguments, with the first one as the justification. */
  function argumentCauses(
    taint: Taint,
    call: ts.CallExpression | ts.NewExpression,
    why: string,
  ): Dependence | undefined {
    const causes: string[] = [];
    let via: string | undefined;
    let strong = false;
    const names = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol)
          for (const step of aliasChain(checker, symbol)) {
            const strongCauses = causesOfSymbol(taint.all, step);
            const weakCauses = causesOfSymbol(taint.weak, step);
            if (strongCauses.length) strong = true;
            if (strongCauses.length || weakCauses.length) {
              causes.push(...strongCauses, ...weakCauses);
              via ??= `argument ${node.text} of ${why} ${call.expression.getText(file)}`;
            }
          }
      }
      ts.forEachChild(node, names);
    };
    for (const argument of call.arguments ?? []) names(argument);
    const found = causesOf(causes);
    return found && { causes: found, via: via!, weak: !strong };
  }
  /**
   * Causes of whatever a receiver depends on: the names along its chain, the
   * arguments of a call in it whose result can depend on them (a generic or
   * overloaded callee), and its type.
   */
  function receiverCauses(
    taint: Taint,
    receiver: ts.Expression,
  ): Dependence | undefined {
    const causes: string[] = [];
    const weakCauses: string[] = [];
    let via: string | undefined;
    let weakVia: string | undefined;
    // Weak taint counts only for the receiver's own value (its name, or the
    // callee producing it), not for receivers further in.
    let outer = true;
    const symbolCauses = (symbol: ts.Symbol | undefined, label: string) => {
      if (symbol)
        for (const step of aliasChain(checker, symbol)) {
          const found = causesOfSymbol(taint.all, step);
          if (found.length) {
            causes.push(...found);
            via ??= `${label} ${symbol.name}`;
          }
          const weakFound = outer ? causesOfSymbol(taint.weak, step) : [];
          if (weakFound.length) {
            weakCauses.push(...weakFound);
            weakVia ??= `${label} ${symbol.name} (type argument)`;
          }
        }
    };
    try {
      for (let node: ts.Node | undefined = receiver; node; ) {
        if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
          const symbol = checker.getSymbolAtLocation(node);
          symbolCauses(symbol, "receiver");
          // A name no declaration answers that a failed file declares (in a
          // type, the compiler answers with its "unknown" symbol).
          if (
            (!symbol ||
              (!symbol.declarations?.length &&
                !(symbol.flags & ts.SymbolFlags.Alias))) &&
            ts.isIdentifier(node)
          ) {
            const declared = context.failedNames.get(node.text) ?? [];
            if (declared.length) {
              causes.push(...declared);
              via ??= `name ${node.text} declared in the failed file`;
            }
          }
          node = undefined;
        } else if (
          ts.isAsExpression(node) ||
          ts.isTypeAssertionExpression(node)
        ) {
          // The asserted type replaces the expression's: its names decide.
          const names = (part: ts.Node): void => {
            if (ts.isIdentifier(part))
              symbolCauses(checker.getSymbolAtLocation(part), "asserted type");
            ts.forEachChild(part, names);
          };
          names(node.type);
          node = undefined;
        } else if (ts.isPropertyAccessExpression(node)) {
          const member = checker.getSymbolAtLocation(node.name);
          symbolCauses(member, "receiver");
          // The object's type arguments reach the member's value only when
          // its declared type refers to its owner's type parameters.
          if (!usesOwnerTypeParameters(checker, member)) outer = false;
          node = node.expression;
        } else if (ts.isQualifiedName(node)) {
          symbolCauses(checker.getSymbolAtLocation(node.right), "receiver");
          outer = false;
          node = node.left;
        } else if (
          ts.isElementAccessExpression(node) ||
          ts.isCallExpression(node) ||
          ts.isNewExpression(node) ||
          ts.isParenthesizedExpression(node) ||
          ts.isNonNullExpression(node) ||
          ts.isSatisfiesExpression(node) ||
          ts.isAwaitExpression(node)
        ) {
          if (
            (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
            !(
              ts.isCallExpression(node) &&
              isDeferredImportCallee(node.expression)
            )
          ) {
            symbolCauses(
              checker.getSymbolAtLocation(node.expression),
              "callee",
            );
            // Only a generic or overloaded callee's result can depend on
            // the arguments (and only the outermost call's result is the
            // receiver's value).
            if (outer && resultDependsOnArguments(node)) {
              const argument = argumentCauses(
                taint,
                node,
                "generic or overloaded",
              );
              if (argument?.weak) {
                weakCauses.push(...argument.causes);
                weakVia ??= argument.via;
              } else if (argument) {
                causes.push(...argument.causes);
                via ??= argument.via;
              }
            }
          }
          node = node.expression;
        } else node = undefined;
      }
      const type = checker.getTypeAtLocation(receiver);
      for (const part of type.isUnionOrIntersection() ? type.types : [type]) {
        symbolCauses(part.getSymbol(), "type");
        symbolCauses(part.aliasSymbol, "type");
      }
    } catch (error) {
      // C-47: an overflow is not "no cause": the causes are unknown.
      if (!(error instanceof JudgeLimit) && !isLimit(error)) throw error;
      return unknownDependence("the receiver's causes");
    }
    const found = causesOf(causes);
    if (found) return { causes: found, via: via! };
    const weakFound = causesOf(weakCauses);
    return weakFound && { causes: weakFound, via: weakVia!, weak: true };
  }
  /**
   * Whether every target is declared directly in the receiver type's own
   * declarations: one object type (not a union or intersection), the target
   * a member of one of its declarations. An inherited or merged member, or
   * one found in another part, is not.
   */
  function ownMembers(
    declarations: readonly ts.Node[],
    receiver: ts.Expression,
  ): boolean {
    if (!declarations.length) return false;
    const type = checker.getTypeAtLocation(receiver);
    if (type.isUnionOrIntersection()) return false;
    const owners = new Set<ts.Node>(type.getSymbol()?.declarations ?? []);
    return declarations.every(
      (declaration) => !!declaration.parent && owners.has(declaration.parent),
    );
  }
  /** The module reason of a member's receiver root, if that root is an unresolved binding. */
  function receiverReason(receiver: ts.Expression): string | undefined {
    const root = ex.rootOf(receiver);
    const symbol = root && ex.symbolOf(root);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? bindingReason(symbol)
      : undefined;
  }
  function bindingReason(symbol: ts.Symbol): string | undefined {
    const specifier = bindingSpecifier(symbol);
    const reason = specifier && bindingModuleReason(specifier);
    if (reason || !globals.hasInstalledTypes) return reason;
    for (const step of aliasChain(checker, symbol).slice(1)) {
      const reexport = bindingSpecifier(step);
      const missing = reexport && bindingModuleReason(reexport);
      if (
        missing === "workspace-entry-unavailable" ||
        missing === "workspace-build-output-missing"
      )
        return missing;
    }
    return undefined;
  }
  /** A binding's reason from its module: a captured file the compiler did not type. */
  function bindingModuleReason(specifier: ts.Expression): string | undefined {
    const reason = ex.moduleReason(specifier);
    if (reason !== CAPTURED) return reason;
    const file = ex.specifierResolution(
      specifier as ts.StringLiteralLike,
    ).path!;
    return KIND_REASON[context.moduleKind(file)];
  }
  return {
    unknownCauses,
    currentTaint,
    structural,
    judgeOf,
    namedCauses,
    argumentCauses,
    receiverReason,
    bindingReason,
    bindingModuleReason,
  };
}
