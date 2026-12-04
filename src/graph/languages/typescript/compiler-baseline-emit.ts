// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import type { Section } from "./compiler-baseline-sections.js";

/** Recognize only single-file harness cases with scalar compiler options. */
const heading =
  /^\uFEFF?\/\/\/\/ \[(tests\/cases\/(compiler|conformance)\/(?:[\w.-]+\/)*[\w.-]+\.ts)\] \/\/\/\/[ \t]*\r?\n/;
const baselinePath =
  /^(?:(.*)\/)?baselines\/reference\/(compiler|conformance)\//;
const metadata = /^\/\/[ \t]*@([a-zA-Z0-9_]+)[ \t]*:[ \t]*(.*)$/;
const maxSourceCharacters = 256_000;
const scalarOptions = new Map(
  [
    "target",
    "module",
    "strict",
    "alwaysStrict",
    "useDefineForClassFields",
    "removeComments",
    "esModuleInterop",
    "moduleResolution",
    "downlevelIteration",
    "verbatimModuleSyntax",
    "experimentalDecorators",
    "emitDecoratorMetadata",
    "strictNullChecks",
    "noImplicitAny",
    "isolatedModules",
    "noEmitHelpers",
    "importHelpers",
    "preserveConstEnums",
    "newLine",
  ].map((key) => [key.toLowerCase(), key]),
);

const normalize = (text: string) =>
  text.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");

function authoredCase(raw: string) {
  if (raw.length > maxSourceCharacters || /<reference\s+path\s*=/i.test(raw))
    return undefined;
  const settings = new Map<string, string | boolean>();
  const body: string[] = [];
  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    const option = metadata.exec(line);
    if (!option) {
      body.push(line);
      continue;
    }
    const key = scalarOptions.get(option[1]!.toLowerCase());
    const value = option[2]!.trim();
    if (!key || !value || settings.has(key) || value.includes(","))
      return undefined;
    settings.set(
      key,
      value === "true" ? true : value === "false" ? false : value,
    );
  }
  const converted = ts.convertCompilerOptionsFromJson(
    Object.fromEntries(settings),
    "/",
  );
  if (converted.errors.length) return undefined;
  return { body: normalize(body.join("\n")), options: converted.options };
}

/** Defaults of the harness using the native TypeScript compiler. */
function nativeDefaults(options: ts.CompilerOptions): ts.CompilerOptions {
  const target = options.target ?? ts.ScriptTarget.ESNext;
  const moduleKind =
    options.module ??
    (target === ts.ScriptTarget.ESNext
      ? ts.ModuleKind.ESNext
      : target >= ts.ScriptTarget.ES2022
        ? ts.ModuleKind.ES2022
        : target >= ts.ScriptTarget.ES2020
          ? ts.ModuleKind.ES2020
          : target >= ts.ScriptTarget.ES2015
            ? ts.ModuleKind.ES2015
            : ts.ModuleKind.CommonJS);
  return {
    ...options,
    target,
    module: moduleKind,
    alwaysStrict: options.alwaysStrict ?? true,
  };
}

function matchesEmit(
  raw: string,
  input: string,
  output: string,
  fileName: string,
): boolean {
  if (!input || !output || input.length > maxSourceCharacters) return false;
  try {
    const authored = authoredCase(raw);
    if (!authored || authored.body !== input) return false;
    return [authored.options, nativeDefaults(authored.options)].some(
      (compilerOptions) => {
        const emit = ts.transpileModule(input, {
          compilerOptions,
          fileName,
          reportDiagnostics: true,
        });
        return (
          !emit.diagnostics?.some(
            ({ category }) => category === ts.DiagnosticCategory.Error,
          ) && normalize(emit.outputText) === output
        );
      },
    );
  } catch {
    // An unsupported compiler input cannot prove that the second section is emit.
    return false;
  }
}

/**
 * A matching checkout test can establish that the second section is emitted
 * JavaScript. The header and names locate a candidate case. Its entire input
 * and independently reproduced output must both match.
 */
export function compilerBaselineEmit(
  path: string,
  text: string,
  sections: readonly Section[],
  capturedText: (path: string) => string | undefined,
): { witness: string; separated: boolean } | undefined {
  const header = heading.exec(text);
  const layout = baselinePath.exec(path);
  if (!header || !layout || header[2] !== layout[2] || sections.length !== 2)
    return undefined;
  const testPath = header[1]!;
  if (testPath.split("/").some((part) => part === "." || part === ".."))
    return undefined;
  const tsName = posix.basename(testPath);
  const jsName = tsName.slice(0, -3) + ".js";
  const first = sections[0]!;
  const second = sections[1]!;
  if (
    tsName.endsWith(".d.ts") ||
    posix.basename(path) !== jsName ||
    first.name !== tsName ||
    second.name !== jsName ||
    !first.source ||
    !second.source
  )
    return undefined;

  const prefix = layout[1] ?? "";
  const witness = posix.join(
    prefix,
    posix.basename(prefix) === "tests"
      ? testPath.slice("tests/".length)
      : testPath,
  );
  const raw = capturedText(witness);
  const separated =
    raw !== undefined &&
    matchesEmit(
      raw,
      normalize(text.slice(first.start, first.end)),
      normalize(text.slice(second.start, second.end)),
      tsName,
    );
  // Even a missing or mismatching case can prove the same baseline after an edit.
  return { witness, separated };
}
