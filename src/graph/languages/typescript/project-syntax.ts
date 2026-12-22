// SPDX-License-Identifier: MIT
import ts from "typescript";
import { NestingLimit, parsedWithinLimit } from "./nesting-limit.js";
import type { Diagnostic } from "../../types.js";
import { toVirtual } from "./project-paths.js";

/** What a failed (syntax-error) file reports and contributes. */
export interface SyntaxFailure {
  diagnostics: Diagnostic[];
  /** Global names it declares: a script's top level and namespaces, `declare global`. */
  names: string[];
  /** What it merges into declarations of other files (`mergedInto`). */
  merges: Merge[];
}

/** A declaration that merges with one of the same name in another file. */
export interface Merge {
  name: string;
  /** In the global scope; otherwise in a module it augments or declares. */
  global: boolean;
  /** Its members, or undefined when it can have others than those read. */
  members?: string[];
}

/**
 * A syntax error makes a file invalid: any syntactic diagnostic (the
 * parser's, the compiler's syntax-phase checks such as TypeScript-only
 * syntax in a JS file, passed as `extra`), or heritage grammar the compiler
 * rejects. Diagnostics are sorted by position and read like tsc's: line and
 * column by the compiler's own conversion on the text tsc parses (without a
 * byte-order mark), the compiler's message, and the offending text when the
 * diagnostic has a span (one line, at most 40 characters).
 */
/** A text parsed alone, as the syntax check reads it. */
export const syntaxSource = (path: string, text: string): ts.SourceFile =>
  parsedWithinLimit(toVirtual(path), text, ts.ScriptTarget.Latest, true);

export function syntaxFailure(
  path: string,
  text: string,
  extra: readonly ts.Diagnostic[] = [],
  /** The text (without a byte-order mark) already parsed as `syntaxSource` does. */
  parsed?: ts.SourceFile,
): SyntaxFailure | undefined {
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  const plain = text.slice(bom);
  let read: ts.SourceFile;
  try {
    read = parsed ?? syntaxSource(path, plain);
  } catch (error) {
    // Past the nesting limit no syntax failure is read: the file fails
    // at the limit wherever it is parsed (nesting-limit.ts).
    if (error instanceof NestingLimit) return undefined;
    throw error;
  }
  const source = read as ts.SourceFile & {
    parseDiagnostics?: readonly ts.Diagnostic[];
    externalModuleIndicator?: unknown;
    commonJsModuleIndicator?: unknown;
  };
  const at = (start: number, length: number, message: string) => {
    const { line, character } = source.getLineAndCharacterOfPosition(start);
    const found = plain
      .slice(start, start + length)
      .replace(/\s+/g, " ")
      .trim();
    const shown = found.length > 40 ? found.slice(0, 37) + "..." : found;
    return {
      message: `Syntax error at line ${line + 1}, column ${character + 1}: ${message}${shown ? ` Found: "${shown}".` : ""}`,
      range: {
        start: start + bom,
        end: Math.min(text.length, start + length + bom),
      },
    };
  };
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  const push = (start: number, length: number, message: string) => {
    const key = `${start}\0${length}\0${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(at(start, length, message));
  };
  for (const diagnostic of source.parseDiagnostics ?? [])
    push(
      diagnostic.start ?? 0,
      diagnostic.length ?? 0,
      ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    );
  // Positions of `extra` are on the compiler's text (with the mark).
  for (const diagnostic of extra)
    push(
      Math.max(0, (diagnostic.start ?? 0) - bom),
      diagnostic.length ?? 0,
      ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    );
  for (const error of heritageErrors(source))
    push(error.start, error.length, error.message);
  if (!diagnostics.length) return undefined;
  diagnostics.sort(
    (a, b) => a.range!.start - b.range!.start || a.range!.end - b.range!.end,
  );
  return {
    diagnostics,
    names: globalNames(source, text),
    merges: mergedInto(source, text),
  };
}

const isScript = (source: ts.SourceFile, text: string): boolean =>
  !(source as ts.SourceFile & { externalModuleIndicator?: unknown })
    .externalModuleIndicator &&
  !/(^|[^.\w$])(module\.exports|exports\.[\w$]+)\s*=|(^|[^.\w$])require\s*\(/.test(
    text,
  );

/**
 * The interfaces, classes, enums and namespaces a file declares where
 * another file's declaration of the same name merges with them: in the
 * global scope, `declare global`, a module augmentation, an ambient module,
 * and namespaces inside those (as far as the parser read it).
 */
function mergedInto(source: ts.SourceFile, text: string): Merge[] {
  const found: Merge[] = [];
  const { parseDiagnostics } = source as ts.SourceFile & {
    parseDiagnostics?: readonly ts.Diagnostic[];
  };
  const membersOf = (
    node: ts.Declaration,
    list: readonly (ts.ClassElement | ts.TypeElement | ts.EnumMember)[],
  ): string[] | undefined => {
    const names = list.map(({ name }) =>
      name && !ts.isComputedPropertyName(name) ? name.text : undefined,
    );
    const whole = !parseDiagnostics?.some(
      ({ start = 0 }) => start >= node.pos && start <= node.end,
    );
    return whole && names.every((name) => name !== undefined)
      ? names
      : undefined;
  };
  const collect = (statements: readonly ts.Statement[], global: boolean) => {
    for (const node of statements) {
      if (
        (ts.isInterfaceDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isEnumDeclaration(node)) &&
        node.name
      ) {
        const members = membersOf(node, node.members);
        found.push({
          name: node.name.text,
          global,
          ...(members && { members }),
        });
      } else if (ts.isModuleDeclaration(node)) inside(node, global);
    }
  };
  const inside = (node: ts.ModuleDeclaration, global: boolean) => {
    if (ts.isIdentifier(node.name) && !isGlobalBlock(node))
      found.push({ name: node.name.text, global });
    if (node.body && ts.isModuleDeclaration(node.body))
      inside(node.body, global);
    else if (node.body && ts.isModuleBlock(node.body))
      collect(node.body.statements, global);
  };
  if (isScript(source, text))
    for (const node of source.statements)
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
        inside(node, false);
      else collect([node], true);
  else
    for (const node of source.statements)
      if (
        ts.isModuleDeclaration(node) &&
        (isGlobalBlock(node) || ts.isStringLiteral(node.name))
      )
        inside(node, isGlobalBlock(node));
  return found;
}
const isGlobalBlock = (node: ts.ModuleDeclaration): boolean =>
  (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0;

/**
 * The global names a file declares (as far as the parser read it): a
 * script's top-level and namespace declarations, and a module's `declare
 * global` blocks. A module's own top-level names are module-scoped: no other
 * file can reach them without importing it. Sorted.
 */
function globalNames(source: ts.SourceFile, text: string): string[] {
  const script = isScript(source, text);
  const names = new Set<string>();
  const bindingNames = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else
      for (const element of name.elements)
        if (!ts.isOmittedExpression(element)) bindingNames(element.name);
  };
  const collect = (statements: readonly ts.Statement[], global: boolean) => {
    for (const statement of statements) {
      if (global && ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          bindingNames(declaration.name);
      else if (
        global &&
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement) ||
          ts.isModuleDeclaration(statement)) &&
        statement.name &&
        ts.isIdentifier(statement.name)
      )
        names.add(statement.name.text);
      if (ts.isModuleDeclaration(statement)) {
        const augmentsGlobal =
          (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
        let body = statement.body;
        while (body && ts.isModuleDeclaration(body)) body = body.body;
        if (body && ts.isModuleBlock(body) && (global || augmentsGlobal))
          collect(body.statements, true);
      }
    }
  };
  collect(source.statements, script);
  return [...names].sort();
}

/**
 * What a file without a syntax error declares beyond itself, from its
 * original text; nothing when the parser cannot read it.
 */
export function declaredGlobals(
  path: string,
  text: string,
): Pick<SyntaxFailure, "names" | "merges"> {
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  try {
    const source = parsedWithinLimit(
      toVirtual(path),
      text.slice(bom),
      ts.ScriptTarget.Latest,
      true,
    );
    return {
      names: globalNames(source, text),
      merges: mergedInto(source, text),
    };
  } catch {
    return { names: [], merges: [] };
  }
}

/**
 * Heritage grammar the compiler rejects, where and as tsc reports it:
 * a second base class (at that type), a second `extends` or `implements`
 * clause, `extends` after `implements` (at the clause), and `implements`
 * on an interface (at the clause).
 */
export function heritageErrors(
  source: ts.SourceFile,
): { start: number; length: number; message: string }[] {
  const errors: { start: number; length: number; message: string }[] = [];
  const at = (node: ts.Node, message: string) =>
    errors.push({
      start: node.getStart(source),
      length: ts.isHeritageClause(node)
        ? node.token === ts.SyntaxKind.ExtendsKeyword
          ? "extends".length
          : "implements".length
        : node.end - node.getStart(source),
      message,
    });
  const visit = (node: ts.Node): void => {
    if (
      (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) &&
      node.heritageClauses?.length
    ) {
      let seenExtends = false;
      let seenImplements = false;
      for (const clause of node.heritageClauses) {
        if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
          if (ts.isClassLike(node)) {
            if (seenExtends) at(clause, "'extends' clause already seen.");
            else if (seenImplements)
              at(clause, "'extends' clause must precede 'implements' clause.");
            else if (clause.types.length > 1)
              at(clause.types[1]!, "Classes can only extend a single class.");
          }
          seenExtends = true;
        } else {
          if (ts.isInterfaceDeclaration(node))
            at(
              clause,
              "Interface declaration cannot have 'implements' clause.",
            );
          else if (seenImplements)
            at(clause, "'implements' clause already seen.");
          seenImplements = true;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return errors;
}
