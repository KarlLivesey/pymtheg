// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import type { Json } from "../../types.js";
import { restoreNames } from "./rename.js";
import {
  anchorOf,
  containerOf,
  enclosingAnchor,
  identityOf,
  isEntityName,
  isCommonJsRequire,
  isJsFile,
  isScopedDeclaration,
  keyOf,
  MODULE_KEY,
  kindOf,
  nameOf,
  objectMember,
  overloadHead,
  rangeOf,
  unwrap,
} from "./symbols.js";
import {
  CheckerLimit,
  type Extraction,
  type ExtractionState,
  insideWith,
  isEntityChain,
  isLimit,
  LIMIT,
  syntax,
} from "./extract-context.js";

/** Visits the file's nodes and records each one's symbols and links. */
export function nodeVisitor(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    captured,
    checker,
    context,
    file,
    keys,
    lexicalReferences,
    links,
    moduleKey,
    path,
    range,
    scopedNames,
    symbols,
    uncertainAt,
    uncertainReason,
  } = state;

  function handle(node: ts.Node, owner: string): string | null {
    const anchor = anchorOf(node);
    if (!anchor) {
      // An overload's later signatures share the first one's symbol.
      const member = overloadHead(node) === node && objectMember(node);
      if (member) symbols.push(member);
    }
    if (anchor === node) {
      const key = keyOf(node);
      if (keys.has(key)) throw Error(`Duplicate symbol key ${key} in ${path}`);
      keys.add(key);
      const symbolData: { [key: string]: Json } = {};
      if (ts.isSourceFile(node)) {
        symbolData.declarationFile = node.isDeclarationFile;
        symbolData.javascript = isJsFile(node);
      }
      if (isScopedDeclaration(node)) symbolData.scoped = true;
      const identity = identityOf(node);
      symbols.push({
        key,
        name: nameOf(node),
        kind: kindOf(node),
        identity,
        range: rangeOf(node),
        ...(Object.keys(symbolData).length ? { data: symbolData } : {}),
      });
      const container = containerOf(node);
      if (container) {
        const containerKey = keyOf(container);
        links.push({
          sourceKey: containerKey,
          kind: "contains",
          targetName: identity,
          range: rangeOf(node),
          data: { targets: [{ file: path, key }] },
        });
      }
    }
    if (anchor) owner = keyOf(anchor);

    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const typeOnly = !!clause?.isTypeOnly;
      ex.moduleLink(
        moduleKey,
        node.moduleSpecifier,
        typeOnly ? { typeOnly } : {},
      );
      const facts = (only: boolean) => (only ? { typeOnly: true } : {});
      if (clause?.name)
        ex.binding(
          moduleKey,
          "default",
          clause.name,
          clause.name,
          "imports",
          facts(typeOnly),
          node.moduleSpecifier,
        );
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        ex.binding(
          moduleKey,
          "*",
          bindings,
          bindings.name,
          "imports",
          facts(typeOnly),
          node.moduleSpecifier,
        );
      else if (bindings)
        for (const element of bindings.elements)
          ex.binding(
            moduleKey,
            (element.propertyName ?? element.name).text,
            element,
            element.name,
            "imports",
            facts(typeOnly || element.isTypeOnly),
            node.moduleSpecifier,
          );
      return null;
    }
    if (ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      const typeOnly = node.isTypeOnly;
      if (specifier && ts.isStringLiteralLike(specifier))
        ex.moduleLink(moduleKey, specifier, {
          reexport: true,
          ...(typeOnly ? { typeOnly } : {}),
        });
      const clause = node.exportClause;
      if (clause && ts.isNamespaceExport(clause))
        ex.binding(
          moduleKey,
          "*",
          clause,
          clause.name,
          "exports",
          {},
          specifier,
        );
      else if (clause)
        for (const element of clause.elements) {
          const local = specifier
            ? ex.symbolOf(element.name)
            : ex.limited
              ? LIMIT
              : checker.getExportSpecifierLocalTargetSymbol(element);
          const only = typeOnly || element.isTypeOnly;
          const reason = specifier && ex.bindingModuleReason(specifier);
          ex.link(
            moduleKey,
            "exports",
            (element.propertyName ?? element.name).text,
            element,
            // A re-export from a failed module is a tainted binding (T2).
            reason && reason !== "invalid-code"
              ? (ex.importFact(
                  specifier,
                  (element.propertyName ?? element.name).text,
                ) ?? { targets: [], reason })
              : ex.targetsOf(local, only ? "type" : "any"),
            only ? { typeOnly: true } : {},
          );
        }
      return null;
    }
    if (ts.isExportAssignment(node) && isEntityName(unwrap(node.expression))) {
      const expression = unwrap(node.expression);
      const at = ts.isPropertyAccessExpression(expression)
        ? expression.name
        : expression;
      ex.link(
        moduleKey,
        "exports",
        node.isExportEquals ? "export=" : "default",
        node.expression,
        ex.targetsOf(ex.lookup(at), "any"),
      );
      return null;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference;
      if (
        ts.isExternalModuleReference(reference) &&
        ts.isStringLiteralLike(reference.expression)
      ) {
        ex.moduleLink(moduleKey, reference.expression, {});
        ex.binding(
          moduleKey,
          "*",
          node.name,
          node.name,
          "imports",
          {},
          reference.expression,
        );
      } else if (!ts.isExternalModuleReference(reference)) {
        const at = ts.isQualifiedName(reference) ? reference.right : reference;
        const checked = ex.targetsOf(ex.symbolOf(at), "any");
        // The checker keeps the declaration for a qualified import alias
        // even when the namespace's outside module has no declarations.
        const lexical =
          checked.reason === "external" && ts.isQualifiedName(reference)
            ? ex.targetsOf(ex.lookup(at), "any")
            : undefined;
        ex.link(
          owner,
          "references",
          reference.getText(file),
          reference,
          lexical?.lexicalLibrary ? lexical : checked,
        );
      }
      return null;
    }
    if (ts.isCallExpression(node)) {
      const argument = node.arguments[0];
      if (isDynamicImportCallee(node.expression)) {
        if (argument && ts.isStringLiteralLike(argument))
          ex.moduleLink(owner, argument, { dynamic: true });
        else
          ex.link(
            owner,
            "imports",
            "(dynamic import)",
            node,
            { targets: [], reason: "computed-specifier" },
            { dynamic: true },
          );
      } else if (
        ts.isIdentifier(node.expression) &&
        uncertainAt.has(node.expression.getStart(file))
      ) {
        // `require`/`module`/`exports` whose meaning is decided at run time
        // (with, direct eval, reassignment): neither the loader nor local.
        const argument = node.arguments[0];
        if (
          context.fresh.uncertain.require === node.expression.text &&
          argument &&
          ts.isStringLiteralLike(argument)
        ) {
          const target = context.resolveModule(argument)?.path;
          ex.link(
            owner,
            "imports",
            argument.text,
            argument,
            {
              // A createRequire base decides where it resolves: the
              // would-be target from this file is not kept then.
              targets:
                target !== undefined &&
                captured.has(target) &&
                uncertainReason(node.expression.getStart(file)) ===
                  "dynamic-scope"
                  ? [{ file: target, key: MODULE_KEY }]
                  : [],
              reason: uncertainReason(node.expression.getStart(file)),
            },
            { specifier: argument.text, require: true },
          );
        }
        ex.link(owner, "calls", node.expression.text, node.expression, {
          targets: [],
          reason: uncertainReason(node.expression.getStart(file)),
        });
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments.length === 1 &&
        !ts.isStringLiteralLike(node.arguments[0]!) &&
        isJsFile(file)
      )
        ex.link(
          owner,
          "imports",
          "(computed require)",
          node,
          { targets: [], reason: "computed-specifier" },
          { require: true },
        );
      else if (isCommonJsRequire(node)) {
        const requireFacts: { [key: string]: Json } = { require: true };
        ex.moduleLink(
          owner,
          node.arguments[0] as ts.StringLiteralLike,
          requireFacts,
        );
        ex.requireBindings(owner, node, requireFacts);
      } else if (ex.requireForm(node)) {
        // `(require)("x")`, `(0, require)("x")`, `module.require("x")`: the
        // loader, though the compiler does not type it; the edge is linked.
        const formFacts: { [key: string]: Json } = {
          require: true,
          calleeForm: ex.requireForm(node)!,
        };
        ex.moduleLink(
          owner,
          node.arguments[0] as ts.StringLiteralLike,
          formFacts,
        );
        // Its bindings are real but the compiler does not type them.
        ex.requireBindings(owner, node, formFacts);
      } else ex.callLink(owner, node.expression, {}, node);
    } else if (ts.isNewExpression(node))
      ex.callLink(owner, node.expression, { construct: true }, node);
    else if (ts.isTaggedTemplateExpression(node))
      ex.callLink(owner, node.tag, { tagged: true });
    else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      const intrinsic =
        ts.isJsxNamespacedName(tag) ||
        (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) ||
        tag.kind === ts.SyntaxKind.ThisKeyword;
      if (!intrinsic) {
        const at = ts.isPropertyAccessExpression(tag) ? tag.name : tag;
        ex.link(
          owner,
          "calls",
          tag.getText(file),
          at,
          ex.targetsOf({ ...ex.lookup(at), at }, "call"),
          { jsx: true },
        );
      }
    } else if (ts.isTypeReferenceNode(node) && !ts.isConstTypeReference(node)) {
      // `x as const` and `<const>x` are const assertions, not references.
      const name = node.typeName;
      const at = ts.isQualifiedName(name) ? name.right : name;
      const lookupResult = ex.lookup(at);
      let found = ex.targetsOf(lookupResult, "type");
      const declarations = lookupResult.symbol?.declarations;
      const parameter =
        declarations?.length === 1 ? declarations[0] : undefined;
      const extra: { [key: string]: Json } = {};
      if (
        found.reason === "local" &&
        !found.targets.length &&
        parameter &&
        ts.isTypeParameterDeclaration(parameter) &&
        parameter.getSourceFile() === file
      ) {
        found = {
          targets: [{ file: path, key: keyOf(enclosingAnchor(parameter)) }],
        };
        extra.localBinding = {
          name: restoreNames(parameter.name.text, context.fresh),
          ...range(parameter.name),
        };
      }
      ex.link(owner, "references", name.getText(file), name, found, extra);
    } else if (ts.isTypeQueryNode(node)) {
      const name = node.exprName;
      const at = ts.isQualifiedName(name) ? name.right : name;
      const lookupResult = ex.lookup(at);
      let found = ex.targetsOf(
        { ...lookupResult, at, typeQuery: true },
        "value",
      );
      const extra: { [key: string]: Json } = { typeof: true };
      const declaration = lookupResult.symbol?.valueDeclaration;
      if (
        found.reason === "local" &&
        !found.targets.length &&
        ts.isIdentifier(name) &&
        declaration &&
        declaration.getSourceFile() === file &&
        lookupResult.symbol?.declarations?.length === 1 &&
        (ts.isVariableDeclaration(declaration) ||
          ts.isParameter(declaration) ||
          ts.isBindingElement(declaration)) &&
        ts.isIdentifier(declaration.name) &&
        !anchorOf(declaration) &&
        !insideWith(name)
      ) {
        extra.localBinding = {
          name: restoreNames(declaration.name.text, context.fresh),
          ...range(declaration.name),
        };
        found = {
          targets: [{ file: path, key: keyOf(enclosingAnchor(declaration)) }],
        };
      }
      ex.link(owner, "references", name.getText(file), name, found, extra);
    } else if (
      ts.isExpressionWithTypeArguments(node) &&
      ts.isHeritageClause(node.parent)
    ) {
      const kind =
        node.parent.token === ts.SyntaxKind.ImplementsKeyword
          ? "implements"
          : "extends";
      const expression = unwrap(node.expression);
      const at = ts.isPropertyAccessExpression(expression)
        ? expression.name
        : expression;
      const query = ex.lookup(at);
      const type =
        ts.isInterfaceDeclaration(node.parent.parent) || kind === "implements";
      let found = ex.targetsOf(query, type ? "type" : "value");
      if (
        !type &&
        file.isDeclarationFile &&
        (found.reason === "external-package" || found.reason === "no-symbol")
      ) {
        // An ambient heritage clause may use a type-only import.
        const lexical = ex.targetsOf(query, "type");
        if (lexical.lexicalLibrary) found = lexical;
      }
      ex.link(
        owner,
        kind,
        isEntityChain(expression) ? expression.getText(file) : "(expression)",
        node.expression,
        found,
      );
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (
        ts.isLiteralTypeNode(argument) &&
        ts.isStringLiteralLike(argument.literal)
      )
        ex.moduleLink(owner, argument.literal, { typeOnly: true });
    } else if (
      ts.isIdentifier(node) &&
      scopedNames.has(node.text) &&
      !ex.limited
    ) {
      const parent = node.parent;
      const shorthand =
        ts.isShorthandPropertyAssignment(parent) && parent.name === node;
      if (
        (shorthand || syntax.isInExpressionContext(node)) &&
        !(ts.isPropertyAccessExpression(parent) && parent.name === node) &&
        !(
          (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
          parent.expression === node
        ) &&
        !(ts.isTaggedTemplateExpression(parent) && parent.tag === node) &&
        !insideWith(node)
      ) {
        const symbol = shorthand
          ? checker.getShorthandAssignmentValueSymbol(parent)
          : ex.symbolOf(node);
        const declaration = symbol?.valueDeclaration;
        const local = declaration && anchorOf(declaration);
        if (
          local &&
          local.getSourceFile() === file &&
          isScopedDeclaration(local)
        ) {
          let seen = lexicalReferences.get(owner);
          if (!seen) lexicalReferences.set(owner, (seen = new Set()));
          if (!seen.has(local)) {
            seen.add(local);
            ex.link(
              owner,
              "references",
              node.text,
              node,
              ex.targetsOf(symbol, "value"),
            );
          }
        }
      }
    }
    return owner;
  }
  /** Visits a node: its own links in a guard, then its children. */
  function visit(node: ts.Node, owner: string): void {
    const key = `${node.kind}@${node.getStart(file)}`;
    ex.limited = context.skip.has(key);
    let next: string | null;
    try {
      next = handle(node, owner);
    } catch (error) {
      if (isLimit(error)) throw new CheckerLimit(key);
      throw error;
    } finally {
      ex.limited = false;
    }
    if (next !== null) ts.forEachChild(node, (child) => visit(child, next));
  }
  return { visit };
}
