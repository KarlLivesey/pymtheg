// SPDX-License-Identifier: MIT
/**
 * Every expression that can reach a fresh object (an object literal or a
 * function), through names, namespaces and modules that import it.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import { staticName } from "./object-producers.js";
import {
  addReads,
  collectReads,
  noteRead,
  type Walk,
} from "./receiver-arms-walk.js";

export function referenceSteps(w: Walk) {
  const { checker, isWrite, program } = w;

  /** Known references of fresh objects (see references); null: may escape. */
  let importIndex:
    | {
        importers: Map<
          ts.SourceFile,
          Map<
            ts.SourceFile,
            (ts.ImportDeclaration | ts.ImportEqualsDeclaration)[]
          >
        >;
        reexports: Map<
          ts.SourceFile,
          { file: ts.SourceFile; item: ts.ExportDeclaration }[]
        >;
        commonJs: ts.SourceFile[];
        wholeImports: Set<ts.SourceFile>;
      }
    | undefined;
  const referenceCache = new WeakMap<ts.Node, (Set<ts.Node> | null)[]>();
  /** The reads of each cached answer's computation, by entry depth. */
  const referenceReads = new WeakMap<ts.Node, Set<ts.SourceFile>[]>();
  const namespaceCache = new WeakMap<
    ts.NamespaceImport,
    Map<string, ts.Expression[]> | null
  >();

  /**
   * Every expression in the program that evaluates to the object `node`
   * creates (an object literal or a function), when all of them are known
   * and each is used only to reach a member (read, written or called),
   * called, spread, destructured or asked its type. Undefined when the
   * object may escape: passed to a function, assigned, returned, stored,
   * exported other than by name, or reachable by a name the walk does not
   * scan (C-41 review 4: a write through `any` elsewhere in the program
   * cannot reach an object that never escapes).
   */
  function references(node: ts.Node, depth = 0): Set<ts.Node> | undefined {
    noteRead(node);
    if (depth > 4) return undefined;
    // A result reached with less remaining depth cannot answer a shallower
    // lookup. Cache by entry depth so warm and cold walks use the same bound.
    const atDepth = referenceCache.get(node) ?? [];
    const known = atDepth[depth];
    if (known !== undefined) {
      addReads(referenceReads.get(node)?.[depth]);
      return known ?? undefined;
    }
    atDepth[depth] = null;
    referenceCache.set(node, atDepth);
    const { value, reads } = collectReads(() =>
      referencesValue(node, depth, atDepth),
    );
    const entries = referenceReads.get(node) ?? [];
    entries[depth] = reads;
    referenceReads.set(node, entries);
    return value;
  }

  function referencesValue(
    node: ts.Node,
    depth: number,
    atDepth: (Set<ts.Node> | null)[],
  ): Set<ts.Node> | undefined {
    const found = computeReferences(node, depth);
    // `this` in the literal's own methods is the object too. A callable
    // installed through a value can expose the object outside those bodies.
    if (found && ts.isObjectLiteralExpression(node)) {
      if (
        node.properties.some((property) => {
          if (ts.isSpreadAssignment(property)) {
            const sources = w.freshObjects(property.expression);
            return (
              !sources ||
              [...sources].some(
                (source) =>
                  !ts.isObjectLiteralExpression(source) ||
                  !references(source, depth + 1) ||
                  source.properties.some(
                    (item) =>
                      ts.isMethodDeclaration(item) ||
                      ts.isGetAccessorDeclaration(item) ||
                      ts.isSetAccessorDeclaration(item) ||
                      (ts.isPropertyAssignment(item) &&
                        callableValueMayExposeReceiver(item.initializer)),
                  ),
              )
            );
          }
          if (ts.isShorthandPropertyAssignment(property))
            return callableValueMayExposeReceiver(property.name);
          return (
            ts.isPropertyAssignment(property) &&
            !ts.isFunctionExpression(property.initializer) &&
            callableValueMayExposeReceiver(property.initializer)
          );
        })
      )
        return undefined;
      const visit = (child: ts.Node): void => {
        if (
          child.kind === ts.SyntaxKind.ThisKeyword &&
          w.thisOwner(child) === node
        )
          found.add(child);
        ts.forEachChild(child, visit);
      };
      visit(node);
    }
    if (
      !found ||
      ![...found].every(
        (ref) => w.memberUse(ref) && !assignedMethodMayExposeReceiver(ref),
      )
    )
      return undefined;
    atDepth[depth] = found;
    return found;
  }

  /** A function installed on an object can expose its dynamic receiver. */
  function assignedMethodMayExposeReceiver(ref: ts.Node): boolean {
    const use = w.outerOf(ref);
    const access = use.parent;
    if (
      !(
        ts.isPropertyAccessExpression(access) ||
        ts.isElementAccessExpression(access)
      ) ||
      access.expression !== use
    )
      return false;
    const target = w.outerOf(access);
    const assignment = target.parent;
    if (
      !ts.isBinaryExpression(assignment) ||
      assignment.left !== target ||
      ![
        ts.SyntaxKind.EqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken,
        ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.AmpersandAmpersandEqualsToken,
      ].includes(assignment.operatorToken.kind)
    )
      return false;
    return callableValueMayExposeReceiver(assignment.right);
  }

  function callableValueMayExposeReceiver(expression: ts.Expression): boolean {
    const value = w.skipParentheses(expression);
    if (ts.isArrowFunction(value)) return false;
    return callableTypeMayExposeReceiver(checker.getTypeAtLocation(value));
  }

  function callableTypeMayExposeReceiver(type: ts.Type): boolean {
    return (
      w.open(type) ||
      (type.isUnion() ? type.types : [type]).some(
        (part) => part.getCallSignatures().length > 0,
      )
    );
  }

  function computeReferences(
    node: ts.Node,
    depth: number,
  ): Set<ts.Node> | undefined {
    // A function or class declaration: its name's uses.
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name
    )
      return nameReferences(node);
    const at = w.outerOf(node);
    const parent = at.parent;
    // `const state = { … }` at module scope.
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === at &&
      ts.isIdentifier(parent.name) &&
      ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const
    )
      return nameReferences(parent);
    // `X.p = node` or `{ p: node }`: the reads of `p` on X's references.
    let owner: ts.Node | undefined;
    let key: string | undefined;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === at &&
      ts.isPropertyAccessExpression(parent.left)
    ) {
      owner = w.onlyOne(w.freshObjects(parent.left.expression));
      key = parent.left.name.text;
    } else if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === at &&
      ts.isObjectLiteralExpression(parent.parent)
    ) {
      owner = parent.parent;
      key = staticName(parent.name);
    }
    if (!owner || key === undefined) return undefined;
    const outer = references(owner, depth + 1);
    if (!outer) return undefined;
    const found = new Set<ts.Node>();
    for (const ref of outer) {
      const use = w.outerOf(ref).parent;
      const inner = w.outerOf(ref);
      if (ts.isPropertyAccessExpression(use) && use.expression === inner) {
        // Another member, or a value stored in `p` (this object or another).
        if (use.name.text !== key || isWrite(use)) continue;
        found.add(use);
      } else if (
        ts.isElementAccessExpression(use) &&
        use.expression === inner
      ) {
        // `X["p"]`, or `X[k]`, which may be `p`.
        const argument = use.argumentExpression;
        if (ts.isStringLiteralLike(argument) && argument.text !== key) continue;
        if (isWrite(use)) continue;
        found.add(use);
      } else if (
        ts.isSpreadAssignment(use) ||
        ts.isSpreadElement(use) ||
        (ts.isVariableDeclaration(use) && ts.isObjectBindingPattern(use.name))
      )
        // A copy of X, or a destructured `p`, carries this object: an alias.
        return undefined;
    }
    return found;
  }

  /** A known namespace may supply named member references, or escape whole. */
  function namespaceReferences(binding: ts.NamespaceImport) {
    // It scans its binding's own file only, cached or not.
    noteRead(binding);
    const cached = namespaceCache.get(binding);
    if (cached !== undefined) return cached ?? undefined;
    const symbol = checker.getSymbolAtLocation(binding.name);
    if (!symbol) return undefined;
    const members = new Map<string, ts.Expression[]>();
    let escaped = false;
    // The uses of its name, in file order (identifier-index.ts).
    for (const node of identifiersNamed(binding.getSourceFile(), [
      binding.name.text,
    ])) {
      if (escaped) break;
      if (node === binding.name) continue;
      const parent = node.parent;
      const target = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : ts.isExportSpecifier(parent) && !parent.parent.parent.moduleSpecifier
          ? checker.getExportSpecifierLocalTargetSymbol(parent)
          : checker.getSymbolAtLocation(node);
      if (target === symbol) {
        const use = w.outerOf(node);
        const access = use.parent;
        const key =
          ts.isPropertyAccessExpression(access) && access.expression === use
            ? access.name.text
            : ts.isElementAccessExpression(access) &&
                access.expression === use &&
                ts.isStringLiteralLike(access.argumentExpression)
              ? access.argumentExpression.text
              : undefined;
        if (key !== undefined && ts.isExpression(access)) {
          const items = members.get(key) ?? [];
          items.push(access);
          members.set(key, items);
        } else if (
          !ts.isTypeQueryNode(access) &&
          !ts.isQualifiedName(access) &&
          !ts.isTypeOfExpression(access) &&
          !ts.isVoidExpression(access)
        )
          escaped = true;
      }
    }
    namespaceCache.set(binding, escaped ? null : members);
    return escaped ? undefined : members;
  }

  /**
   * The uses of the name `declaration` declares (a `const` or a class): in
   * its file, in every file that imports it by name, and through re-exports
   * (`export { x } from`, `export * from`) in the files importing those.
   * Undefined when the name can be reached otherwise (a script's global, a
   * default export, `export * as`, `export =`, `import x = require`). A
   * CommonJS module's names are its own: `module.exports` and `exports.x`
   * are assignments, which escape.
   */
  function nameReferences(
    declaration:
      | ts.VariableDeclaration
      | ts.ClassDeclaration
      | ts.FunctionDeclaration,
  ): Set<ts.Node> | undefined {
    const file = declaration.getSourceFile();
    if (
      !ts.isExternalModule(file) &&
      !(file as { commonJsModuleIndicator?: ts.Node })
        .commonJsModuleIndicator &&
      !ts.findAncestor(declaration.parent, (node) => ts.isFunctionLike(node))
    )
      return undefined;
    const name = declaration.name;
    if (!name || !ts.isIdentifier(name)) return undefined;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol) return undefined;
    const statement = ts.isVariableDeclaration(declaration)
      ? declaration.parent.parent
      : declaration;
    const modifiers = ts.canHaveModifiers(statement)
      ? (ts.getModifiers(statement) ?? [])
      : [];
    if (modifiers.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword))
      return undefined;
    const found = new Set<ts.Node>();
    let escaped = false;
    /** The names this file exports it under. */
    const exportNames = new Set<string>();
    if (modifiers.some((item) => item.kind === ts.SyntaxKind.ExportKeyword))
      exportNames.add(name.text);
    const scan = (source: ts.SourceFile, texts: ReadonlySet<string>) => {
      // Read even where no use is found: a use added there is a change.
      noteRead(source);
      // The uses of these names, in file order (identifier-index.ts).
      for (const child of identifiersNamed(source, texts)) {
        if (escaped) break;
        if (child !== name) {
          let target = checker.getSymbolAtLocation(child);
          if (target && target.flags & ts.SymbolFlags.Alias)
            target = checker.getAliasedSymbol(target);
          if (target === symbol) {
            const parent = child.parent;
            if (ts.isExportSpecifier(parent)) {
              // `export { x as y }` here: followed under `y`. A re-export
              // from a module is followed from that module's side.
              if (!parent.parent.parent.moduleSpecifier && source === file)
                exportNames.add(parent.name.text);
              else if (!parent.parent.parent.moduleSpecifier) escaped = true;
            } else if (
              ts.isImportSpecifier(parent) ||
              (ts.isBindingElement(parent) && parent.name === child)
            ) {
              // Its local name is scanned in that file.
            } else if (
              ts.isExportAssignment(parent) ||
              ts.isShorthandPropertyAssignment(parent)
            )
              escaped = true;
            else found.add(child);
          }
        }
      }
    };
    scan(file, new Set([name.text]));
    if (escaped) return undefined;
    if (exportNames.size) {
      if (!program) return undefined;
      const index = moduleImports();
      const seen = new Set<string>();
      /** Scans the importers of `module`'s export `exported`; false: escapes. */
      const follow = (
        module: ts.SourceFile,
        exported: string,
        depth: number,
      ): boolean => {
        const key = module.fileName + "\0" + exported;
        if (seen.has(key)) return true;
        seen.add(key);
        if (depth > 8 || index.wholeImports.has(module)) return false;
        for (const [other, items] of index.importers.get(module) ?? []) {
          // The names `other` imports it under, from this module.
          const texts = new Set<string>();
          for (const item of items) {
            if (ts.isImportEqualsDeclaration(item)) return false;
            const bindings = item.importClause?.namedBindings;
            if (
              bindings &&
              ts.isNamespaceImport(bindings) &&
              !item.importClause?.isTypeOnly
            ) {
              const members = namespaceReferences(bindings);
              if (!members) return false;
              for (const ref of members.get(exported) ?? []) found.add(ref);
            }
            if (bindings && ts.isNamedImports(bindings))
              for (const element of bindings.elements)
                if ((element.propertyName ?? element.name).text === exported)
                  texts.add(element.name.text);
          }
          if (texts.size) scan(other, texts);
          if (escaped) return false;
        }
        for (const { file: barrel, item } of index.reexports.get(module) ??
          []) {
          const clause = item.exportClause;
          if (!clause) {
            // `export * from`: the same name, from the barrel.
            if (!follow(barrel, exported, depth + 1)) return false;
          } else if (ts.isNamespaceExport(clause)) return false;
          else
            for (const element of clause.elements)
              if (
                (element.propertyName ?? element.name).text === exported &&
                !follow(barrel, element.name.text, depth + 1)
              )
                return false;
        }
        return true;
      };
      for (const exported of exportNames)
        if (!follow(file, exported, 0)) return undefined;
      // CommonJS files may `require` it: `const { state } = require(…)`.
      for (const other of index.commonJs) {
        if (other === file) continue;
        scan(other, new Set([name.text, ...exportNames]));
        if (escaped) return undefined;
      }
    }
    // `ns.state`: the property access is the reference.
    return new Set(
      [...found].map((ref) =>
        ts.isPropertyAccessExpression(ref.parent) && ref.parent.name === ref
          ? ref.parent
          : ref,
      ),
    );
  }

  /**
   * Per module file, the files importing it and their import declarations;
   * the files something re-exports from; and the CommonJS files (whose
   * `require`s are not resolved here). Built once per program.
   */
  function moduleImports() {
    if (importIndex) return importIndex;
    const importers = new Map<
      ts.SourceFile,
      Map<ts.SourceFile, (ts.ImportDeclaration | ts.ImportEqualsDeclaration)[]>
    >();
    const reexports = new Map<
      ts.SourceFile,
      { file: ts.SourceFile; item: ts.ExportDeclaration }[]
    >();
    const commonJs: ts.SourceFile[] = [];
    const wholeImports = new Set<ts.SourceFile>();
    // program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
    for (const other of program?.getSourceFiles() ?? []) {
      if (other.isDeclarationFile) continue;
      if (
        (other as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator
      )
        commonJs.push(other);
      const specifiers =
        (other as ts.SourceFile & { imports?: readonly ts.StringLiteralLike[] })
          .imports ?? [];
      for (const specifier of specifiers) {
        // The compiler captures literal import() and require() specifiers.
        // Their result can expose the module object.
        if (!ts.isCallExpression(specifier.parent)) continue;
        const target = checker
          .getSymbolAtLocation(specifier)
          ?.declarations?.find(ts.isSourceFile);
        if (target) wholeImports.add(target);
      }
      for (const item of other.statements) {
        const specifier =
          ts.isImportDeclaration(item) ||
          (ts.isExportDeclaration(item) && item.moduleSpecifier)
            ? item.moduleSpecifier
            : ts.isImportEqualsDeclaration(item) &&
                ts.isExternalModuleReference(item.moduleReference)
              ? item.moduleReference.expression
              : undefined;
        if (!specifier) continue;
        const target = checker
          .getSymbolAtLocation(specifier)
          ?.declarations?.find(ts.isSourceFile);
        if (!target) continue;
        if (ts.isExportDeclaration(item)) {
          const list = reexports.get(target) ?? [];
          list.push({ file: other, item });
          reexports.set(target, list);
          continue;
        }
        const files =
          importers.get(target) ??
          new Map<
            ts.SourceFile,
            (ts.ImportDeclaration | ts.ImportEqualsDeclaration)[]
          >();
        const list = files.get(other) ?? [];
        list.push(item as ts.ImportDeclaration | ts.ImportEqualsDeclaration);
        files.set(other, list);
        importers.set(target, files);
      }
    }
    importIndex = { importers, reexports, commonJs, wholeImports };
    return importIndex;
  }

  return {
    references,
    nameReferences,
    callableTypeMayExposeReceiver,
    callableValueMayExposeReceiver,
    assignedMethodMayExposeReceiver,
  };
}
