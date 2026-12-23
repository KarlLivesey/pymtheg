// SPDX-License-Identifier: MIT
/**
 * The symbols a file declares, from its syntax alone: what extraction's visit
 * records for each node (extract-visit.ts uses `declaredAt` and
 * `skipsChildren` for that), without the checker, and its call sites as
 * unresolved links. A project's first index publishes these before the long
 * analysis, so an early answer has the file's symbols and possible callers;
 * analysis then writes the file whole.
 */
import ts from "typescript";
import { NestingLimit } from "./nesting-limit.js";
import type { Json, LinkDraft, Outline, SourceInput } from "../../types.js";
import { syntaxFailure, syntaxSource } from "./project-syntax.js";
import { mayMention, moduleNames, type ModuleNames } from "./rename.js";
import {
  declaredIn,
  enclosingAnchor,
  isEntityChain,
  keyOf,
  unwrap,
} from "./symbols.js";
import { walkedFile } from "./symbols-walk.js";

/**
 * A call site as extraction spells it (extract-calls.ts callLink, the callee
 * at extract-lookup.ts calleeTarget), from syntax alone: no target, so a
 * query lists it only as a possible caller (command-possible.ts).
 */
function callSite(
  file: ts.SourceFile,
  owner: string,
  callee: ts.Expression,
  extra: { [key: string]: Json } = {},
): LinkDraft {
  const expression = unwrap(callee);
  const targetName = isEntityChain(expression)
    ? expression.getText(file)
    : ts.isPropertyAccessExpression(expression)
      ? `(expression).${expression.name.text}`
      : "(expression)";
  const at = ts.isPropertyAccessExpression(expression)
    ? expression.name
    : ts.isElementAccessExpression(expression) ||
        ts.isIdentifier(expression) ||
        expression.kind === ts.SyntaxKind.SuperKeyword
      ? expression
      : callee;
  return {
    sourceKey: owner,
    kind: "calls",
    targetName,
    range: { start: at.getStart(file), end: at.end },
    ...(Object.keys(extra).length ? { data: extra } : {}),
  };
}

/**
 * Every symbol a source file declares, in the visit's order, and its call
 * sites, each from the innermost anchor around it, as extraction's visit
 * gives them their owner.
 */
export function declaredSymbols(file: ts.SourceFile): Outline {
  return {
    symbols: declaredIn(file),
    links: walkedFile(file).calls.map((call) =>
      callSite(
        file,
        keyOf(enclosingAnchor(call)),
        call.expression,
        ts.isNewExpression(call) ? { construct: true } : {},
      ),
    ),
  };
}

/** The symbols and call sites of a source text parsed alone (no program,
 * no checker), under the file name analysis gives it, which its identity is
 * read from. None for a file with a syntax error: its analysis stores it
 * failed. */
export const outlineSource = (source: SourceInput): Outline | undefined =>
  outlined(source);

/** A file's outline and, for a JS file whose text mentions them, its module
 * names (`ModuleNames`), which the project model otherwise parses it for. */
export interface OutlineWithNames {
  path: string;
  outline: Outline | undefined;
  names?: ModuleNames;
}
/** Both from one parse: what parse-pool.ts workers run (`outlineMany`). */
export function outlineWithNames(input: SourceInput): OutlineWithNames {
  const { path, text } = input;
  let names: ModuleNames | undefined;
  const outline = outlined(input, (source) => {
    if (!mayMention(path, text)) return;
    try {
      names = moduleNames(path, source);
    } catch {
      // The model reads this file itself, and records why it fails.
    }
  });
  return { path, outline, ...(names && { names }) };
}

function outlined(
  { path, text }: SourceInput,
  /** Given the file's parse, whether or not it has a syntax error. */
  parsed?: (source: ts.SourceFile) => void,
): Outline | undefined {
  let source: ts.SourceFile;
  try {
    source = syntaxSource(path, text);
  } catch (error) {
    // Past the nesting limit: failed, as a file with a syntax error is.
    if (error instanceof NestingLimit) return undefined;
    throw error;
  }
  parsed?.(source);
  // Without a byte-order mark the syntax check reads this same parse.
  const bom = text.startsWith("\uFEFF");
  if (syntaxFailure(path, text, [], bom ? undefined : source)) return undefined;
  return declaredSymbols(source);
}
