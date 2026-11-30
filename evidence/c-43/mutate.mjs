// SPDX-License-Identifier: MIT
// C-43 mutation table: each gate, label check and seventh-review fix is
// broken in turn, the core rebuilt, and the tests that should catch it run.
// A mutation is caught when at least one test fails. One that survives its
// named tests is run again against the whole toolchain test file.
//   node evidence/c-43/mutate.mjs [name…] > table.json
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const INDEX = "src/graph/languages/rust/index.ts";
const TOOLCHAIN = "src/graph/languages/rust/toolchain.ts";
const ANALYSIS = "src/graph/analysis.ts";
const JOIN = "src/graph/languages/rust/toolchain-join.ts";
const COMMAND = "src/graph/command-toolchain.ts";
const TESTS = "test/graph-rust-toolchain.test.mjs";

/** [name, file, written text, replacement, test-name pattern]. */
const MUTATIONS = [
  // Gates that do not depend on the configuration.
  ["gate: import namespaces", INDEX, "importNamespaces(target, lastSegment(l.targetName))", "false", "glob twins of gated modules \\(no opaque"],
  ["gate: no symbol", INDEX, 'if (!identityOf.has(target)) return kept("withheld:no-symbol");', "if (!identityOf.has(target)) return l;", "^gates"],
  ["gate: source-only differs", INDEX, 'return kept("kept:source-only-differs");', 'from = "definite";', "^gates: a source-only definite target"],
  ["gate: source-only library", INDEX, 'else if (r?.library) return kept("kept:source-only-library");', "else if (false) {}", "^gates|library"],
  ["gate: source-only library, resolve phase", ANALYSIS, "if (link.targetId === record.target) {", "if (link.targetId === record.target || link.data !== undefined) {", "^gates: a source-only library"],
  ["gate: outside the candidate set", INDEX, "if (!r.candidateIds.includes(target))", "if (false)", "^gates|candidate"],
  ["gate: outside the listed cfg twins (seventh review)", INDEX, "!listed.includes(target)", "false", "^gates: an answer outside"],
  ["gate: a name and version two packages share (Sol 1)", JOIN, 'return "none:ambiguous-package";', '{}', "item 1"],
  ["gate: inside an attribute macro's expansion (Sol 2)", INDEX, "insideOpaque(f.path, l.range)", "false", "item 2"],
  // The record.
  ["record: route-off data", INDEX, "...(from === \"definite\" ? {} : { routeOff: { ...rest } }),", "", "sixth review G"],
  // The label.
  ["label: cfg-link", INDEX, "beyondTest(rest.conditions as Json[] | undefined)", "false", "^gates: a checkout answer"],
  ["label: opaque-shadow", INDEX, 'reasons.includes("opaque-item-may-shadow-name")', "false", "second review B1|sixth review: selections"],
  ["label: selected item on the trace", INDEX, "if (selectedItem(entry.id, site)) return selected;", "", "fifth review: a cfg-selected|oracle"],
  ["label: generated entry", INDEX, '} else if (entry.k === "generated") return selected;', '} else if (entry.k === "generated") {}', "second review B1|sixth review: selections"],
  ["label: selected use of the first segment", INDEX, "(use.glob || use.name === first) &&", "false &&", "glob twins|fifth review: a cfg-selected"],
  ["label: a path through a selected use (Sol 7)", INDEX, "if (importSelects(trace.entries ?? [], site, file, scope))", "if (false)", "oracle"],
  ["label: a receiver through a selected use (review of 90c66e77, 5)", INDEX, 'if (importSelects(entries, site, file, scope)) return "selected-receiver";', 'if (false) return "selected-receiver";', "oracle"],
  ["label: the selected use binds the written name and target (Sol 7, the reverse)", INDEX, "(selectedImportsByTarget.get(entry.id) ?? []).some(", "(selectedImportNames.get(entry.written) ?? []).map((conditions) => ({ name: entry.written!, conditions, file, scope, reexport: true })).some(", "oracle"],
  ["label: a private import elsewhere never reaches the site (Opus)", INDEX, "            reaches(x, file, scope),\n", "            true,\n", "oracle"],
  ["label: a selected glob re-export (Opus)", INDEX, "return (selectedGlobsByModule.get(module) ?? []).some(", "return (selectedGlobsByModule.get(\"\\u0000\") ?? []).some(", "oracle"],
  ["label: definitions are no trace entries (Sol 7)", JOIN, "      if (o.def) continue;\n      if (seenKeys.has(o.key)) continue;", "      if (seenKeys.has(o.key)) continue;", "oracle"],
  ["label: selected candidate", INDEX, "if (candidates.some((c) => c !== target && selectedItem(c, site)))", "if (false)", "oracle"],
  ["label: gated function", INDEX, "if (gatedFunctions.has(trace.enclosing!))", "if (false)", "oracle|sixth review: selections"],
  ["label: selected member", INDEX, "if ((members.get(name) ?? []).some((cs) => unmet(cs, site)))", "if (false)", "oracle"],
  ["label: selected import on a receiver", INDEX, "          !use.notTrait\n", "          false\n", "^gates|basic|oracle"],
  ["label: field under a cfg (review of 90c66e77, item 2)", INDEX, "(owner?.gatedFields ?? []).includes(entry.name) ||", "false ||", "oracle"],
  ["label: field whose type names a selection (review of 90c66e77)", INDEX, "typeNamesSelected(owner?.fieldTypes.get(entry.name) ?? \"\", site)", "false", "fifth review: a cfg-selected|oracle"],
  ["label: Deref/Index impl", INDEX, "if ((derefImpls.get(fact.name) ?? []).some((cs) => unmet(cs, site)))", "if (false)", "oracle"],
  // Fixes outside the decider.
  ["fix 3: validate before caching", TOOLCHAIN, "partial.push(`crate root ${path} is not in the index`);", "{}", "library root"],
  ["review of 90c66e77, 7: outside dependencies' files in the key", TOOLCHAIN, "${folder ? folderListing(at) : \"\"}", "", "item 7"],
  ["Sol 3: resolved package folders in the key", TOOLCHAIN, "          resolvedFolders.add(dir);", "          void dir;", "item 3"],
  ["Sol 3: build scripts' declared inputs in the key", TOOLCHAIN, "            resolvedFiles.add(path);", "            void path;", "item 3: an edit to a build script"],
  ["Sol 3: the warm key follows the recorded inputs", TOOLCHAIN, "return record.inputs ? sha(key, inputsFingerprint(record.inputs)) : key;", "return key;", "item 3"],
  ["Sol 4: captured Cargo files staged over the copy", TOOLCHAIN, 'typeof c.text === "string",', "false,", "item 4"],
  ["Sol 5: transitive path dependencies linked", TOOLCHAIN, "        if (text !== undefined)\n          queue.push({", "        if (false)\n          queue.push({", "item 5|seventh review 8|relative \\[patch\\]"],
  ["Opus: relative paths in the Cargo configuration", TOOLCHAIN, "    const config = /(^|\\/)\\.cargo\\/config(\\.toml)?$/.test(manifest.path);", "    const config = false;", "relative \\[patch\\]"],
  ["Sol 6: the full rustc and cargo -vV in the key", TOOLCHAIN, "    install.rustcVersion,\n    install.identity,", "    install.rustcVersion,", "item 6: the key"],
  ["Sol 6: the cfg flags Cargo's print adds", TOOLCHAIN, "else cfgFlags = [...effective].filter((x) => !plain.has(x)).sort();", "else cfgFlags = [];", "item 9|item 6: the recorded"],
  ["Sol 8: counts from the stored links", COMMAND, 'if (rust?.state === "used" && stored) {', 'if (rust?.state === "used" && stored && stored.confirmed < 0) {', "^gates"],
  ["seventh review 8: relative outside paths from the copy", TOOLCHAIN, "          await symlink(original, placed);\n        }", "        }", "seventh review 8"],
];

const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });
const failed = (pattern) => {
  const args = ["--import", "./test/isolated-config.mjs", "--test", "--test-concurrency=4", "--test-reporter=tap"];
  if (pattern) args.push(`--test-name-pattern=${pattern}`);
  const out = run("node", [...args, TESTS]).stdout ?? "";
  const ran = out.match(/^ok \d+ - .*|^not ok \d+ - .*/gm) ?? [];
  return {
    ran: ran.length,
    failed: ran.filter((x) => x.startsWith("not ok")).map((x) => x.replace(/^not ok \d+ - /, "")),
  };
};

const only = process.argv.slice(2);
const rows = [];
for (const [name, file, from, to, pattern] of MUTATIONS) {
  if (only.length && !only.includes(name)) continue;
  const original = readFileSync(file, "utf8");
  const count = original.split(from).length - 1;
  if (count !== 1) {
    rows.push({ name, error: `text found ${count} times` });
    continue;
  }
  try {
    writeFileSync(file, original.replace(from, to));
    execFileSync("npx", ["tsc"], { stdio: "ignore" });
    let result = failed(pattern);
    let scope = pattern;
    if (!result.failed.length) {
      result = failed(undefined);
      scope = "whole file";
    }
    rows.push({ name, caught: result.failed.length > 0, scope, ran: result.ran, failed: result.failed });
  } finally {
    writeFileSync(file, original);
  }
  process.stderr.write(`${name}: ${rows.at(-1).caught ? "caught" : "SURVIVED"}\n`);
}
execFileSync("npx", ["tsc"], { stdio: "ignore" });
// The unmutated tree passes the same patterns.
const control = failed(undefined);
console.log(JSON.stringify({ control, rows }, null, 2));
