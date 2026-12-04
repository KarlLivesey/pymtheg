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
    "declaration",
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
  outputs: { javascript: string; declaration?: string },
  fileName: string,
): boolean {
  if (
    !input ||
    !outputs.javascript ||
    outputs.declaration === "" ||
    input.length > maxSourceCharacters
  )
    return false;
  try {
    const authored = authoredCase(raw);
    if (
      !authored ||
      authored.body !== input ||
      (authored.options.declaration === true) !==
        (outputs.declaration !== undefined)
    )
      return false;
    return [authored.options, nativeDefaults(authored.options)].some(
      (compilerOptions) => {
        const javascriptOptions = { ...compilerOptions };
        delete javascriptOptions.declaration;
        const javascript = ts.transpileModule(input, {
          compilerOptions: javascriptOptions,
          fileName,
          reportDiagnostics: true,
        });
        if (!exactOutput(javascript, outputs.javascript)) return false;
        if (outputs.declaration === undefined) return true;
        return exactOutput(
          ts.transpileDeclaration(input, {
            compilerOptions,
            fileName,
            reportDiagnostics: true,
          }),
          outputs.declaration,
        );
      },
    );
  } catch {
    // An unsupported compiler input cannot prove the outputs.
    return false;
  }
}

function exactOutput(emit: ts.TranspileOutput, expected: string): boolean {
  return (
    !emit.diagnostics?.some(
      ({ category }) => category === ts.DiagnosticCategory.Error,
    ) && normalize(emit.outputText) === expected
  );
}

/**
 * The header and names locate a single-file checkout test. Its entire input
 * and every independently reproduced output must match.
 */
export function compilerBaselineEmit(
  path: string,
  text: string,
  sections: readonly Section[],
  capturedText: (path: string) => string | undefined,
): { witness: string; separated: boolean } | undefined {
  const header = heading.exec(text);
  const layout = baselinePath.exec(path);
  if (
    !header ||
    !layout ||
    header[2] !== layout[2] ||
    (sections.length !== 2 && sections.length !== 3)
  )
    return undefined;
  const testPath = header[1]!;
  if (testPath.split("/").some((part) => part === "." || part === ".."))
    return undefined;
  const tsName = posix.basename(testPath);
  const stem = tsName.slice(0, -3);
  const jsName = stem + ".js";
  const first = sections[0]!;
  const second = sections[1]!;
  const third = sections[2];
  if (
    tsName.endsWith(".d.ts") ||
    posix.basename(path) !== jsName ||
    first.name !== tsName ||
    second.name !== jsName ||
    !first.source ||
    !second.source ||
    (third !== undefined && (!third.source || third.name !== stem + ".d.ts"))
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
  const body = (section: Section) =>
    normalize(text.slice(section.start, section.end));
  const separated =
    raw !== undefined &&
    matchesEmit(
      raw,
      body(first),
      { javascript: body(second), ...(third && { declaration: body(third) }) },
      tsName,
    );
  // Even a missing or mismatching case can prove the same baseline after an edit.
  return { witness, separated };
}
