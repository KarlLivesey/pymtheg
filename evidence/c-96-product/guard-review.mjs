// SPDX-License-Identifier: MIT
// Compare pinned rustc and the ordinary source-only graph on cfg_attr inputs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [distPath, scratchPath, mode] = process.argv.slice(2);
const dist = resolve(distPath);
const scratch = resolve(scratchPath);
const fromBuild = (path) => import(pathToFileURL(join(dist, path)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await fromBuild("graph/index.js");
const { default: rust } = await fromBuild("graph/languages/rust/index.js");
const { parseRust } = await fromBuild("graph/languages/rust/parse.js");

const cases = {
  exactReview: ["lint_mode junk"],
  malformedLeft: ["lint_mode junk", "lint_modejunk"],
  malformedRight: ["lint_modejunk", "lint_mode junk"],
  nestedAdjacent: ["all(lint_mode junk)"],
  commentSeparated: ["lint_mode /* trivia */ junk"],
  nestedOperator: ["a ll(lint_mode)"],
  nestedKey: ['all(feat ure = "lint")'],
  nestedNumber: ["all(lint_mode 42)"],
  innerDocComment: ["lint_mode /*! doc */", "lint_mode"],
  outerDocComment: ["lint_mode /** doc */", "lint_mode"],
  lineDocComment: ["lint_mode /// doc\n", "lint_mode"],
  emptyDocComment: ["lint_mode ///\n", "lint_mode"],
  adjacentValues: ['feature = "lint" "extra"'],
  adjacentTrees: ["all(lint_mode)(other)"],
  emptyArgument: ["all(lint_mode,,other)"],
  emptyNot: ["not()"],
  multiNot: ["not(lint_mode, other)"],
  bracketList: ["all[lint_mode]"],
  braceList: ["all{lint_mode}"],
  bareGroup: ["(lint_mode)"],
  qualifiedGuard: ["tool::lint_mode"],
  wrongValue: ["feature = 42"],
  suffixedValue: ['feature = "lint"suffix'],
  trailingListComma: ["all(lint_mode,)"],
  byteValue: ['feature = b"lint"'],
  cStringValue: ['feature = c"lint"'],
  rawByteValue: ['feature = br"lint"'],
  invalidEscape: [String.raw`feature = "\q"`],
  invalidUnicodeEscape: [String.raw`feature = "\u{110000}"`],
  invalidHexEscape: [String.raw`feature = "\xFF"`],
  booleanValue: ["true"],
  matchingFalse: ["false"],
  matchingOrdinaryComment: ["lint_mode /* ordinary */", "lint_mode"],
  matchingFlag: ["lint_mode"],
  matchingSplitSpelling: ["lint_modejunk"],
  matchingNested: [
    'all(lint_mode, not(other), any(feature = "lint", unix))',
    'all(lint_mode,not(/* comment */other),any(feature="lint",unix))',
  ],
  matchingEmptyAll: ["all()"],
  matchingAssignment: ['feature = "lint"', 'feature /* comment */ = "lint"'],
  matchingRaw: ['feature = r#"lint"#'],
  matchingEscapes: [String.raw`feature = "a\u{42}\x43\n"`],
  mismatchedLiteral: ['feature = "with space"', 'feature = "withspace"'],
  mismatchedGuard: ["lint_mode", "other"],
  strictKeywordFlag: ["dyn"],
  reservedKeywordKey: ['yield = "lint"'],
  editionKeywordGuard: ["all(gen)"],
  strictKeywordTool: ["lint_mode", "lint_mode", "move"],
  reservedKeywordTool: ["lint_mode", "lint_mode", "virtual"],
  weakKeywordFlag: ["union"],
  weakKeywordKey: ['safe = "lint"'],
  weakKeywordTool: ["lint_mode", "lint_mode", "raw"],
};

if (mode === "--keyword-matrix") {
  const keywords = `
    as async await break const continue crate dyn else enum extern false fn
    for if impl in let loop match mod move mut pub ref return self Self static
    struct super trait true type unsafe use where while abstract become box do
    final gen macro override priv try typeof unsized virtual yield auto
    macro_rules raw safe union
  `.trim().split(/\s+/);
  for (const keyword of keywords) {
    cases[`keyword-flag-${keyword}`] = [keyword];
    cases[`keyword-key-${keyword}`] = [`${keyword} = "lint"`];
    cases[`keyword-tool-${keyword}`] = ["lint_mode", "lint_mode", keyword];
  }
}

const crate = "registration_guard";
const env = { ...process.env };
delete env.RUSTC_BOOTSTRAP;
const compiler = spawnSync("rustc", ["-vV"], { env, encoding: "utf8" });
assert.equal(compiler.status, 0);
assert.match(compiler.stdout, /48a229ceaefd4985c50990b14116b6d856af0985/);
const registry = new LanguageRegistry([rust]);
mkdirSync(scratch);
const results = {};
for (const [name, [left, right = left, tool = "example_lint"]] of Object.entries(cases)) {
  const directory = join(scratch, name);
  const file = "src/lib.rs";
  const source = `#![cfg_attr(${left}, feature(register_tool))]
#![cfg_attr(${right}, register_tool(${tool}))]
pub fn target() {}
pub fn caller() { target(); }
`;
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(
    join(directory, "Cargo.toml"),
    '[package]\nname = "registration-guard"\nversion = "0.1.0"\nedition = "2024"\n',
  );
  writeFileSync(join(directory, file), source);
  const result = spawnSync(
    "rustc",
    [
      "--crate-name",
      crate,
      "--edition=2024",
      "--crate-type=lib",
      "--emit=metadata",
      "--error-format=json",
      "--cfg",
      "lint_mode",
      "--cfg",
      "lint_modejunk",
      "--cfg",
      'feature="lint"',
      "--cfg",
      "union",
      "--cfg",
      'safe="lint"',
      file,
    ],
    {
      cwd: directory,
      env: { ...env, RUSTC_BOOTSTRAP: crate },
      encoding: "utf8",
    },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const diagnostics = result.stderr
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .filter((entry) => entry.level === "error" && entry.spans.length)
    .map(({ code, message }) => ({ code: code?.code ?? null, message }));
  const parsed = await parseRust({ path: file, text: source });
  const store = new SqliteGraphStore(":memory:", "registration-guard");
  try {
    const report = await indexProject(directory, registry, store);
    const call = store
      .links()
      .find((link) => link.kind === "calls" && link.targetName === "target");
    const unit = store
      .findSymbols()
      .find((symbol) => symbol.file === file && symbol.key === "file");
    results[name] = {
      rustcExit: result.status,
      diagnostics,
      parse: parsed.status,
      marker: typeof parsed.data?.pairedToolRegistration === "number",
      opacity: unit?.data?.opaqueAttributes ?? [],
      call: call?.resolution ?? null,
      graphErrors:
        report.errors.length +
        report.analysisErrors.length +
        report.resolutionErrors.length,
    };
  } finally {
    store.close();
  }
}
assert.match(results.exactReview.diagnostics[0].message, /found `junk`/);
console.log(
  JSON.stringify(
    { compiler: compiler.stdout.trim().split("\n"), results },
    null,
    2,
  ),
);
