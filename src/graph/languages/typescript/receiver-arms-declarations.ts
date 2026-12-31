// SPDX-License-Identifier: MIT
/**
 * The arms of a declaration: a name's symbol, its initialiser and the writes
 * that rebind it, variables, destructuring bindings and members.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { staticName } from "./object-producers.js";
import {
  type Arms,
  type DeclarationArms,
  declarationsOf,
  NO_ARMS,
  noteRead,
  type Walk,
  WRITTEN,
} from "./receiver-arms-walk.js";

export function declarationSteps(w: Walk) {
  const { checker, leaf, merge, guarded, declared, isWrite, typeAt } = w;

  const fileWrites = new WeakMap<
    ts.SourceFile,
    Map<ts.Symbol, (ts.Expression | undefined)[]>
  >();

  function identifier(node: ts.Identifier): Arms {
    if (node.text === "undefined") return NO_ARMS;
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    // A global without a declaration (`arguments`, an unchecked name).
    if (!symbol || !declarationsOf(symbol).length) return leaf(node);
    const result = symbolArms(symbol);
    return result === WRITTEN ? leaf(node) : result;
  }

  function symbolArms(symbol: ts.Symbol): DeclarationArms {
    // A value and a type of one name (`const t = …; type t = …`): the value.
    // In JavaScript, `describe` in `describe.only = …` also declares
    // `describe` (it gains members): not a value of it.
    const declarations = declarationsOf(symbol).filter(
      (declaration) =>
        !(
          ts.isIdentifier(declaration) &&
          ts.isPropertyAccessExpression(declaration.parent) &&
          declaration.parent.expression === declaration
        ) &&
        !ts.isTypeAliasDeclaration(declaration) &&
        !(
          ts.isInterfaceDeclaration(declaration) &&
          symbol.flags & ts.SymbolFlags.Variable
        ),
    );
    if (declarations.length === 1) return declarationArms(declarations[0]!);
    // Assignments that declare the member (`f.x = one; f.x = two` in
    // JavaScript): every value assigned.
    if (declarations.length && declarations.every(assigned))
      return merge(
        declarations.map((declaration) => {
          const value = declarationArms(declaration);
          return value === WRITTEN ? undefined : value;
        }),
      );
    // A getter and a setter: the getter's returns (C-41 review 3).
    const getter = declarations.find(ts.isGetAccessorDeclaration);
    if (getter) return declarationArms(getter);
    if (declarations.some(ts.isSetAccessorDeclaration)) return undefined;
    // Overloads, declaration merging (a class and an interface, a function
    // and a namespace): declared, not computed.
    return declarations.every(
      (declaration) =>
        // An ambient declaration (`interface Date` and `declare var Date`)
        // is written.
        declaration.getSourceFile().isDeclarationFile ||
        (!ts.isVariableDeclaration(declaration) &&
          !ts.isPropertyAssignment(declaration) &&
          !ts.isShorthandPropertyAssignment(declaration) &&
          !ts.isBindingElement(declaration) &&
          !ts.isBinaryExpression(declaration) &&
          !ts.isPropertyAccessExpression(declaration) &&
          !ts.isElementAccessExpression(declaration)),
    )
      ? WRITTEN
      : undefined;
  }

  /**
   * The assignment `declaration` belongs to, when it is an assignment
   * declaration: `x = value` itself, or the target `f.x` of `f.x = value`.
   */
  function assigned(declaration: ts.Node): ts.BinaryExpression | undefined {
    const node =
      ts.isPropertyAccessExpression(declaration) ||
      ts.isElementAccessExpression(declaration)
        ? declaration.parent
        : declaration;
    return ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (node === declaration || node.left === declaration)
      ? node
      : undefined;
  }

  function declarationArms(declaration: ts.Declaration): DeclarationArms {
    return guarded(declared, declaration, () =>
      computeDeclaration(declaration),
    );
  }

  function computeDeclaration(declaration: ts.Declaration): DeclarationArms {
    if (
      ts.isSourceFile(declaration) ||
      ts.isModuleDeclaration(declaration) ||
      ts.isClassDeclaration(declaration) ||
      ts.isClassExpression(declaration) ||
      ts.isFunctionDeclaration(declaration) ||
      ts.isFunctionExpression(declaration) ||
      ts.isArrowFunction(declaration) ||
      ts.isEnumDeclaration(declaration) ||
      ts.isEnumMember(declaration) ||
      ts.isInterfaceDeclaration(declaration) ||
      ts.isTypeAliasDeclaration(declaration) ||
      ts.isMethodDeclaration(declaration) ||
      ts.isMethodSignature(declaration) ||
      ts.isSetAccessorDeclaration(declaration) ||
      ts.isPropertySignature(declaration) ||
      ts.isImportEqualsDeclaration(declaration) ||
      ts.isNamespaceImport(declaration) ||
      ts.isNamespaceExport(declaration) ||
      ts.isNamespaceExportDeclaration(declaration) ||
      ts.isExportDeclaration(declaration) ||
      ts.isImportClause(declaration) ||
      ts.isImportSpecifier(declaration) ||
      ts.isExportSpecifier(declaration) ||
      ts.isTypeParameterDeclaration(declaration) ||
      ts.isJsxAttribute(declaration)
    )
      return WRITTEN;
    if (ts.isGetAccessorDeclaration(declaration))
      return declaration.type ? WRITTEN : w.returned(declaration);
    if (ts.isPropertyDeclaration(declaration)) {
      if (declaration.type) return WRITTEN;
      // Its initializer and every write to it anywhere in the program
      // (`this.h = b` in another method, a constructor's branches).
      const writes = w.memberWrites(declaration);
      if (!writes) return undefined;
      const values = declaration.initializer
        ? [declaration.initializer, ...writes]
        : writes;
      if (!values.length) return WRITTEN;
      return merge(values.map(w.arms));
    }
    if (ts.isPropertyAssignment(declaration)) {
      const writes = w.memberWrites(declaration);
      if (!writes) return undefined;
      return merge([declaration.initializer, ...writes].map(w.arms));
    }
    if (ts.isShorthandPropertyAssignment(declaration)) {
      // `state.one = two`, a computed write or `Object.assign` on the
      // literal: its value is no longer only the name's (C-41 review 4).
      const writes = w.memberWrites(declaration);
      if (!writes) return undefined;
      let value = checker.getShorthandAssignmentValueSymbol(declaration);
      if (value && value.flags & ts.SymbolFlags.Alias)
        value = checker.getAliasedSymbol(value);
      if (!value) return undefined;
      // The name's value and every value written to the member.
      const own = symbolArms(value);
      if (!writes.length) return own;
      return merge([
        own === WRITTEN ? [{ type: checker.getTypeOfSymbol(value) }] : own,
        ...writes.map(w.arms),
      ]);
    }
    if (ts.isExportAssignment(declaration))
      return w.arms(declaration.expression);
    // A JavaScript assignment declaration (`x = value`, `exports.x = value`,
    // or its target `f.x`, an expando member).
    const assignment = assigned(declaration);
    if (assignment) {
      // An expando member (`f.x = value`): also written through any
      // receiver that may hold `f` (see memberWrites).
      if (!ts.isPropertyAccessExpression(declaration))
        return w.arms(assignment.right);
      const writes = w.memberWrites(declaration);
      if (!writes) return undefined;
      return merge([assignment.right, ...writes].map(w.arms));
    }
    if (ts.isVariableDeclaration(declaration)) return variable(declaration);
    if (ts.isParameter(declaration)) return w.parameter(declaration);
    if (ts.isBindingElement(declaration)) return binding(declaration);
    return undefined;
  }

  function variable(declaration: ts.VariableDeclaration): DeclarationArms {
    if (declaration.type) return WRITTEN;
    const list = declaration.parent;
    if (ts.isCatchClause(list)) return WRITTEN;
    if (!ts.isVariableDeclarationList(list)) return undefined;
    const statement = list.parent;
    if (ts.isForInStatement(statement)) return WRITTEN;
    // `for await` awaits each element: not modelled. A loop variable
    // written in the body is not the element either.
    if (ts.isForOfStatement(statement) && statement.awaitModifier)
      return undefined;
    if (ts.isForOfStatement(statement))
      return withRewrites(declaration, () =>
        w.element(
          w.arms(statement.expression),
          undefined,
          declaration.name,
          statement.expression,
        ),
      );
    const values: (ts.Expression | undefined)[] = [];
    if (declaration.initializer) values.push(declaration.initializer);
    // A pattern's bindings are assigned one by one (see binding).
    if (
      !(list.flags & ts.NodeFlags.Const) &&
      ts.isIdentifier(declaration.name)
    ) {
      const writes = assignments(declaration);
      if (!writes) return undefined;
      values.push(...writes);
    }
    // No producer at all: an implicit `any`.
    if (!values.length) return WRITTEN;
    return merge(values.map((value) => (value ? w.arms(value) : undefined)));
  }

  /** Every value assigned to the `let` or `var` `declaration`, if knowable. */
  function assignments(
    declaration:
      | ts.VariableDeclaration
      | ts.BindingElement
      | ts.ParameterDeclaration,
  ): (ts.Expression | undefined)[] | undefined {
    if (!ts.isIdentifier(declaration.name)) return undefined;
    // The scan reads the declaring file only (cached by file below). A write
    // that is new, gone or another is not looked for by a note: the file's
    // writes are compared as such (scoped.ts `scannedSurface`).
    noteRead(declaration);
    const file = declaration.getSourceFile();
    // A script's top-level `var` can be assigned from any file.
    if (
      !ts.isExternalModule(file) &&
      !(file as { commonJsModuleIndicator?: ts.Node })
        .commonJsModuleIndicator &&
      !ts.findAncestor(declaration, (node) => ts.isFunctionLike(node))
    )
      return undefined;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (!symbol) return undefined;
    let writes = fileWrites.get(file);
    if (!writes) {
      const found = new Map<ts.Symbol, (ts.Expression | undefined)[]>();
      const scan = (node: ts.Node): void => {
        if (
          ts.isIdentifier(node) &&
          isWrite(node) &&
          // A declaration's own name is its initializer, read already.
          !(
            (ts.isBindingElement(node.parent) ||
              ts.isVariableDeclaration(node.parent)) &&
            node.parent.name === node
          )
        ) {
          const written = ts.isShorthandPropertyAssignment(node.parent)
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
          if (written) {
            const parent = node.parent;
            // `x = v`, `x ??= v`, `x ||= v`, `x &&= v` assign `v`; any other
            // write (a destructuring target, `++`, a `for…of` head) is not
            // followed.
            const value =
              ts.isBinaryExpression(parent) &&
              parent.left === node &&
              (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
                parent.operatorToken.kind ===
                  ts.SyntaxKind.QuestionQuestionEqualsToken ||
                parent.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
                parent.operatorToken.kind ===
                  ts.SyntaxKind.AmpersandAmpersandEqualsToken)
                ? parent.right
                : undefined;
            const list = found.get(written);
            if (list) list.push(value);
            else found.set(written, [value]);
          }
        }
        ts.forEachChild(node, scan);
      };
      scan(file);
      writes = found;
      fileWrites.set(file, writes);
    }
    const list = writes.get(symbol) ?? [];
    return list.every((value) => value !== undefined) ? list : undefined;
  }

  /**
   * Whether the binding `name` (a parameter, a loop variable, a destructured
   * name) is written after it is bound: assigned, compound-assigned,
   * incremented or a destructuring target, anywhere in its scope. Its value
   * at a call is then not what the walk follows (C-41 review 4).
   */
  function rebound(name: ts.BindingName): boolean {
    // A pattern: each of its names is checked where it is bound (binding).
    if (!ts.isIdentifier(name)) return false;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol) return true;
    const scope =
      ts.findAncestor(name.parent, (node) => ts.isFunctionLike(node)) ??
      name.getSourceFile();
    let written = false;
    // Only writes: compared as such, as above.
    const visit = (node: ts.Node): void => {
      if (written) return;
      if (
        ts.isIdentifier(node) &&
        node !== name &&
        node.text === name.text &&
        isWrite(node) &&
        checker.getSymbolAtLocation(node) === symbol
      )
        written = true;
      ts.forEachChild(node, visit);
    };
    visit(scope);
    return written;
  }

  /**
   * A binding's value as bound (`bound`), joined with every value assigned
   * to it later in its scope (C-41 review 4: a parameter, a loop variable or
   * a destructured name reassigned in its body). A later write that is not
   * a plain assignment (`++`, a destructuring target) makes it unknown.
   */
  function withRewrites(
    declaration:
      | ts.ParameterDeclaration
      | ts.VariableDeclaration
      | ts.BindingElement,
    bound: () => DeclarationArms,
  ): DeclarationArms {
    if (!rebound(declaration.name)) return bound();
    const writes = assignments(declaration);
    if (!writes) return undefined;
    const value = bound();
    return merge([
      value === WRITTEN ? [{ type: typeAt(declaration.name) }] : value,
      ...writes.map((write) => (write ? w.arms(write) : undefined)),
    ]);
  }

  function binding(declaration: ts.BindingElement): DeclarationArms {
    return withRewrites(declaration, () => bindingValue(declaration));
  }

  function bindingValue(declaration: ts.BindingElement): DeclarationArms {
    const pattern = declaration.parent;
    const owner = pattern.parent;
    let source: DeclarationArms;
    if (ts.isBindingElement(owner)) source = binding(owner);
    else if (ts.isVariableDeclaration(owner)) source = variable(owner);
    else if (ts.isParameter(owner)) source = w.parameter(owner);
    else return undefined;
    if (source === WRITTEN) return WRITTEN;
    if (!source) return undefined;
    let result: Arms;
    // A default applies only where the value can be `undefined`.
    let defaults = true;
    if (ts.isObjectBindingPattern(pattern)) {
      if (declaration.dotDotDotToken)
        return source.length <= 1 ? WRITTEN : undefined;
      const key = staticName(declaration.propertyName ?? declaration.name);
      if (key === undefined) return undefined;
      result = w.property(source, key, declaration.name);
      defaults = source.some((arm) => {
        const member = checker.getPropertyOfType(
          checker.getApparentType(arm.type),
          key,
        );
        if (!member || member.flags & ts.SymbolFlags.Optional) return true;
        const type = checker.getTypeOfSymbol(member);
        return (type.isUnion() ? type.types : [type]).some(
          (part) =>
            !!(
              part.flags &
              (ts.TypeFlags.Undefined |
                ts.TypeFlags.Void |
                ts.TypeFlags.Any |
                ts.TypeFlags.Unknown)
            ),
        );
      });
    } else {
      if (declaration.dotDotDotToken)
        return source.length <= 1 ? WRITTEN : undefined;
      result = w.element(
        source,
        pattern.elements.indexOf(declaration),
        declaration.name,
      );
    }
    if (declaration.initializer && defaults)
      result = merge([result, w.arms(declaration.initializer)]);
    // A `let` or `var` binding can be assigned again.
    const list = ts.findAncestor(declaration, ts.isVariableDeclarationList);
    if (
      list &&
      !(list.flags & ts.NodeFlags.Const) &&
      ts.isIdentifier(declaration.name)
    ) {
      const writes = assignments(declaration);
      if (!writes) return undefined;
      result = merge([
        result,
        ...writes.map((value) => (value ? w.arms(value) : undefined)),
      ]);
    }
    return result;
  }

  return { identifier, withRewrites, declarationArms, symbolArms };
}
