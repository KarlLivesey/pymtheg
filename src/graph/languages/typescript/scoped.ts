// SPDX-License-Identifier: MIT
/**
 * What other files' analysis can read of one file, for a re-index that
 * extracts only the edited file (C-38). Two descriptions, each free of
 * positions and comments, are compared between the file's previous and
 * current text:
 *
 * - the syntactic surface: the file's tokens with every function body left
 *   out (so every declaration, signature, initialiser, alias, interface and
 *   enum outside bodies, and JSDoc, which types JavaScript), and, from inside
 *   bodies, what the module's whole-program scans read without the checker:
 *   module references, returned values, writes, declaration initialisers;
 *   plus the hashbang and the module's CommonJS test;
 * - the checker surface: the type the checker infers for each declaration
 *   outside function bodies that has no written type, as it prints it,
 *   which is what a body edit can change of what other files read (an
 *   inferred return type, for one). A written type is in the tokens.
 *
 * Equal descriptions in every program that loads the file mean another
 * file's extraction cannot tell the two texts apart, apart from the file's
 * own declaration positions (`rekey`). Anything the descriptions do not
 * cover makes them `undefined`: the caller then runs the full analysis.
 */
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import type { Json, ParseResult, SymbolDraft } from "../../types.js";

const syntax = ts as typeof ts & {
  getAssignmentTargetKind(node: ts.Node): number;
};

/**
 * Tests only: surface parts left out, to show that each program-wide
 * reader's contribution is needed (test/graph-typescript-readers.test.mjs).
 */
export const surfaceTesting = { omit: new Set<string>() };

/** The body blocks of function-like nodes in `node` (itself included), outermost only. */
function bodiesWithin(node: ts.Node): ts.Block[] {
  const found: ts.Block[] = [];
  const visit = (child: ts.Node): void => {
    if (
      ts.isFunctionLike(child) &&
      "body" in child &&
      child.body &&
      ts.isBlock(child.body as ts.Node)
    ) {
      found.push(child.body as ts.Block);
      return;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * A node's tokens, comments left out (JSDoc kept), with the bodies of the
 * functions inside it (itself included) shown as `{}` unless `everything`.
 */
function tokens(
  node: ts.Node,
  source: ts.SourceFile,
  everything = false,
): string {
  const bodies = new Set<ts.Node>(everything ? [] : bodiesWithin(node));
  const out: string[] = [];
  const visit = (child: ts.Node): void => {
    if (bodies.has(child)) {
      out.push("{}");
      return;
    }
    if (ts.isJSDoc(child)) {
      out.push(child.getText(source));
      return;
    }
    const children = child.getChildren(source);
    if (!children.length) {
      if (child.kind !== ts.SyntaxKind.EndOfFileToken)
        out.push(child.getText(source));
      return;
    }
    for (const item of children) visit(item);
  };
  visit(node);
  return out.join(" ");
}

const declarationFile = (path: string) => /\.d\.[cm]?ts$/.test(path);

const scriptKind = (path: string): ts.ScriptKind =>
  path.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : path.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(path)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

/**
 * The syntactic surface of one file's text, or undefined when the file can
 * declare or augment anything outside itself (a declaration file, `declare
 * global`, `declare module`).
 */
export function syntacticSurface(
  path: string,
  text: string,
): string | undefined {
  if (declarationFile(path)) return undefined;
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path),
  );
  const parts: string[] = [];
  /** One record of a named part (PROGRAM_READERS names the parts). */
  const add = (part: SurfacePart, text: string) => {
    if (!surfaceTesting.omit.has(part)) parts.push(`${part} ${text}`);
  };
  add("hashbang", /^#!.*/.exec(text)?.[0] ?? "");
  // The module's own test of a CommonJS file (index.ts `moduleKind`).
  add(
    "commonjs",
    String(/(^|[^.\w$])(module\.exports|exports\.[\w$]+)\s*=/.test(text)),
  );
  for (const reference of source.referencedFiles)
    add("path", reference.fileName);
  for (const reference of source.typeReferenceDirectives)
    add("types", `${reference.fileName} ${reference.resolutionMode ?? ""}`);
  for (const reference of source.libReferenceDirectives)
    add("lib", reference.fileName);
  // Comment pragmas the compiler reads (`@jsxImportSource`, `@jsx`,
  // `@jsxFrag`, `@jsxRuntime`, `@ts-nocheck`): a block comment that is
  // not JSDoc can still add a file to the program.
  for (const [name, value] of (
    source as ts.SourceFile & { pragmas?: Map<string, unknown> }
  ).pragmas ?? [])
    for (const one of [value].flat())
      add(
        "pragma",
        `${name} ${JSON.stringify((one as { arguments?: unknown }).arguments ?? null)}`,
      );
  let open = true;
  // Inside function bodies: what the whole-program scans read
  // (object-producers.ts, extract.ts, global-types.ts) without the checker.
  const visit = (node: ts.Node): void => {
    if (!open) return;
    if (
      ts.isModuleDeclaration(node) &&
      (ts.isStringLiteral(node.name) ||
        node.flags & ts.NodeFlags.GlobalAugmentation)
    ) {
      // An ambient module or a global augmentation reaches other files.
      open = false;
      return;
    }
    if (ts.isImportTypeNode(node))
      add("import-type", tokens(node.argument, source));
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        isDynamicImportCallee(callee) ||
        (ts.isIdentifier(callee) && callee.text === "require")
      )
        add("call-module", tokens(node, source));
      else if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        (callee.expression.text === "Object" ||
          callee.expression.text === "Reflect")
      )
        add("reflect", tokens(node, source));
    } else if (ts.isReturnStatement(node))
      add("return", node.expression ? tokens(node.expression, source) : "");
    else if (ts.isArrowFunction(node) && !ts.isBlock(node.body))
      add("arrow", tokens(node.body, source));
    else if (ts.isVariableDeclaration(node) && node.initializer)
      add(
        "initializer",
        `${tokens(node.name, source)} = ${tokens(node.initializer, source)}`,
      );
    else if (ts.isDeleteExpression(node))
      add("delete", tokens(node.expression, source));
    // An assignment, with its value: object-producers.ts follows a binding
    // or property through the values assigned to it (`binding`,
    // `knownWrites`), from every file of the program.
    else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      add("assign", tokens(node, source));
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      syntax.getAssignmentTargetKind(node)
    )
      add(
        "write",
        `${syntax.getAssignmentTargetKind(node)} ${tokens(node, source)}`,
      );
    // Names the program-wide Node evidence probe reads from every file
    // (extract.ts): an unbound `process`, `__dirname`, `__filename` or
    // CommonJS `require` anywhere adds Node's library targets to every
    // file of the program.
    if (
      ts.isIdentifier(node) &&
      ["process", "__dirname", "__filename", "require"].includes(node.text)
    )
      add("node-name", node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!open) return undefined;
  // Outside function bodies: every token. In a JavaScript file every token
  // and every JSDoc, bodies included: the binder declares members from
  // statements inside bodies there (`this.x =`, expando and CommonJS
  // assignments, `Object.defineProperty`, JSDoc tags), so any token change
  // in a body is a change of what other files can read.
  const javascript =
    scriptKind(path) === ts.ScriptKind.JS ||
    scriptKind(path) === ts.ScriptKind.JSX;
  add(javascript ? "all" : "shallow", tokens(source, source, javascript));
  return parts.join("\n");
}

/** C-41 may read any use of an imported value, including a use in a body. */
export function receiverSurface(path: string, text: string): string {
  return surfaceTesting.omit.has("receiver")
    ? ""
    : wholeFileSurface(path, text);
}

export function wholeFileSurface(path: string, text: string): string {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path),
  );
  // Keep the tree as well as the token spellings. A line break can change
  // the parse without changing the flattened sequence of tokens.
  const parts: (number | string)[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJSDoc(node)) {
      parts.push(node.kind, node.getText(source));
      return;
    }
    const children = node.getChildren(source);
    parts.push(node.kind, children.length);
    if (children.length === 0) parts.push(node.getText(source));
    else for (const child of children) visit(child);
  };
  visit(source);
  return JSON.stringify(parts);
}

/**
 * Every place where the TypeScript module, producing one file's result, reads
 * other files other than through the checker: a loop over a program's source
 * files, its resolved modules or type directives, or a cache keyed by
 * program or checker. Each such line in the module carries a
 * `// program-reader: <name>` marker naming its entry here, and
 * test/graph-typescript-readers.test.mjs fails on an unmarked one, so a new
 * reader cannot be added without saying what the scoped path compares for it.
 * `surface` lists the parts of the edited file's surfaces that hold
 * everything the reader reads of it (values, not only targets); `declines`
 * says when the scoped path is not used because of it; `outside` says why
 * the edited file's text cannot reach it.
 */
export const PROGRAM_READERS: Record<
  string,
  {
    where: string;
    reads: string;
    feeds: string;
    surface?: readonly SurfacePart[];
    declines?: string;
    outside?: string;
  }
> = {
  "receiver-arms": {
    where:
      "extract.ts receiverReaders; receiver-arms.ts memberWrites and programImports",
    reads: "receiver producers and the uses of values throughout the program",
    feeds: "literal member call targets and the shared receiver walk cache",
    surface: ["receiver"],
    declines:
      "another file in a loading program walks receivers and the edited file changes tokens or also walks receivers",
  },
  "assumed-workspace-entry": {
    where: "index.ts assumedDependents, declaringFiles and differential",
    reads:
      "the reverse import and reference graph and declarations made visible only by an assumed workspace entry",
    feeds: "the files checked without the assumed entry",
    declines: "a loading program uses an assumed workspace entry",
  },
  "object-producers": {
    where:
      "object-producers.ts knownWrites, returned, binding; extract.ts producerReaders",
    reads:
      "every file's writes with their values (assignments, ++, for-of, destructuring), property writes, Object.assign/defineProperty/Reflect.set, delete, returns and whether a function's end is reachable, initialisers and binding defaults, function declarations",
    feeds:
      "another file's object-literal member links (candidates, unverified)",
    surface: [
      "write",
      "assign",
      "reflect",
      "delete",
      "return",
      "arrow",
      "initializer",
      "implicit-return",
      "shallow",
    ],
    declines:
      "the edited file makes a lookup the depth limit or a cycle cut (its answers depend on order)",
  },
  "node-evidence": {
    where: "extract.ts programNodeEvidence",
    reads:
      "every file's hashbang, import and export specifiers, require and import() calls, import types, and unbound process, __dirname, __filename and require",
    feeds: "whether every file of the program gets Node's library targets",
    surface: ["hashbang", "shallow", "call-module", "import-type", "node-name"],
  },
  "global-types": {
    where: "global-types.ts programTypes",
    reads:
      "every file's /// <reference> directives and hashbang, the program's resolved type directives",
    feeds: "which test-framework and runtime globals the program has",
    surface: ["types", "path", "lib", "hashbang"],
  },
  "test-setups": {
    where: "extract.ts programTestSetups",
    reads:
      "every file's side-effect imports (top-level statements) and require calls",
    feeds: "the test framework units of bare test globals",
    surface: ["shallow", "call-module"],
  },
  "test-globals": {
    where: "extract.ts capturedTestGlobals",
    reads: "the declarations of installed test-framework packages",
    feeds: "the library targets of test globals",
    outside: "only installed declaration files, never a checkout source",
  },
  "typings-conflicts": {
    where: "extract.ts declarationCheckers, unitConflictsByProgram",
    reads: "the installed declaration files' globals and compiler diagnostics",
    feeds: "whether library targets from multiple typings units conflict",
    surface: ["inferred", "shallow"],
    outside: "the scan reads installed declaration files only",
  },
  "module-resolution": {
    where:
      "workspace-entries.ts entryProvenance; global-types.ts resolved type directives",
    reads: "the program's resolved modules and type directives",
    feeds: "unbuilt-entry provenance, library units",
    surface: ["shallow", "call-module", "import-type", "path", "types"],
  },
  "failed-file-walk": {
    where:
      "taint.ts walk and checker state; taint-retry.ts saved stops; extract.ts judges; judge.ts program budgets; index.ts failed-file summary",
    reads:
      "every valid file's declarations and what they refer to, toward failed files, and the program's unseen paths",
    feeds:
      "invalid-code and taint reasons, with a bounded sample for unknown dependence",
    declines:
      "a loading program reads a nonquiet failure, reaches a taint limit, or reads a failed file and the edit changes syntax; also the edited file uses the structural judge or a dependence graph",
  },
  "instantiation-bound": {
    where: "checker-bound.ts boundFor",
    reads: "the per-call instantiation bound a test sets for a checker",
    feeds:
      "where warm-up and failed-file walk calls stop (warm-up and failed-file-walk cover the outcomes)",
    outside: "a number per checker; it reads no file",
  },
  "taint-observation": {
    where: "taint.ts walk diagnostics",
    reads: "the program's captured files for size and failure counts",
    feeds: "the taint walk's diagnostic log",
    outside: "observation only; no graph decision reads the log",
  },
  "default-lib": {
    where: "judge.ts globalInterface",
    reads: "the compiler's default library files",
    feeds: "container element types in the failed-file judge",
    outside: "default library files only",
  },
  "warm-up": {
    where: "index.ts warmProgram",
    reads: "every file through the checker, in program order",
    feeds: "the checker's caches (the order W2-D fixes)",
    surface: ["inferred"],
  },
  "checker-caches": {
    where: "global-types.ts receiverCache",
    reads: "the checker's types of receivers",
    feeds: "Node library receivers",
    surface: ["inferred"],
  },
  "own-file": {
    where: "index.ts failNonReturning, the syntactic diagnostics pass",
    reads: "each file's own flow graph and syntax",
    feeds: "that file's own failure",
    declines: "the edited file's failures change (new failures)",
  },
  "compiler-limits": {
    where: "index.ts the stack-limit and binder reproduction",
    reads: "which file the binder was in when the compiler stopped",
    feeds: "a compiler-limit failure",
    declines:
      "a program reached a compiler limit (a stored result it cannot stand on)",
  },
  renames: {
    where: "index.ts the free require/module renames",
    reads: "each file's free require and module names",
    feeds: "the neutral program for the bundler assumption",
    declines: "the edited file is renamed for the compiler",
  },
  "fresh-names": {
    where: "extract.ts namedPrograms and setKeyNames",
    reads: "the fresh compiler names registered on each source file",
    feeds: "keys in the source's original spelling",
    declines: "the old and new texts lead to different fresh names",
  },
  "loaded-by": {
    where: "index.ts loadedBy",
    reads: "which files each program loads",
    feeds: "the stored loadedBy of every result",
    declines: "the loading programs are unknown or change",
  },
};

/** The named parts of the two surfaces (see PROGRAM_READERS). */
export type SurfacePart =
  | "hashbang"
  | "commonjs"
  | "path"
  | "types"
  | "lib"
  | "pragma"
  | "import-type"
  | "call-module"
  | "reflect"
  | "return"
  | "arrow"
  | "initializer"
  | "delete"
  | "assign"
  | "write"
  | "node-name"
  | "shallow"
  | "all"
  | "receiver"
  | "inferred"
  | "implicit-return";

/** Nodes the checker surface reads per program before it gives up (counted). */
export const SURFACE_STEPS = 200_000;

/**
 * The checker surface of `fileName` in `program`: the printed inferred type
 * of every declaration outside function bodies without a written type (the
 * return type of each signature, the type of each variable, property,
 * parameter, binding and object member), in source order. Undefined when the file is a script (its declarations are
 * global), when the checker exhausts its stack, or past SURFACE_STEPS.
 */
export function checkerSurface(
  program: ts.Program,
  checker: ts.TypeChecker,
  fileName: string,
  steps = SURFACE_STEPS,
): string | undefined {
  const source = program.getSourceFile(fileName);
  if (!source || !checker.getSymbolAtLocation(source)) return undefined;
  const flags =
    ts.TypeFormatFlags.NoTruncation |
    ts.TypeFormatFlags.UseFullyQualifiedType |
    ts.TypeFormatFlags.UseStructuralFallback;
  const out: string[] = [];
  let left = steps;
  const step = () => {
    if (--left < 0) throw new SurfaceLimit();
  };
  /** Where a declaration is, or a refusal when a body of this file holds it. */
  const where = (declaration: ts.Node): string => {
    if (declaration.getSourceFile() !== source)
      return `${declaration.getSourceFile().fileName}@${declaration.pos}`;
    // A named declaration inside a function body (a local class, interface,
    // enum, type alias or function): its printed name can stand for
    // different declarations, and its members are not compared (C-38
    // review). An anonymous one (an object or type literal, a function or
    // arrow expression, their members) is described here by its place, and
    // `reach` compares its members and signatures.
    if (inBody(declaration) && !structural(declaration))
      throw new SurfaceLimit();
    return `here:${placeOf(declaration)}`;
  };
  const seen = new Set<ts.Type>();
  /**
   * The declarations a type reaches: its symbol and alias, type arguments,
   * union and intersection members, signatures, base types, and for a type
   * this file declares or an anonymous type, its properties.
   */
  const reach = (type: ts.Type, into: string[]): void => {
    if (seen.has(type)) return;
    seen.add(type);
    step();
    const symbols = [type.aliasSymbol, type.getSymbol()].filter(
      (symbol): symbol is ts.Symbol => !!symbol,
    );
    for (const symbol of symbols)
      for (const declaration of symbol.declarations ?? [])
        into.push(where(declaration));
    for (const argument of type.aliasTypeArguments ?? []) reach(argument, into);
    if (type.isUnionOrIntersection())
      for (const part of type.types) reach(part, into);
    if (!(type.flags & ts.TypeFlags.Object)) return;
    const object = type as ts.ObjectType;
    if (object.objectFlags & ts.ObjectFlags.Reference)
      for (const argument of checker.getTypeArguments(type as ts.TypeReference))
        reach(argument, into);
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
      for (const signature of checker.getSignaturesOfType(type, kind)) {
        step();
        if (signature.declaration) into.push(where(signature.declaration));
        for (const parameter of signature.parameters)
          reach(checker.getTypeOfSymbol(parameter), into);
        if (signature.thisParameter)
          reach(checker.getTypeOfSymbol(signature.thisParameter), into);
        reach(checker.getReturnTypeOfSignature(signature), into);
        // An inferred type predicate (`x is A`, TypeScript 5.5) narrows the
        // caller's argument; its type is not part of the return type.
        const predicate = checker.getTypePredicateOfSignature(signature);
        if (predicate) {
          into.push(
            `predicate:${predicate.kind}:${predicate.parameterIndex ?? ""}`,
          );
          if (predicate.type) reach(predicate.type, into);
        }
      }
    const declaredHere = symbols.some((symbol) =>
      symbol.declarations?.some((d) => d.getSourceFile() === source),
    );
    if (!declaredHere && symbols.length) return;
    if (object.objectFlags & (ts.ObjectFlags.Class | ts.ObjectFlags.Interface))
      for (const base of checker.getBaseTypes(type as ts.InterfaceType) ?? [])
        reach(base, into);
    for (const property of checker.getPropertiesOfType(type)) {
      step();
      for (const declaration of property.declarations ?? [])
        into.push(where(declaration));
      reach(checker.getTypeOfSymbol(property), into);
    }
    // Index signatures: `{ [k: string]: Local }` reaches `Local`.
    for (const info of checker.getIndexInfosOfType(type)) {
      step();
      if (info.declaration) into.push(where(info.declaration));
      reach(info.keyType, into);
      reach(info.type, into);
    }
  };
  /** A type as printed, with the declarations it reaches. */
  const describe = (type: ts.Type): string => {
    const printed = checker.typeToString(type, undefined, flags);
    // With NoTruncation the printer elides only a cycle, a type already
    // printed further out (as `any`; reach() still walks it), or past a
    // million characters, where the text is also cut and ends in `...`.
    // That last is not a proof of anything. A `...` inside the text is a
    // rest parameter, a spread binding or a variadic tuple.
    // The printer stops expanding once its own length estimate passes a
    // million characters; the text can then be shorter than that and need
    // not end in `...`. Half that is far above any measured type.
    if (printed.length >= 500_000 || printed.endsWith("..."))
      throw new SurfaceLimit();
    const reached: string[] = [];
    reach(type, reached);
    return `${printed} {${reached.join(" ")}}`;
  };
  /**
   * What a signature tells callers beyond its parameters' written types: its
   * return type, its type predicate (inferred for a function returning a
   * boolean, TypeScript 5.5: `x is A`, with the narrowed type and what it
   * reaches) and its `this` type.
   */
  const signatureFacts = (signature: ts.Signature): string => {
    const parts = [describe(checker.getReturnTypeOfSignature(signature))];
    const predicate = checker.getTypePredicateOfSignature(signature);
    if (predicate)
      parts.push(
        `predicate ${predicate.kind} ${predicate.parameterIndex ?? ""} ${predicate.parameterName ?? ""} ${predicate.type ? describe(predicate.type) : ""}`,
      );
    if (signature.thisParameter)
      parts.push(
        `this ${describe(checker.getTypeOfSymbol(signature.thisParameter))}`,
      );
    return parts.join(" ");
  };
  const visit = (node: ts.Node): void => {
    if (--left < 0) throw new SurfaceLimit();
    if (ts.isFunctionLike(node)) {
      const signature = checker.getSignatureFromDeclaration(
        node as ts.SignatureDeclaration,
      );
      if (signature && !annotated(node))
        out.push(`${ts.SyntaxKind[node.kind]} ${signatureFacts(signature)}`);
      // Its parameters and type parameters, not its body.
      for (const parameter of (node as ts.SignatureDeclaration).parameters)
        visit(parameter);
      return;
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      node.name &&
      !annotated(node)
    )
      out.push(
        `${ts.SyntaxKind[node.kind]} ${describe(checker.getTypeAtLocation(node.name))}`,
      );
    ts.forEachChild(node, visit);
  };
  /**
   * Whether each function's end is reachable, as the binder decides it
   * (`HasImplicitReturn`): object-producers.ts reads it from every file of
   * the program (`returned`: an implicit return contributes `undefined`),
   * and an edit inside a body (a trailing `throw` replaced by a call) can
   * change it.
   */
  const implicitReturns = (node: ts.Node): void => {
    step();
    if (ts.isFunctionLike(node) && (node as { body?: ts.Node }).body)
      out.push(
        `implicit-return ${placeOf(node)} ${!!(node.flags & ts.NodeFlags.HasImplicitReturn)}`,
      );
    ts.forEachChild(node, implicitReturns);
  };
  try {
    visit(source);
    if (!surfaceTesting.omit.has("implicit-return")) implicitReturns(source);
  } catch (error) {
    if (error instanceof SurfaceLimit || error instanceof RangeError)
      return undefined;
    throw error;
  }
  return out.join("\n");
}

class SurfaceLimit extends Error {}

/**
 * A declaration's place in its file without positions: its named ancestors,
 * and for unnamed ones the kind and the index among siblings of that kind.
 */
function placeOf(node: ts.Node): string {
  const parts: string[] = [];
  for (let at: ts.Node | undefined = node; at && !ts.isSourceFile(at); ) {
    const parent: ts.Node | undefined = at.parent;
    const name = (at as ts.NamedDeclaration).name;
    const kind = ts.SyntaxKind[at.kind];
    if (
      name &&
      (ts.isIdentifier(name) ||
        ts.isPrivateIdentifier(name) ||
        ts.isStringLiteralLike(name) ||
        ts.isNumericLiteral(name))
    )
      parts.push(`${kind}:${name.text}`);
    else {
      let index = 0;
      if (parent) {
        let seen = 0;
        const target = at;
        ts.forEachChild(parent, (child) => {
          if (child === target) index = seen;
          if (child.kind === target.kind) seen++;
        });
      }
      parts.push(`${kind}#${index}`);
    }
    at = parent;
  }
  return parts.reverse().join("/");
}

/**
 * An anonymous declaration, which `reach` compares by its members and
 * signatures: an object or type literal and their members, a function or
 * arrow expression, a parameter of one.
 */
function structural(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ((ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
      ts.isObjectLiteralExpression(parent)) ||
    // Anonymous types written in a body (`x as T & { clear: () => void }`).
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorTypeNode(node) ||
    ts.isMappedTypeNode(node) ||
    ((ts.isPropertySignature(node) ||
      ts.isMethodSignature(node) ||
      ts.isCallSignatureDeclaration(node) ||
      ts.isConstructSignatureDeclaration(node) ||
      ts.isIndexSignatureDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
      ts.isTypeLiteralNode(parent)) ||
    // A parameter or type parameter of an anonymous signature.
    ((ts.isParameter(node) || ts.isTypeParameterDeclaration(node)) &&
      structural(parent)) ||
    // An expando member (`run.flush = () => {}`, excalidraw's `debounce`): a
    // property of the function's anonymous type, compared as one.
    expando(node) ||
    ((ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
      expando(parent) &&
      (parent as ts.BinaryExpression).left === node)
  );
}

/** Whether `node` is an assignment `x.name = value` (an expando's declaration). */
function expando(node: ts.Node): boolean {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (ts.isPropertyAccessExpression(node.left) ||
      ts.isElementAccessExpression(node.left))
  );
}

/** Whether a node is inside the body of a function (a block or an expression). */
function inBody(node: ts.Node): boolean {
  return !!ts.findAncestor(
    node.parent,
    (at) =>
      !!at.parent &&
      ts.isFunctionLike(at.parent) &&
      (at.parent as { body?: ts.Node }).body === at,
  );
}

/**
 * Whether a declaration's type is written out (a type annotation, or a
 * JSDoc type in a JavaScript file): its tokens are then in the syntactic
 * surface, and only an inferred type needs the checker.
 */
function annotated(node: ts.Node): boolean {
  if ((node as { type?: ts.Node }).type) return true;
  if (ts.isFunctionLike(node)) return !!ts.getJSDocReturnType(node);
  return !!ts.getJSDocType(node);
}

/**
 * Old symbol key to new for one file whose declarations moved: the same
 * identities in the same order (the store's symbol IDs are identity and
 * ordinal). Undefined when the two symbol lists do not pair up.
 */
export function rekey(
  before: readonly SymbolDraft[],
  after: readonly SymbolDraft[],
): Map<string, string> | undefined {
  if (before.length !== after.length) return undefined;
  const map = new Map<string, string>();
  const queue = new Map<string, SymbolDraft[]>();
  for (const symbol of after)
    queue.set(symbol.identity, [...(queue.get(symbol.identity) ?? []), symbol]);
  for (const symbol of before) {
    const next = queue.get(symbol.identity)?.shift();
    if (!next || next.kind !== symbol.kind) return undefined;
    map.set(symbol.key, next.key);
  }
  return map;
}

/**
 * A result with every target fact into `file` moved to its new key, the
 * same object when nothing moved, or undefined when a target names a key
 * the map does not know.
 */
export function moveTargets(
  result: ParseResult,
  file: string,
  keys: ReadonlyMap<string, string>,
): ParseResult | undefined {
  let moved = false;
  let unknown = false;
  const visit = (value: Json): Json => {
    if (Array.isArray(value)) return value.map(visit);
    if (value === null || typeof value !== "object") return value;
    const record = value as { [key: string]: Json };
    if (record.file === file && typeof record.key === "string") {
      const key = keys.get(record.key);
      if (key === undefined) {
        unknown = true;
        return value;
      }
      if (key === record.key) return value;
      moved = true;
      return { ...record, key };
    }
    let changed = false;
    const next: { [key: string]: Json } = {};
    for (const [name, item] of Object.entries(record)) {
      const visited = visit(item);
      if (visited !== item) changed = true;
      next[name] = visited;
    }
    return changed ? next : value;
  };
  const links = result.links.map((link) =>
    link.data === undefined ? link : { ...link, data: visit(link.data) },
  );
  if (unknown) return undefined;
  return moved ? { ...result, links } : result;
}
