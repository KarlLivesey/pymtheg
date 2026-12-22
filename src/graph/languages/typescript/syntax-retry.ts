// SPDX-License-Identifier: MIT
import ts from "typescript";
import { parseWithinLimit } from "./nesting-limit.js";
import type { Diagnostic, GraphFile } from "../../types.js";
import { syntaxFailure, toVirtual } from "./project.js";

export const diagnosticSet = (diagnostics: readonly Diagnostic[]) =>
  JSON.stringify(diagnostics.map((item) => JSON.stringify(item)).sort());

/**
 * The compiler's diagnostics for a stored JavaScript failure when its source,
 * checked alone, fails as stored: its context being unchanged, it still
 * fails so. Undefined when it does not.
 */
export function reproducedJavaScriptFailure(
  file: GraphFile,
): readonly ts.Diagnostic[] | undefined {
  if (!/\.(?:js|jsx|mjs|cjs)$/i.test(file.path)) return undefined;
  const filename = toVirtual(file.path);
  const expected = diagnosticSet(file.result.diagnostics);
  // The pinned compiler's JavaScript syntax walk depends on this one option.
  // Trying both is safe for the same snapshot. The result stays retryable so
  // a later config edit still rechecks it in its project.
  for (const experimentalDecorators of [false, true]) {
    const parsed = parseWithinLimit(
      filename,
      file.text,
      ts.ScriptTarget.Latest,
      true,
    );
    // Past the nesting limit: not reproduced here (nesting-limit.ts).
    if ("failure" in parsed) return undefined;
    const source = parsed.source;
    const program = ts.createProgram({
      rootNames: [filename],
      options: {
        allowJs: true,
        target: ts.ScriptTarget.Latest,
        noLib: true,
        noResolve: true,
        types: [],
        experimentalDecorators,
      },
      host: {
        getSourceFile: (name) => (name === filename ? source : undefined),
        getDefaultLibFileName: () => "/lib.d.ts",
        writeFile: () => {},
        getCurrentDirectory: () => "/",
        getDirectories: () => [],
        fileExists: (name) => name === filename,
        readFile: (name) => (name === filename ? file.text : undefined),
        getCanonicalFileName: (name) => name,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
      },
    });
    const extra = program.getSyntacticDiagnostics(source);
    const local = syntaxFailure(file.path, file.text, extra);
    if (local && diagnosticSet(local.diagnostics) === expected) return extra;
  }
  return undefined;
}
