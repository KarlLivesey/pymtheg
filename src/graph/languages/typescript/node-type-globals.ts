// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { parseWithinLimit } from "./nesting-limit.js";

/**
 * The global names an installed `@types/node` declares or merges into, read
 * from its own declaration files: each global name, and for a global
 * interface, class or namespace the members it declares (`()`, `new()` and
 * `[]` for call, construct and index signatures; `?` for a computed name).
 */
export interface NodeGlobals {
  readonly owners: ReadonlyMap<string, ReadonlySet<string>>;
}

/** What the reader needs of the snapshot and installed files (virtual paths). */
export interface NodeTypesHost {
  fileExists: (path: string) => boolean;
  readFile: (path: string) => string | undefined;
  directoryExists: (path: string) => boolean;
  realpath: (path: string) => string;
}

/** Reads a declaration file's parse; undefined for one that cannot be read,
 * or that nests past the limit (nesting-limit.ts). */
export type ReadParse = (path: string) => ts.SourceFile | undefined;

/** Parses each file once for all who read type packages before there is a
 * program; it holds the parses only as long as it is held itself. */
export function declarationParses(host: NodeTypesHost): ReadParse {
  const parses = new Map<string, ts.SourceFile | undefined>();
  return (path) => {
    if (parses.has(path)) return parses.get(path);
    const text = host.readFile(path);
    const parsed =
      text === undefined
        ? undefined
        : parseWithinLimit(path, text, ts.ScriptTarget.Latest);
    const source = parsed && !("failure" in parsed) ? parsed.source : undefined;
    parses.set(path, source);
    return source;
  };
}

/** A member's key in its owner, as `memberKey` gives it for both sides. */
export function memberKey(member: ts.Node): string {
  if (ts.isCallSignatureDeclaration(member)) return "()";
  if (
    ts.isConstructSignatureDeclaration(member) ||
    ts.isConstructorDeclaration(member)
  )
    return "new()";
  if (ts.isIndexSignatureDeclaration(member)) return "[]";
  const name = (member as ts.NamedDeclaration).name;
  return name &&
    (ts.isIdentifier(name) ||
      ts.isPrivateIdentifier(name) ||
      ts.isStringLiteral(name) ||
      ts.isNumericLiteral(name))
    ? name.text
    : "?";
}

/**
 * The `node` type package the compiler resolves from `directory`, read for
 * its globals. Most folders lead to the same one: `known` keeps what each
 * holds, by its entry file, for the folders that follow.
 */
export function readNodeGlobals(
  host: NodeTypesHost,
  directory: string,
  known: Map<string, NodeGlobals | undefined>,
  parse: ReadParse,
): NodeGlobals | undefined {
  const resolved = ts.resolveTypeReferenceDirective(
    "node",
    posix.join(directory, "__types__.ts"),
    {},
    {
      fileExists: host.fileExists,
      readFile: host.readFile,
      directoryExists: host.directoryExists,
      realpath: host.realpath,
      getCurrentDirectory: () => "/",
    },
  ).resolvedTypeReferenceDirective;
  const entry = resolved?.resolvedFileName;
  if (!entry || !resolved.isExternalLibraryImport) return undefined;
  if (!known.has(entry)) known.set(entry, packageGlobals(parse, entry));
  return known.get(entry);
}

function packageGlobals(
  parse: ReadParse,
  entry: string,
): NodeGlobals | undefined {
  const root = posix.dirname(entry);
  const owners = new Map<string, Set<string>>();
  const add = (owner: string, member?: string) => {
    let members = owners.get(owner);
    if (!members) owners.set(owner, (members = new Set()));
    if (member !== undefined) members.add(member);
  };
  const ownerName = (statement: ts.Statement): string | undefined => {
    const name = (statement as unknown as ts.NamedDeclaration).name;
    return name && ts.isIdentifier(name) ? name.text : undefined;
  };
  const globals = (statements: readonly ts.Statement[]) => {
    for (const statement of statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name)) add(declaration.name.text);
        continue;
      }
      if (ts.isModuleDeclaration(statement)) {
        if (statement.flags & ts.NodeFlags.GlobalAugmentation) {
          if (statement.body && ts.isModuleBlock(statement.body))
            globals(statement.body.statements);
          continue;
        }
        if (ts.isStringLiteral(statement.name)) {
          augmentations(statement);
          continue;
        }
      }
      const owner = ownerName(statement);
      if (owner === undefined) continue;
      add(owner);
      if (
        ts.isInterfaceDeclaration(statement) ||
        ts.isClassDeclaration(statement)
      )
        for (const member of statement.members) add(owner, memberKey(member));
      else if (ts.isModuleDeclaration(statement)) {
        // A namespace's members, nested namespaces by their first name.
        let body = statement.body;
        while (body && ts.isModuleDeclaration(body)) body = body.body;
        if (body && ts.isModuleBlock(body))
          for (const inner of body.statements) {
            if (ts.isVariableStatement(inner))
              for (const declaration of inner.declarationList.declarations)
                add(owner, memberKey(declaration));
            else add(owner, memberKey(inner));
          }
      }
    }
  };
  // `declare module "x" { global { … } }`: only its global blocks.
  const augmentations = (module: ts.ModuleDeclaration) => {
    if (!module.body || !ts.isModuleBlock(module.body)) return;
    for (const statement of module.body.statements)
      if (
        ts.isModuleDeclaration(statement) &&
        statement.flags & ts.NodeFlags.GlobalAugmentation &&
        statement.body &&
        ts.isModuleBlock(statement.body)
      )
        globals(statement.body.statements);
  };
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length) {
    const path = pending.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const source = parse(path);
    // An unreadable file of the package may declare anything.
    if (!source) return undefined;
    for (const reference of source.referencedFiles) {
      const next = posix.normalize(
        posix.join(posix.dirname(path), reference.fileName),
      );
      if (next.startsWith(root + "/")) pending.push(next);
    }
    if (ts.isExternalModule(source)) {
      for (const statement of source.statements)
        if (
          ts.isModuleDeclaration(statement) &&
          statement.flags & ts.NodeFlags.GlobalAugmentation &&
          statement.body &&
          ts.isModuleBlock(statement.body)
        )
          globals(statement.body.statements);
    } else globals(source.statements);
  }
  return { owners };
}

/**
 * Whether Node's declarations can declare or merge into the global that
 * `declaration` belongs to: its own name at the top, or the same member of
 * the same global owner. A nested declaration counts by its direct member.
 */
export function nodeMayDeclare(
  globals: NodeGlobals,
  declaration: ts.Node,
): boolean {
  let member: ts.Node | undefined;
  let top: ts.Node = declaration;
  for (let node: ts.Node = declaration; node.parent; node = node.parent) {
    const parent = node.parent;
    const container =
      ts.isSourceFile(parent) ||
      (ts.isModuleBlock(parent) &&
        !!(parent.parent.flags & ts.NodeFlags.GlobalAugmentation));
    if (container) {
      top = node;
      break;
    }
    if (
      ts.isInterfaceDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isModuleBlock(parent)
    )
      member = node;
  }
  const names: string[] = [];
  if (ts.isVariableStatement(top))
    for (const item of top.declarationList.declarations)
      if (ts.isIdentifier(item.name)) names.push(item.name.text);
  const name = (top as ts.NamedDeclaration).name;
  if (name && ts.isIdentifier(name)) names.push(name.text);
  // A declaration Node's reader cannot name: it may be Node's.
  if (!names.length) return true;
  return names.some((owner) => {
    const members = globals.owners.get(owner);
    if (!members) return false;
    if (!member || member === top) return true;
    const key = ts.isVariableStatement(member) ? undefined : memberKey(member);
    return key === undefined || members.has(key);
  });
}
