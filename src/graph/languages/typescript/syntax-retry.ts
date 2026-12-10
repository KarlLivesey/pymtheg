// SPDX-License-Identifier: MIT
import ts from "typescript";
import { parseWithinLimit } from "./nesting-limit.js";
import type { Diagnostic, GraphFile } from "../../types.js";
import { syntaxFailure, toVirtual } from "./project.js";

export const diagnosticSet = (diagnostics: readonly Diagnostic[]) =>
  JSON.stringify(diagnostics.map((item) => JSON.stringify(item)).sort());

/** Recheck a stored JavaScript failure when its source and context are unchanged. */
export function reproducesJavaScriptFailure(file: GraphFile): boolean {
  if (!/\.(?:js|jsx|mjs|cjs)$/i.test(file.path)) return false;
  const filename = toVirtual(file.path);
  const expected = diagnosticSet(file.result.diagnostics);
  // The pinned compiler's JavaScript syntax walk depends on this one option.
  // Trying both is safe for the same snapshot. The result stays retryable so
  // a later config edit still rechecks it in its project.
  return [false, true].some((experimentalDecorators) => {
    const parsed = parseWithinLimit(
      filename,
      file.text,
      ts.ScriptTarget.Latest,
      true,
    );
    // Past the nesting limit: not reproduced here (nesting-limit.ts).
    if ("failure" in parsed) return false;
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
    return !!local && diagnosticSet(local.diagnostics) === expected;
  });
}
