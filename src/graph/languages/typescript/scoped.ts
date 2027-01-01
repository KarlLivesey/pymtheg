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
import { writeKind } from "./written-to.js";
import { bodiesWithin } from "./function-bodies.js";
import { inModule } from "./scoped-contained.js";
import ts from "typescript";
import { parseWithinLimit, parsedWithinLimit } from "./nesting-limit.js";
import { NODE_NAMES } from "./extract-context.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { isLeftOut } from "./minified.js";
import { walkedFile } from "./symbols-walk.js";
import type { Json, ParseResult, SymbolDraft } from "../../types.js";
import { declaredFromBody } from "./scoped-checker.js";
import { surfaceTesting, type SurfacePart } from "./scoped-readers.js";

export { checkerSurface, SURFACE_STEPS } from "./scoped-checker.js";
export {
  PROGRAM_READERS,
  surfaceTesting,
  type SurfacePart,
} from "./scoped-readers.js";

const syntax = ts as typeof ts & {
  bindSourceFile?: (file: ts.SourceFile, options: ts.CompilerOptions) => void;
};
if (!syntax.bindSourceFile)
  throw Error("The pinned TypeScript compiler no longer exposes its binder");

/**
 * The values a bound node declares, by name, each with what a scan reads of
 * its declaration: whether it is constant, and the only one. The binder keeps
 * a name that begins with two underscores under another one: only here are its
 * names read, and given as an identifier's `text` has them.
 */
function declaredValues(node: ts.Node): Map<string, string> {
  const found = new Map<string, string>();
  const { locals } = node as { locals?: ReadonlyMap<ts.__String, ts.Symbol> };
  for (const [name, { flags, declarations = [] }] of locals ?? [])
    if (flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))
      found.set(
        ts.unescapeLeadingUnderscores(name),
        `${flags} ${declarations.map((item) => ts.getCombinedNodeFlags(item) & ts.NodeFlags.BlockScoped).join()}`,
      );
  if (
    (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
    node.name
  ) {
    const own = node.name.text;
    if (!found.has(own)) found.set(own, "own name");
  }
  return found;
}

/**
 * A node's tokens, comments left out (JSDoc kept), with the bodies of the
 * functions inside it (itself included) shown as `{}`.
 */
function tokens(node: ts.Node, source: ts.SourceFile): string {
  const bodies = new Set<ts.Node>(bodiesWithin(node));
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

/** What an assignment declares: its left side, or a call's object and key. */
const assignedTarget = (node: ts.Node): ts.Node =>
  ts.isBinaryExpression(node) ? node.left : node;

/** What can be written to. */
const isWriteTarget = (node: ts.Node) =>
  ts.isIdentifier(node) ||
  ts.isPropertyAccessExpression(node) ||
  ts.isElementAccessExpression(node);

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
 * A file's text parsed as the surfaces below read it, once for all of
 * them (the first binds it); undefined past the nesting limit (nesting-limit.ts).
 */
export function surfaceSource(
  path: string,
  text: string,
): ts.SourceFile | undefined {
  const parsed = parseWithinLimit(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path),
  );
  return "source" in parsed ? parsed.source : undefined;
}
/** `surfaceSource`, failing with `NestingLimit` past the limit. */
const readSurface = (path: string, text: string) =>
  parsedWithinLimit(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));

/**
 * The syntactic surface of one file's text, or undefined when the file can
 * declare or augment anything outside itself (a declaration file, `declare
 * global`, `declare module`).
 */
export function syntacticSurface(
  path: string,
  text: string,
  parsed?: ts.SourceFile,
): string | undefined {
  return surfaceParts(path, text, parsed)
    ?.map(([part, value]) => `${part} ${value}`)
    .join("\n");
}

/**
 * The parts only the extraction of a file that imports this one reads (its
 * declarations, through the checker), or the object-producer lookups
 * (object-producers.ts), which follow values from any file: a scoped
 * analysis that extracts every file that can see the edited file again
 * stands on the rest when no other file's extraction looked up producers.
 */
const READ_BY_DEPENDENTS = new Set<SurfacePart>([
  "own-write",
  "shallow",
  "member",
  "jsdoc",
  "arguments",
  "left-out",
  "write",
  "assign",
  "reflect",
  "delete",
  "return",
  "arrow",
  "initializer",
  "scope",
]);

/**
 * The syntactic surface without the parts in READ_BY_DEPENDENTS, with the
 * module specifiers of its imports and exports (which the whole-program
 * scans read from the tokens outside bodies), or undefined when the file
 * is not a module: what files that cannot see the file read of it.
 */
export function outsideDependentsSurface(
  path: string,
  text: string,
  parsed?: ts.SourceFile,
): string | undefined {
  const source = parsed ?? readSurface(path, text);
  const parts = surfaceParts(path, text, source);
  if (!parts || !ts.isExternalModule(source)) return undefined;
  const specifiers = new Set<string>();
  for (const statement of source.statements) {
    const specifier =
      ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
        ? statement.moduleSpecifier
        : ts.isImportEqualsDeclaration(statement) &&
            ts.isExternalModuleReference(statement.moduleReference)
          ? statement.moduleReference.expression
          : undefined;
    if (specifier) specifiers.add(tokens(specifier, source));
  }
  return JSON.stringify([
    parts.filter(([part]) => !READ_BY_DEPENDENTS.has(part)),
    [...specifiers].sort(),
  ]);
}

/**
 * The parts inside function bodies that other files read only through the
 * checker (scoped-checker.ts compares what it tells them) and in object-
 * producer lookups: files whose lookups read it are analysed with it.
 */
const INSIDE_BODIES = new Set<SurfacePart>([
  "own-write",
  "return",
  "arrow",
  "initializer",
  "scope",
  "implicit-return",
]);
/** Whether two texts' syntactic surfaces differ in those parts alone. */
export function sameOutsideBodies(
  path: string,
  before: { text: string; parsed: ts.SourceFile },
  after: { text: string; parsed: ts.SourceFile },
): boolean {
  const outside = ({ text, parsed }: typeof before) =>
    surfaceParts(path, text, parsed)?.filter(
      ([part]) => !INSIDE_BODIES.has(part),
    );
  const [left, right] = [outside(before), outside(after)];
  return !!left && JSON.stringify(left) === JSON.stringify(right);
}

/** The parts of a file's writes that receiver walks and object-producer
 * lookups scan every file for. Not those to a name that its own function or
 * its module declares: who asks for it comes there first, and notes that. */
const SCANNED_WRITES = new Set<SurfacePart>([
  "write",
  "assign",
  "reflect",
  "delete",
]);

/** A file's writes, each in the scopes that declare a name written in one of
 * them: these decide whose variable it is. */
function scannedWrites(path: string, text: string, source: ts.SourceFile) {
  const names = new Set<string>();
  const parts = surfaceParts(path, text, source, names);
  const kept: string[][] = [];
  /** Whether each open scope declares such a name. */
  const open: boolean[] = [];
  for (const [part, text] of parts ?? []) {
    if (SCANNED_WRITES.has(part)) kept.push([part, text]);
    else if (part === "scope" && text === "end") {
      if (open.pop()) kept.push([text]);
    } else if (part === "scope") {
      const own = text
        .split(" ")
        .filter((value) => names.has(value.split(",")[0]!));
      open.push(own.length > 0);
      if (own.length) kept.push(own);
    }
  }
  return kept;
}

/**
 * What a receiver walk or an object-producer lookup in any other file may find
 * in this one without having read it before (the program-wide writes and import
 * index): its writes, and its import and export declarations.
 */
export function scannedSurface(
  path: string,
  text: string,
  source: ts.SourceFile,
): string {
  return JSON.stringify([
    scannedWrites(path, text, source),
    source.statements
      .filter(
        (statement) =>
          ts.isImportDeclaration(statement) ||
          ts.isImportEqualsDeclaration(statement) ||
          ts.isExportDeclaration(statement),
      )
      .map((statement) => tokens(statement, source)),
  ]);
}

/** The named parts of the syntactic surface, in order (see above). */
function surfaceParts(
  path: string,
  text: string,
  parsed?: ts.SourceFile,
  /** Takes every name in what is written to: an assignment's value is read in
   * this file. */
  written?: Set<string>,
): [SurfacePart, string][] | undefined {
  if (declarationFile(path)) return undefined;
  const source = parsed ?? readSurface(path, text);
  const parts: [SurfacePart, string][] = [];
  /** One record of a named part (PROGRAM_READERS names the parts). */
  const add = (part: SurfacePart, text: string) => {
    if (!surfaceTesting.omit.has(part)) parts.push([part, text]);
  };
  const addWrite = (part: SurfacePart, text: string, node: ts.Node) => {
    add(part, text);
    const visit = (child: ts.Node): void => {
      if (ts.isIdentifier(child)) written?.add(child.text);
      ts.forEachChild(child, visit);
    };
    if (written) visit(node);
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
  // The scans resolve the names they read. A name means the same in both
  // texts when the scopes around it declare the same values.
  syntax.bindSourceFile!(source, {});
  // Read once a node: every reference below asks each scope around it.
  const declared = new Map<ts.Node, ReadonlyMap<string, string>>();
  const valuesOf = (node: ts.Node) => {
    const values = declared.get(node) ?? declaredValues(node);
    declared.set(node, values);
    return values;
  };
  /** Whether a function or this module declares the name: whoever asks what is
   * written to it notes that place. In a `with` it can be a member of any
   * object, and a script shares its names. Nor is one that is exported where it
   * is declared (`export let`), or one in JavaScript: a write to these counts
   * for every file that looks anything up. */
  const isOwn = (name: ts.Identifier): boolean => {
    const scope = ts.findAncestor(
      name.parent,
      (at) =>
        ts.isSourceFile(at) ||
        ts.isWithStatement(at) ||
        valuesOf(at).has(name.text),
    );
    if (!scope || ts.isWithStatement(scope)) return false;
    return ts.isSourceFile(scope)
      ? inModule(source) && valuesOf(scope).has(name.text)
      : !!ts.findAncestor(scope, (at) => ts.isFunctionLike(at));
  };
  /** Whether all that is written in what stands left of `=` is such a name. */
  const writesOwn = (node: ts.Node): boolean =>
    isWriteTarget(node) && writeKind(node)
      ? ts.isIdentifier(node) && isOwn(node)
      : !ts.forEachChild(node, (child) => !writesOwn(child));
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
        addWrite("reflect", tokens(node, source), node);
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
      addWrite("delete", tokens(node.expression, source), node);
    // An assignment, with its value: object-producers.ts follows a binding
    // or property through the values assigned to it (`binding`,
    // `knownWrites`), from every file of the program.
    else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      add(writesOwn(node.left) ? "own-write" : "assign", tokens(node, source));
    if (isWriteTarget(node) && writeKind(node)) {
      const text = `${writeKind(node)} ${tokens(node, source)}`;
      if (ts.isIdentifier(node) && isOwn(node)) add("own-write", text);
      else addWrite("write", text, node);
    }
    // A direct `eval` may write any binding in scope (extract-targets.ts
    // provenLocalCall reads that from the declaring file).
    if (ts.isIdentifier(node) && node.text === "eval") add("write", "eval");
    // Names the program-wide Node evidence probe reads from every file
    // (extract.ts): an unbound `process`, `__dirname`, `__filename` or
    // CommonJS `require` anywhere adds Node's library targets to every
    // file of the program.
    // With its role, its enclosing kinds and whether the file declares it:
    // its spelling alone does not say that it is a free reference.
    if (
      ts.isIdentifier(node) &&
      (NODE_NAMES.has(node.text) || node.text === "require")
    ) {
      const kinds: (number | string)[] = [];
      for (let at = node.parent; at; at = at.parent)
        kinds.push(at.kind, valuesOf(at).get(node.text) ?? "");
      const named = (node.parent as ts.NamedDeclaration).name === node;
      add("node-name", `${node.text} ${named} ${kinds.join(",")}`);
    }
    // What follows is read in this scope, up to its end. A function is one
    // whatever it declares: it owns its returns, and whether its end is
    // reachable (object-producers.ts `returned`).
    const callable = ts.isFunctionLike(node);
    const values =
      callable && !(node as { body?: ts.Node }).body
        ? undefined
        : [...valuesOf(node)];
    const scope = values && (callable || values.length > 0);
    if (scope)
      add(
        "scope",
        `${node.kind} ${node.flags & ts.NodeFlags.HasImplicitReturn} ${values.join(" ")}`,
      );
    ts.forEachChild(node, visit);
    if (scope) add("scope", "end");
  };
  visit(source);
  if (!open) return undefined;
  // What others ask of the file besides what its text says. Whether it is a
  // module is above and in the programs' comparison (`moduleKindOf`), and one
  // that failed, before or now, is never analysed alone.
  // In order, whether each outermost function's body is left out: its line
  // breaks decide that, so the same tokens can say otherwise.
  if (walkedFile(source).leavesOut) {
    let bodies = "";
    const each = (node: ts.Node): void => {
      const inBody =
        ts.isFunctionLike(node.parent) &&
        (node.parent as { body?: ts.Node }).body === node;
      if (inBody && isLeftOut(node)) bodies += "1";
      else {
        if (inBody) bodies += "0";
        ts.forEachChild(node, each);
      }
    };
    ts.forEachChild(source, each);
    add("left-out", bodies);
  }
  // Outside function bodies: every token. In a JavaScript file also what the
  // binder declares outside a body from statements in it, every JSDoc there,
  // and `arguments`, which gives a signature a rest parameter.
  // For safety: the programs' comparison was found to see each of these too.
  if (
    scriptKind(path) === ts.ScriptKind.JS ||
    scriptKind(path) === ts.ScriptKind.JSX
  )
    for (const body of bodiesWithin(source)) {
      for (const node of declaredFromBody(body))
        add("member", tokens(assignedTarget(node), source));
      const visit = (node: ts.Node): void => {
        for (const doc of ts.getJSDocCommentsAndTags(node))
          if (ts.isJSDoc(doc)) add("jsdoc", doc.getText(source));
        if (ts.isIdentifier(node) && node.text === "arguments")
          add("arguments", "");
        ts.forEachChild(node, visit);
      };
      visit(body);
    }
  add("shallow", tokens(source, source));
  return parts;
}

/** C-41 may read any use of an imported value, including a use in a body. */
export function receiverSurface(
  path: string,
  text: string,
  parsed?: ts.SourceFile,
): string {
  return surfaceTesting.omit.has("receiver")
    ? ""
    : wholeFileSurface(path, text, parsed);
}

export function wholeFileSurface(
  path: string,
  text: string,
  parsed?: ts.SourceFile,
): string {
  const source = parsed ?? readSurface(path, text);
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
 * Old symbol key to new for the declarations that have a counterpart: all of
 * one kind and identity, where as many are declared after as before. The
 * others have come or gone, and which of them is which is not said.
 */
export function rekeyKept(
  before: readonly SymbolDraft[],
  after: readonly SymbolDraft[],
): { keys: Map<string, string>; lost: boolean } {
  const groups = (symbols: readonly SymbolDraft[]) => {
    const found = new Map<string, SymbolDraft[]>();
    for (const symbol of symbols) {
      const name = `${symbol.kind}\0${symbol.identity}`;
      const group = found.get(name);
      if (group) group.push(symbol);
      else found.set(name, [symbol]);
    }
    return found;
  };
  const now = groups(after);
  const keys = new Map<string, string>();
  let lost = false;
  for (const [name, group] of groups(before)) {
    const next = now.get(name);
    if (next?.length === group.length)
      group.forEach(({ key }, at) => keys.set(key, next[at]!.key));
    else lost = true;
  }
  return { keys, lost };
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
    const record = value;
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
