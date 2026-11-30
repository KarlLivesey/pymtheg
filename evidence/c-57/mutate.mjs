// SPDX-License-Identifier: MIT
// C-57 mutation table: each rule is broken in turn, the core rebuilt, and
// the tests named for it run; a mutation is caught when one of them fails.
// One that survives its named tests runs against both C-57 test files.
//   node evidence/c-57/mutate.mjs [name…] > table.json
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const PARSE = "src/graph/languages/rust/parse.ts";
const RESOLVE = "src/graph/languages/rust/resolve.ts";
const INDEX = "src/graph/languages/rust/index.ts";
const TESTS = [
  "test/graph-rust-cfg-attr-path.test.mjs",
  "test/graph-rust-cfg-attr-path-review.test.mjs",
];

/** [name, file, written text, replacement, test-name pattern]. */
const MUTATIONS = [
  ["each cfg_attr(path) alternative is recorded with its guards", PARSE, "alternatives.push({ path: value, conditions: [...guards] });", "void guards;", "C-57"],
  ["an unconditional path after conditional ones is the fallback (Sol 2)", PARSE, "alternatives.push({ path: value, conditions: [] });", "pathOpaque = true;", "explicit-last"],
  ["the first active path wins (Sol 2)", RESOLVE, "...alternatives.slice(0, k).map((b) => `not(${all(b.conditions)})`),", "", "overlap"],
  ["a conditional path naming the ordinary file keeps the default placement (Sol 3)", RESOLVE, "if (!fallback && !path && ordinary.includes(file))\n              routes.push({", "if (false)\n              routes.push({", "fallback-alias|C-57 \\(2\\)"],
  ["a macro carries its file's placement guard", RESOLVE, "...(body.pathPredicate ?? []),", "", "C-57 \\(1\\)|macro"],
  ["a failed file is cited only where it can apply", RESOLVE, "        return possible([...(dest.conditions ?? []), ...access]);", "        return true;", "C-57 \\(4\\)|overlap-failed"],
  ["a readable file is searched only where its guard can hold (Sol 4)", RESOLVE, "!dest.pathPredicate?.length ||\n            possible([...dest.pathPredicate, ...access])", "true", "aliased|missing"],
  ["an item found by module path carries its file's guard (Sol 4)", RESOLVE, "...(s.file === loc.file ? [] : placementOf(s.file)),", "", "aliased|missing"],
  ["entries of different files are ordered by body (cannot fire once the first active path wins)", RESOLVE, "order: [m.range.end, bodyIndex, ...entry.order],", "order: [m.range.end, 0 * bodyIndex, ...entry.order],", "3b|C-57 \\(3\\)"],
  ["a site is looked up only in places where it can exist", RESOLVE, "    if (all.length < 2) return all;", "    return all;", "C-57 \\(5\\)"],
  ["a guessed placement in another crate leaves this crate's lookup certain", RESOLVE, "conditionsFor(s, loc.crate.root).filter(", "conditionsFor(s).filter(", "another-crate"],
  ["a stored layout marker is judged again for the lookup crate", RESOLVE, "if (attributeContextReady && root)\n      conditions = conditions.filter", "if (false)\n      conditions = conditions.filter", "another-crate"],
  ["a default route no build takes is no place", RESOLVE, "if (taken.length && taken.length < routes.length)", "if (false)", "no build takes"],
  ["the module version is new (Sol 1)", INDEX, 'version: "48",', 'version: "47",', "item 1"],
];

const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });
const failed = (pattern) => {
  const args = ["--import", "./test/isolated-config.mjs", "--test", "--test-reporter=tap"];
  if (pattern) args.push(`--test-name-pattern=${pattern}`);
  const out = run("node", [...args, ...TESTS]).stdout ?? "";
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
      scope = "both files";
    }
    rows.push({ name, caught: result.failed.length > 0, scope, ran: result.ran, failed: result.failed });
  } finally {
    writeFileSync(file, original);
  }
  process.stderr.write(`${name}: ${rows.at(-1).caught ? "caught" : "SURVIVED"}\n`);
}
execFileSync("npx", ["tsc"], { stdio: "ignore" });
const control = failed(undefined);
console.log(JSON.stringify({ control, rows }, null, 2));
