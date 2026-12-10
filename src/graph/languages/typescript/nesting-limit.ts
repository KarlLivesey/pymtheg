// SPDX-License-Identifier: MIT
/**
 * Nesting limits counted by this module, so that a deeply nested file has
 * the same outcome on every run. The TypeScript parser, binder and checker
 * recurse on nesting; where the engine's stack runs out depends on how the
 * engine compiled the frames on the way, which varies from run to run, so
 * an outcome decided by running out of stack is not reproducible. A file
 * nested deeper than these limits fails before the compiler reads it, with
 * the depth found as its reason.
 *
 * Both limits leave a margin under the capacity measured on the smallest
 * stack this index runs the compiler on (a process's main thread, default
 * size), in the interpreter and with optimized code alike:
 * - BRACKET_LIMIT: the parser read 250 nested brackets and ran out of stack
 *   at 400;
 * - TREE_LIMIT: the binder and checker read trees 806 deep and ran out of
 *   stack at 1,206.
 */
import ts from "typescript";

/** Brackets open at once, counted before parsing (see above). */
export const BRACKET_LIMIT = 200;
/** Depth of the syntax tree, counted before binding (see above). */
export const TREE_LIMIT = 500;

const NESTING = "This file nests ";
/** The reason a file nested past a limit fails. */
export const nestingFailure = (what: string, found: number, limit: number) =>
  `${NESTING}${what} ${found} deep, past this index's nesting limit of ${limit}, so that its outcome is the same on every run`;
/** Whether a failure is a nesting limit's (a property of the file's text). */
export const isNestingFailure = (message: string) =>
  message.startsWith(NESTING);

/** Tokens after which a slash divides; after any other, it starts a regular expression. */
const OPERAND_END = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.PrivateIdentifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
]);

/**
 * The most brackets (parentheses, square brackets, braces and template
 * substitutions) open at once in `text`, read token by token without
 * recursion.
 */
export function bracketDepth(
  text: string,
  languageVersion: ts.ScriptTarget,
  jsx: boolean,
): number {
  const scanner = ts.createScanner(
    languageVersion,
    true,
    jsx ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard,
    text,
  );
  // What each open bracket is: a template substitution closes with `}` too.
  const open: boolean[] = [];
  let deepest = 0;
  let previous = ts.SyntaxKind.Unknown;
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; ) {
    if (
      (token === ts.SyntaxKind.SlashToken ||
        token === ts.SyntaxKind.SlashEqualsToken) &&
      !OPERAND_END.has(previous)
    )
      token = scanner.reScanSlashToken();
    if (
      token === ts.SyntaxKind.OpenParenToken ||
      token === ts.SyntaxKind.OpenBracketToken ||
      token === ts.SyntaxKind.OpenBraceToken ||
      token === ts.SyntaxKind.TemplateHead
    ) {
      open.push(token === ts.SyntaxKind.TemplateHead);
      if (open.length > deepest) deepest = open.length;
    } else if (token === ts.SyntaxKind.CloseBraceToken && open.at(-1)) {
      // The end of a substitution: the template goes on or ends.
      token = scanner.reScanTemplateToken(false);
      if (token === ts.SyntaxKind.TemplateTail) open.pop();
    } else if (
      token === ts.SyntaxKind.CloseParenToken ||
      token === ts.SyntaxKind.CloseBracketToken ||
      token === ts.SyntaxKind.CloseBraceToken
    )
      open.pop();
    previous = token;
    token = scanner.scan();
  }
  return deepest;
}

/**
 * The depth of `source`'s syntax tree, walked with a stack of its own
 * rather than by recursion.
 */
export function treeDepth(source: ts.SourceFile): number {
  let deepest = 0;
  const pending: [ts.Node, number][] = [[source, 1]];
  while (pending.length) {
    const [node, depth] = pending.pop()!;
    if (depth > deepest) deepest = depth;
    ts.forEachChild(node, (child) => {
      pending.push([child, depth + 1]);
    });
  }
  return deepest;
}
