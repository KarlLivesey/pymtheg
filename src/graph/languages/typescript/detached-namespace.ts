// SPDX-License-Identifier: MIT
// C-88: when a detached call `(0, ns.member)()` may take the target of
// `ns.member`. The receiver must hold an installed package's declared
// namespace object, reached by directed initializers only, and no value in
// the file that may be that object may be written, used as a receiver,
// passed on or exposed. A possible sharing edge can withhold a target; it
// never establishes one. See docs/changes/C-88.md.
import ts from "typescript";
import { fromVirtual } from "./project.js";
import { isCommonJsRequire, unwrap } from "./symbols.js";

// Assignment targets include updates, destructuring and for-in/of.
const syntax = ts as typeof ts & {
  getAssignmentTargetKind(node: ts.Node): number;
};

export interface DetachedNamespaceInputs {
  program: ts.Program;
  checker: ts.TypeChecker;
  file: ts.SourceFile;
  /** The file's checkout path. */
  path: string;
  /** The file has `require` calls the compiler cannot see as loaders. */
  uncertainLoaders: boolean;
  /** extract.ts: an indirect loader form (`module.require`, `(0, require)`). */
  requireForm: (call: ts.CallExpression) => string | undefined;
}

/** Whether a receiver expression holds a closed installed namespace object. */
export function detachedNamespaceOrigins({
  program,
  checker,
  file,
  path,
  uncertainLoaders,
  requireForm,
}: DetachedNamespaceInputs): (receiver: ts.Expression) => boolean {
  const parents = new Map<ts.Symbol, ts.Symbol>();
  const root = (symbol: ts.Symbol): ts.Symbol => {
    let current = symbol;
    const trail: ts.Symbol[] = [];
    while (parents.has(current) && parents.get(current) !== current) {
      trail.push(current);
      current = parents.get(current)!;
    }
    parents.set(current, current);
    for (const prior of trail) parents.set(prior, current);
    return current;
  };
  const join = (a: ts.Symbol | undefined, b: ts.Symbol | undefined): void => {
    if (a && b && root(a) !== root(b)) parents.set(root(a), root(b));
  };
  const providers = new Map<string, ts.Symbol>();
  const moduleObjects = new Map<ts.Symbol, ts.Symbol>();
  const possibleShares: [ts.Symbol, ts.Symbol][] = [];
  const locals = new Map<ts.Symbol, ts.Identifier>();
  const eligible = new Set<ts.Symbol>();
  const initialAliases = new Map<ts.Symbol, ts.Symbol>();
  const unsafe = new Set<ts.Symbol>();
  const rebound = new Set<ts.Symbol>();
  const unsafeProviders = new Set<string>();
  const loaders = new Set<ts.CallExpression>();
  // Loader values whose object another module's runtime decides: a declared
  // or unresolved provider, or checkout code that rebinds its exports, can
  // re-export any other one's namespace. They form one possible-sharing
  // class, and an exposing use of any of them opens every namespace in it.
  const shared = new Set<ts.Symbol>();
  const loaderBindings = new Set<ts.Symbol>(); // Incl. `require("x").name`.
  const installed = new Set<ts.Symbol>(); // Declared by an installed package.
  let sharedEscape = false;
  // A checkout JavaScript file that never rebinds module.exports keeps the
  // object CommonJS created for it. An installed package is assumed not to
  // return a checkout module's object, so exposing it opens no installed
  // namespace. Its surface is every JavaScript token.
  const freshness = new Map<string, boolean>();
  const freshExports = (resolved: ts.ResolvedModuleFull): boolean => {
    const name = resolved.resolvedFileName;
    const known = freshness.get(name);
    if (known !== undefined) return known;
    // program-reader: fresh-exports (scoped.ts PROGRAM_READERS)
    const source = program.getSourceFile(name);
    let fresh =
      !!source &&
      source !== file &&
      !resolved.isExternalLibraryImport &&
      !program.isSourceFileFromExternalLibrary(source) &&
      !source.isDeclarationFile &&
      /\.[cm]?jsx?$/.test(name);
    const visit = (node: ts.Node): void => {
      if (!fresh) return;
      if (ts.isExportAssignment(node) && node.isExportEquals) fresh = false;
      else if (ts.isIdentifier(node) && node.text === "module") {
        const parent = node.parent,
          member = parent.parent;
        // Only `module.exports.name` and `module.exports[key]` keep it.
        fresh =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isPropertyAccessExpression(parent) &&
            parent.expression === node &&
            parent.name.text === "exports" &&
            (ts.isPropertyAccessExpression(member) ||
              ts.isElementAccessExpression(member)) &&
            member.expression === parent);
      }
      ts.forEachChild(node, visit);
    };
    if (source && fresh) visit(source);
    freshness.set(name, fresh);
    return fresh;
  };
  let unknownLoader = uncertainLoaders;
  const outer = (node: ts.Node): ts.Node => {
    while (
      ts.isParenthesizedExpression(node.parent) ||
      ts.isAsExpression(node.parent) ||
      ts.isTypeAssertionExpression(node.parent) ||
      ts.isNonNullExpression(node.parent)
    )
      node = node.parent;
    return node;
  };
  const localAlias = (name: ts.Identifier): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol?.declarations?.length === 1 &&
      symbol.declarations.every(
        (declaration) =>
          declaration.getSourceFile() === file &&
          (ts.isVariableDeclaration(declaration) ||
            ts.isParameter(declaration) ||
            ts.isBindingElement(declaration)) &&
          !(
            ts.getCombinedModifierFlags(declaration) &
            (ts.ModifierFlags.Export | ts.ModifierFlags.Ambient)
          ) &&
          !ts.findAncestor(
            declaration,
            (node) =>
              ts.isModuleDeclaration(node) &&
              !!(node.flags & ts.NodeFlags.GlobalAugmentation),
          ),
      )
      ? symbol
      : undefined;
  };
  const unusedAssignment = (node: ts.BinaryExpression): boolean =>
    ts.isExpressionStatement(outer(node).parent);
  const provider = (
    specifier: ts.StringLiteralLike,
  ):
    | { key?: string | undefined; fresh: boolean; installed: boolean }
    | undefined => {
    if (/^(?:node:)?module$/.test(specifier.text)) unknownLoader = true;
    // Read the selected program's observed resolution, including its actual
    // import/require mode. Re-running resolution here can select another
    // export condition and add inputs the program never used.
    const parent = specifier.parent;
    if (
      !ts.isImportDeclaration(parent) &&
      !(ts.isCallExpression(parent) && isCommonJsRequire(parent))
    ) {
      unknownLoader = true;
      return undefined;
    }
    const cached = (
      program as ts.Program & {
        getResolvedModuleFromModuleSpecifier?: (
          specifier: ts.StringLiteralLike,
          source: ts.SourceFile,
        ) => { resolvedModule?: ts.ResolvedModuleFull } | undefined;
      }
    ).getResolvedModuleFromModuleSpecifier?.(
      specifier,
      specifier.getSourceFile(),
    );
    const resolved = cached?.resolvedModule;
    const key = resolved && fromVirtual(resolved.resolvedFileName);
    // An unresolved specifier (a runtime-only helper) is a possibly shared
    // object. A missing lookup or an unmapped file is not understood.
    if (!cached || (resolved && !key)) {
      unknownLoader = true;
      return undefined;
    }
    return {
      key,
      fresh: !!resolved && freshExports(resolved),
      installed: !!resolved?.isExternalLibraryImport,
    };
  };
  const register = (
    symbol: ts.Symbol,
    specifier: ts.StringLiteralLike,
  ): void => {
    const found = provider(specifier);
    if (!found) return;
    loaderBindings.add(symbol);
    if (!found.fresh) shared.add(symbol);
    if (found.installed) installed.add(symbol);
    const key = found.key;
    if (!key) return;
    const prior = providers.get(key);
    if (prior) join(symbol, prior);
    else providers.set(key, symbol);
    if (key === path) unsafeProviders.add(key); // A self import shares exports.
    let module = checker.getSymbolAtLocation(specifier);
    if (module?.flags && module.flags & ts.SymbolFlags.Alias)
      module = checker.getAliasedSymbol(module);
    if (module) {
      const previous = moduleObjects.get(module);
      if (previous) possibleShares.push([symbol, previous]);
      else moduleObjects.set(module, symbol);
    }
    // An external module's namespace, with no export= callable/object value.
    // Existing target proof still decides its particular exported member.
    if (
      symbol.declarations?.length === 1 &&
      module?.declarations?.length &&
      module.declarations.every(
        (declaration) =>
          ts.isSourceFile(declaration) &&
          ts.isExternalModule(declaration) &&
          !declaration.statements.some(
            (statement) =>
              ts.isExportAssignment(statement) && statement.isExportEquals,
          ),
      )
    )
      eligible.add(symbol);
  };
  const collect = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name)
    ) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) locals.set(symbol, node.name);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const value = unwrap(node.initializer);
      if (ts.isIdentifier(value)) {
        const alias = localAlias(node.name),
          source = checker.getSymbolAtLocation(value);
        join(alias, source);
        if (alias && source) initialAliases.set(alias, source);
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const value = unwrap(node.right);
      if (ts.isIdentifier(value))
        join(localAlias(node.left), checker.getSymbolAtLocation(value));
    }
    if (
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const binding = node.importClause?.namedBindings;
      if (binding && ts.isNamespaceImport(binding)) {
        const symbol = checker.getSymbolAtLocation(binding.name);
        if (symbol) register(symbol, node.moduleSpecifier);
      } else if (node.importClause) {
        // A default or named import can hold another namespace object.
        const found = provider(node.moduleSpecifier);
        if (found?.key) unsafeProviders.add(found.key);
        if (found && !found.fresh) sharedEscape = true;
      }
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
        unknownLoader = true;
      if (isCommonJsRequire(node) || requireForm(node)) {
        loaders.add(node);
        const specifier = node.arguments[0];
        if (!specifier || !ts.isStringLiteralLike(specifier))
          unknownLoader = true;
        else {
          const holder = outer(node).parent;
          if (
            ts.isVariableDeclaration(holder) &&
            ts.isIdentifier(holder.name) &&
            holder.initializer &&
            unwrap(holder.initializer) === node
          ) {
            const symbol = checker.getSymbolAtLocation(holder.name);
            if (symbol) register(symbol, specifier);
          } else {
            // `var helper = require("x").name` reads one static member,
            // which may itself be a shared namespace object.
            const access = holder,
              declaration =
                ts.isPropertyAccessExpression(access) &&
                access.expression === outer(node)
                  ? outer(access).parent
                  : undefined;
            const member =
              declaration &&
              ts.isVariableDeclaration(declaration) &&
              ts.isIdentifier(declaration.name) &&
              declaration.initializer &&
              unwrap(declaration.initializer) === access
                ? checker.getSymbolAtLocation(declaration.name)
                : undefined;
            const found = provider(specifier);
            if (found?.key) unsafeProviders.add(found.key);
            if (found && !found.fresh) {
              if (member) {
                loaderBindings.add(member);
                shared.add(member);
              } else if (!ts.isExpressionStatement(holder)) sharedEscape = true;
            }
          }
        }
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require"
      )
        unknownLoader = true;
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  // Types and assignments add possible sharing only. They cannot establish
  // an origin for a parameter, factory result or rebound binding.
  for (const pair of possibleShares) join(...pair);
  for (const [symbol, node] of locals) {
    const identity = checker
      .getTypeOfSymbolAtLocation(symbol, node)
      .getSymbol();
    if (identity) join(symbol, moduleObjects.get(identity));
  }
  const sharing = [...shared];
  for (const symbol of sharing) join(symbol, sharing[0]);
  const namespaceRoots = new Set(
    [...providers.values(), ...loaderBindings].map(root),
  );
  const mark = (symbol: ts.Symbol | undefined) => {
    if (symbol) unsafe.add(root(symbol));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !loaders.has(node)) {
      const identity = checker.getTypeAtLocation(node).getSymbol();
      if (identity) mark(moduleObjects.get(identity));
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent,
        use = outer(node),
        owner = use.parent;
      // A loader exposed as a value, cache, alias or dynamic callee can reach
      // the same provider; no namespace in this file is then closed.
      if (
        node.text === "require" &&
        !(ts.isPropertyAccessExpression(parent) && parent.name === node)
      ) {
        if (
          !(
            ts.isCallExpression(owner) &&
            owner.expression === use &&
            loaders.has(owner)
          )
        )
          unknownLoader = true;
      }
      if (
        node.text === "module" &&
        !(ts.isPropertyAccessExpression(parent) && parent.name === node)
      ) {
        if (
          !(
            ts.isPropertyAccessExpression(owner) &&
            owner.expression === use &&
            (owner.name.text === "exports" ||
              (owner.name.text === "require" &&
                ts.isCallExpression(owner.parent) &&
                loaders.has(owner.parent)))
          )
        )
          unknownLoader = true;
      }
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : ts.isExportSpecifier(parent)
          ? checker.getExportSpecifierLocalTargetSymbol(parent)
          : checker.getSymbolAtLocation(node);
      if (symbol && namespaceRoots.has(root(symbol))) {
        if (syntax.getAssignmentTargetKind(node)) rebound.add(symbol);
        const declarationName =
          (ts.isVariableDeclaration(parent) ||
            ts.isNamespaceImport(parent) ||
            ts.isBindingElement(parent) ||
            ts.isParameter(parent)) &&
          parent.name === node;
        if (declarationName) {
          if (ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export)
            mark(symbol);
        } else if (
          (ts.isPropertyAccessExpression(owner) ||
            ts.isElementAccessExpression(owner)) &&
          owner.expression === use
        ) {
          const access = outer(owner),
            consumer = access.parent;
          const staticMember =
            ts.isPropertyAccessExpression(owner) ||
            ts.isStringLiteralLike(owner.argumentExpression);
          const methodCall =
            (ts.isCallExpression(consumer) && consumer.expression === access) ||
            (ts.isTaggedTemplateExpression(consumer) &&
              consumer.tag === access);
          const type = staticMember && checker.getTypeAtLocation(owner);
          if (
            !staticMember ||
            methodCall ||
            syntax.getAssignmentTargetKind(owner) ||
            ts.isDeleteExpression(consumer) ||
            !type ||
            (!type.getCallSignatures().length &&
              !type.getConstructSignatures().length)
          )
            mark(symbol);
        } else if (
          ts.isVariableDeclaration(owner) &&
          ts.isIdentifier(owner.name) &&
          localAlias(owner.name) !== undefined &&
          owner.initializer === use &&
          !(ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export)
        ) {
          // The direct identifier alias was joined in collect().
        } else if (
          ts.isBinaryExpression(owner) &&
          owner.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(owner.left) &&
          localAlias(owner.left) !== undefined &&
          unusedAssignment(owner) &&
          (owner.left === use || owner.right === use)
        ) {
          // Its unused result cannot expose the shared object. Binding writes
          // reject this alias, without invalidating the original namespace.
        } else if (
          loaderBindings.has(symbol) &&
          ts.isCallExpression(owner) &&
          owner.expression === use
        ) {
          // A plain call passes neither this binding nor a receiver. Were
          // the object an eligible namespace, which its module declares
          // without call signatures, the call would throw before running.
          // Its arguments are uses checked on their own.
        } else if (
          !ts.isTypeOfExpression(owner) &&
          !ts.isVoidExpression(owner) &&
          !ts.isTypeQueryNode(owner) &&
          !ts.isQualifiedName(owner)
        )
          mark(symbol);
      }
    }
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "require") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "require")
    ) {
      const use = outer(node);
      if (
        !(
          ts.isCallExpression(use.parent) &&
          use.parent.expression === use &&
          loaders.has(use.parent)
        )
      )
        unknownLoader = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const key of unsafeProviders) mark(providers.get(key));
  if (sharedEscape) mark(sharing[0]);
  // Follow directed initializers only. The invalidation union cannot prove
  // origins: assigning alias = other must not certify other's origin.
  const positiveSymbols = new Set(
    [...eligible].filter(
      (symbol) => installed.has(symbol) && !rebound.has(symbol),
    ),
  );
  const dependents = new Map<ts.Symbol, ts.Symbol[]>();
  for (const [alias, source] of initialAliases) {
    const children = dependents.get(source) ?? [];
    children.push(alias);
    dependents.set(source, children);
  }
  const pending = [...positiveSymbols];
  for (let i = 0; i < pending.length; i++)
    for (const alias of dependents.get(pending[i]!) ?? [])
      if (!rebound.has(alias) && !positiveSymbols.has(alias)) {
        positiveSymbols.add(alias);
        pending.push(alias);
      }
  return (expression) => {
    const value = unwrap(expression);
    if (!ts.isIdentifier(value) || unknownLoader) return false;
    const symbol = checker.getSymbolAtLocation(value);
    return (
      !!symbol &&
      positiveSymbols.has(symbol) &&
      !unsafe.has(root(symbol)) &&
      !rebound.has(symbol)
    );
  };
}
