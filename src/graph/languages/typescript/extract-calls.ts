// SPDX-License-Identifier: MIT
import ts from "typescript";
import type { Json } from "../../types.js";
import { JUDGE_BOUND_REASON, JudgeLimit } from "./judge.js";
import { NAMES } from "./rename.js";
import { anchorOf, keyOf, returnedFunction, unwrap } from "./symbols.js";
import { constantFunction } from "./symbols-syntax.js";
import {
  type Causes,
  causesOf,
  type Extraction,
  type ExtractionState,
  insideWith,
  invalid,
  isEntityChain,
  isLimit,
  LIMIT,
  type Lookup,
  type Targets,
} from "./extract-context.js";

/** O2 for call links: overloads whose parameter types depend on a failed file (mutation switch). */
export const FAILED_PARAMETER_OVERLOADS = true;

/** Call and binding links, with the overload a call selects. */
export function callLinks(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    checker,
    context,
    file,
    freshExportNames,
    globals,
    importer,
    incompleteConfig,
    path,
  } = state;

  function callLink(
    owner: string,
    callee: ts.Expression,
    extra: { [key: string]: Json } = {},
    call?: ts.CallExpression | ts.NewExpression,
  ): void {
    const expression = unwrap(callee);
    // Emitters use (0, module.member)() to call the property value without
    // passing the module as `this`. The right-hand lookup still selects that
    // property. Keep the original call and source span for both decisions.
    const detached =
      call &&
      ts.isCallExpression(call) &&
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      ts.isNumericLiteral(expression.left) &&
      expression.left.text === "0" &&
      ts.isPropertyAccessExpression(expression.right)
        ? expression.right
        : undefined;
    const { at, symbol } = ex.calleeTarget(callee, detached ?? expression);
    const name = isEntityChain(expression)
      ? expression.getText(file)
      : ts.isPropertyAccessExpression(expression)
        ? `(expression).${expression.name.text}`
        : "(expression)";
    // The literal itself is the callable. The checker's contextual type
    // or a type assertion on the expression cannot replace its identity.
    const literal =
      !ex.limited &&
      call &&
      ts.isCallExpression(call) &&
      (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) &&
      anchorOf(expression) === expression;
    let found: Targets = literal
      ? { targets: [{ file: path, key: keyOf(expression) }] }
      : ex.targetsOf(
          { ...symbol, at, construct: extra.construct === true },
          "call",
        );
    // A destructured binding called: its member when that resolves.
    const member =
      !literal && ts.isIdentifier(expression)
        ? ex.destructuredMember(expression, symbol.symbol)
        : undefined;
    if (member) {
      const through = ex.targetsOf(
        { ...member, at, construct: extra.construct === true },
        "call",
      );
      if (
        !through.reason &&
        through.targets.length + (through.libraryFacts?.length ?? 0)
      )
        found = through;
    }
    if (
      !ex.limited &&
      !incompleteConfig &&
      !context.anyFailed &&
      call &&
      ts.isCallExpression(call) &&
      ts.isCallExpression(expression) &&
      found.reason === "no-symbol" &&
      !found.targets.length
    ) {
      const target = returnedFunctionTarget(expression);
      if (target) found = target;
    }
    // The callee decides a call; its arguments only pick between distinct
    // overload targets. With two or more, a tainted argument fails the link.
    if (
      call &&
      found.targets.length + (found.libraryFacts?.length ?? 0) > 1 &&
      !found.reason
    ) {
      const taint = ex.currentTaint();
      const argument = ex.argumentCauses(taint, call, "overloaded");
      if (argument) found = invalid(argument.causes, argument.via);
      else if (FAILED_PARAMETER_OVERLOADS && taint.all.size) {
        // O2: an overload whose parameter types depend on a failed file
        // accepts anything there (the error type): selection is untrustworthy.
        const signatures = (found.declarations ?? []).filter(
          (declaration): declaration is ts.SignatureDeclaration =>
            ts.isFunctionLike(declaration) &&
            !(declaration as { body?: ts.Node }).body,
        );
        const judge = ex.judgeOf(taint);
        let unknown = false;
        let files: Causes | undefined;
        try {
          files = causesOf(
            signatures.flatMap((signature) =>
              judge.signatureDependsOnFailed(signature),
            ),
          );
        } catch (error) {
          // C-47: an overflow is not "depends on none": the dependence is unknown.
          if (!(error instanceof JudgeLimit) && !isLimit(error)) throw error;
          files = ex.unknownCauses;
          unknown = true;
        }
        if (files)
          found = invalid(
            files,
            unknown
              ? `overloaded callee whose parameter types' dependence on the failed files is unknown: ${JUDGE_BOUND_REASON}`
              : "overloaded callee whose parameter types depend on the failed file",
          );
      }
    }
    // A member merged from several declarations (interface merging, module
    // augmentation) of one receiver type: the checker's selected signature
    // names the declaration the call binds. A union or intersection receiver
    // is dispatch or a synthesized member, never narrowed.
    if (
      call &&
      !found.reason &&
      found.targets.length + (found.libraryFacts?.length ?? 0) > 1
    ) {
      const selected = selectedMergedDeclaration(symbol, call);
      if (selected) {
        const narrowed = ex.targetsOf(
          { ...symbol, at, construct: extra.construct === true, selected },
          "call",
        );
        if (
          !narrowed.reason &&
          narrowed.targets.length + (narrowed.libraryFacts?.length ?? 0) === 1
        )
          found = narrowed;
      }
    }
    ex.link(owner, "calls", name, detached ? callee : at, found, extra);
  }

  function returnedFunctionTarget(
    call: ts.CallExpression,
  ): Targets | undefined {
    if (insideWith(call) || ts.isOptionalChain(call)) return undefined;
    const callee = unwrap(call.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      if (!ts.isIdentifier(callee.expression)) return undefined;
      const receiver = ex.symbolOf(callee.expression);
      if (
        !receiver ||
        receiver === LIMIT ||
        !(receiver.flags & ts.SymbolFlags.Alias)
      )
        return undefined;
      const declarations = checker.getAliasedSymbol(receiver).declarations;
      if (declarations?.length !== 1 || !ts.isSourceFile(declarations[0]!))
        return undefined;
    } else if (!ts.isIdentifier(callee)) return undefined;
    const { at, symbol } = ex.calleeTarget(call.expression, callee);
    const checked = ex.targetsOf({ ...symbol, at }, "call");
    if (
      checked.reason ||
      checked.targets.length !== 1 ||
      checked.libraryFacts?.length ||
      checked.unbuiltEntry ||
      checked.declarations?.length !== 1
    )
      return undefined;
    const declaration = checked.declarations[0]!;
    const result =
      returnedFunction(declaration) ??
      (call.arguments.length === 0
        ? omittedArgumentResult(declaration)
        : undefined);
    const target = checked.targets[0]!;
    if (!result || anchorOf(result) !== result) return undefined;
    return {
      ...checked,
      targets: [{ file: target.file, key: keyOf(result) }],
    };
  }

  /** In `x => x ? ... : fn`, an omitted plain parameter is undefined.
   * Only name an immutable function in the factory's own module. */
  function omittedArgumentResult(declaration: ts.Node) {
    const source = declaration.getSourceFile();
    if (!ts.isExternalModule(source)) return undefined;
    const moduleFunction = (node: ts.Node) =>
      ts.isVariableDeclaration(node) &&
      ts.isVariableStatement(node.parent.parent) &&
      node.parent.parent.parent === source &&
      constantFunction(node);
    const factory = moduleFunction(declaration);
    if (
      !factory ||
      !ts.isArrowFunction(factory) ||
      factory.parameters.length !== 1 ||
      ts.isBlock(factory.body)
    )
      return undefined;
    const parameter = factory.parameters[0]!;
    if (
      parameter.initializer ||
      parameter.dotDotDotToken ||
      !ts.isIdentifier(parameter.name)
    )
      return undefined;
    const body = unwrap(factory.body);
    if (!ts.isConditionalExpression(body)) return undefined;
    const condition = unwrap(body.condition);
    if (!ts.isIdentifier(condition) || condition.text !== parameter.name.text)
      return undefined;
    const fallback = unwrap(body.whenFalse);
    if (!ts.isIdentifier(fallback)) return undefined;
    const declarations = ex.symbolOf(fallback)?.declarations;
    const result = declarations?.[0];
    return declarations?.length === 1 && result && moduleFunction(result)
      ? result
      : undefined;
  }

  function selectedMergedDeclaration(
    found: Lookup,
    call: ts.CallExpression | ts.NewExpression,
  ): ts.Declaration | undefined {
    const symbol = found.symbol;
    if (
      !symbol ||
      symbol === LIMIT ||
      symbol.flags & ts.SymbolFlags.Alias ||
      !found.receiver ||
      found.name === undefined ||
      (symbol.declarations?.length ?? 0) < 2
    )
      return undefined;
    const declaration = checker.getResolvedSignature(call)?.declaration;
    if (
      !declaration ||
      ts.isJSDocSignature(declaration) ||
      !symbol.declarations!.includes(declaration)
    )
      return undefined;
    // A same-package augmentation of an original declaration shares the
    // original's identity (preferOriginalDeclarations); never narrow to it.
    if (
      globals.hasInstalledTypes &&
      !importer
        .preferOriginalDeclarations([...symbol.declarations!], checker)
        .includes(declaration)
    )
      return undefined;
    const type = checker.getApparentType(
      checker.getNonNullableType(checker.getTypeAtLocation(found.receiver)),
    );
    if (type.isUnionOrIntersection()) return undefined;
    if (checker.getPropertyOfType(type, found.name) !== symbol)
      return undefined;
    // The selection proves the declaration only when no declaration from
    // another body (another interface, augmentation or library) could also
    // accept these arguments; otherwise it is declaration order.
    const others = symbol.declarations!.filter(
      (other) => other.parent !== declaration.parent,
    );
    return others.some((other) => mayAccept(other, call))
      ? undefined
      : declaration;
  }
  /** Whether a declaration's signature could accept the call's arguments. */
  function mayAccept(
    declaration: ts.Declaration,
    call: ts.CallExpression | ts.NewExpression,
  ): boolean {
    if (!ts.isFunctionLike(declaration) || declaration.typeParameters?.length)
      return true;
    const signature = checker.getSignatureFromDeclaration(declaration);
    if (!signature || signature.typeParameters?.length) return true;
    const parameters = declaration.parameters.filter(
      (parameter) =>
        !(ts.isIdentifier(parameter.name) && parameter.name.text === "this"),
    );
    if (parameters.some((parameter) => parameter.dotDotDotToken)) return true;
    const args = call.arguments ?? [];
    if (args.some(ts.isSpreadElement)) return true;
    const required = parameters.filter(
      (parameter) => !parameter.questionToken && !parameter.initializer,
    ).length;
    if (args.length < required || args.length > parameters.length) return false;
    return args.every((argument, index) => {
      const parameter = parameters[index]!;
      const symbol = checker.getSymbolAtLocation(parameter.name);
      if (!symbol || !ts.isIdentifier(parameter.name)) return true;
      return checker.isTypeAssignableTo(
        checker.getTypeAtLocation(argument),
        checker.getTypeOfSymbolAtLocation(symbol, parameter),
      );
    });
  }
  function binding(
    owner: string,
    importedName: string,
    at: ts.Node,
    name: ts.Node,
    kind: string,
    extra: { [key: string]: Json },
    specifier?: ts.Expression,
    destructured?: { symbol: string | undefined },
  ): void {
    // Bindings from a module that does not resolve share its reason.
    let reason = specifier && ex.bindingModuleReason(specifier);
    if (!reason && specifier && ts.isStringLiteralLike(specifier)) {
      const target = ex.specifierResolution(specifier).path;
      if (target !== undefined && context.moduleKind(target) === "unavailable")
        reason = "target-unavailable";
    }
    const module =
      specifier && ts.isStringLiteralLike(specifier)
        ? ex.specifierResolution(specifier).path
        : undefined;
    let found: Targets =
      reason === "invalid-code" && module !== undefined
        ? invalid([module], "import of the failed file")
        : reason
          ? (ex.importFact(
              specifier,
              destructured
                ? destructured.symbol
                : importedName === "*"
                  ? undefined
                  : importedName,
            ) ?? { targets: [], reason })
          : (importedName === "*" && ex.declaredModuleFact(specifier)) ||
            ex.targetsOf(ex.symbolOf(name), extra.typeOnly ? "type" : "any");
    // An export NAME `require`/`module`/`exports` is renamed in JS files only;
    // between a JS and a TS file (or a CommonJS property) the names differ.
    if (
      !reason &&
      !found.targets.length &&
      !found.libraryFacts?.length &&
      (freshExportNames.has(importedName) ||
        (NAMES as readonly string[]).includes(importedName))
    )
      found = { ...found, reason: "renamed-export" };
    ex.link(owner, kind, importedName, at, found, extra);
  }
  return { callLink, binding };
}
