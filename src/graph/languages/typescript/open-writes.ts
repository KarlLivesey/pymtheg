// SPDX-License-Identifier: MIT
// A write with a key that is not known (`x[key] = v`) can be of any member the
// type of `x` has (object-producers.ts `addProperties`). That type can follow a
// mere condition before it, and nothing a file declares or returns tells of it:
// so each file says it of its own writes, for an edit of it to be compared by.
import type ts from "typescript";
import { createHash } from "node:crypto";
import type { ParseResult } from "../../types.js";
import { CheckerLimit, type ExtractionState } from "./extract-context.js";
import { isStackLimit } from "./nesting-limit.js";
import { isCompilerAssertion } from "./analysis-common.js";
import { propertyWrite, writingNodes } from "./object-producers.js";
import { unnumbered } from "./type-identity.js";
import { writeKind } from "./written-to.js";

/** In `RenameContext.skip`: what the checker could not say. */
const OPEN_WRITES = "open writes";
const NOT_KNOWN = "not known";

/** `openWrites` for a file's data: nothing where it has no such write. */
export function openWritesOf(state: ExtractionState): {
  openWrites?: string;
} {
  const { checker, context, file, types } = state;
  const said: string[][] = [];
  try {
    for (const node of writingNodes(file, writeKind)) {
      const write = propertyWrite(node, writeKind);
      if (!write || write.key !== undefined) continue;
      if (context.skip.has(OPEN_WRITES)) return { openWrites: NOT_KNOWN };
      for (const target of write.receivers) {
        if (types.isLeft(target)) return { openWrites: NOT_KNOWN };
        said.push(types.watch(target, () => namesOn(checker, target)));
      }
    }
  } catch (error) {
    if (isStackLimit(error) || isCompilerAssertion(error))
      throw new CheckerLimit(OPEN_WRITES);
    throw error;
  }
  if (!said.length) return {};
  const hash = createHash("sha256").update(JSON.stringify(said));
  return { openWrites: hash.digest("base64url").slice(0, 22) };
}
const namesOn = (checker: ts.TypeChecker, target: ts.Expression) =>
  checker
    .getPropertiesOfType(checker.getTypeAtLocation(target))
    .map((member) => unnumbered(member.getName()))
    .sort();

/** Whether a file's open writes can be of other members than before, or it is
 * not known. */
export function writesOtherMembers(
  before: ParseResult,
  now: ParseResult,
): boolean {
  const [was, is] = [saidIn(before), saidIn(now)];
  return was !== is || is.includes(JSON.stringify(NOT_KNOWN));
}
/** In every project that owns the file. */
function saidIn({ data }: ParseResult): string {
  type Said = { openWrites?: string };
  const { openWrites, byProject = {} } = (data ?? {}) as Said & {
    byProject?: Record<string, Said>;
  };
  return JSON.stringify([
    openWrites ?? null,
    ...Object.entries(byProject).flatMap(([project, own]) =>
      own.openWrites === undefined ? [] : [project, own.openWrites],
    ),
  ]);
}
