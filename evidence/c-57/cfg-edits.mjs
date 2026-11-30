// SPDX-License-Identifier: MIT
// C-57: re-index equality on a real pin under seeded edits to the shapes C-57
// changes: `cfg_attr(…, path = …)` alternatives (swap, negate, drop), the
// files they choose (a leading comment, a `#[cfg]` on an item), and `#[cfg]`
// on modules and items (negate, remove). The edits accumulate. After each,
// the store is indexed again incrementally (the store from the previous step)
// and the tree is indexed cold into a new store with the same project id; the
// two must be identical row for row (dump.mjs).
//   node evidence/c-57/cfg-edits.mjs <dist> <pin dir> <work dir> <seed> <count> <out.json>
// --only K runs only step K's edit kind, on the unedited tree, with a site
// drawn from seed + K, so the kinds can run as separate jobs. --base STORE
// starts from a copy of a cold store of the unedited tree (same project id)
// instead of indexing it again.
import "../../scripts/isolated-home.mjs";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { compareRows, storeRows } from "../../scripts/reindex/dump.mjs";
import { rng } from "../../scripts/reindex/fuzz-order.mjs";

const [dist, pin, work, seedArg, countArg, out, ...flags] =
  process.argv.slice(2);
const flag = (name) =>
  flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined;
const only = flag("--only") === undefined ? undefined : Number(flag("--only"));
const base = flag("--base");
if (!out)
  throw Error(
    "usage: cfg-edits.mjs <dist> <pin dir> <work dir> <seed> <count> <out.json>",
  );
const seed = Number(seedArg),
  count = Number(countArg);
const root = join(work, "tree");
const graph = join(work, "graph.sqlite");
const cold = join(work, "cold.sqlite");
const projectId = "c57-cfg-edits";
const here = new URL("../../scripts/reindex/", import.meta.url).pathname;
const index = (store) =>
  execFileSync(
    process.execPath,
    [join(here, "cold-once.mjs"), dist, root, store, projectId],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
const drop = (store) => {
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(store + suffix, { force: true });
};

if (!existsSync(root))
  cpSync(pin, root, {
    recursive: true,
    filter: (src) => !src.split("/").includes(".git"),
  });
drop(graph);
if (base) {
  copyFileSync(base, graph);
  if (existsSync(`${base}-wal`)) copyFileSync(`${base}-wal`, `${graph}-wal`);
} else index(graph);

const rustFiles = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(".rs")) rustFiles.push(relative(root, full));
  }
};
walk(root);

const PATH_ATTR = /^(\s*)#\[cfg_attr\((.*), path\s*=\s*"([^"]+)"\)\]\s*$/;
const CFG_BEFORE = /^(\s*)#\[cfg\((.*)\)\]\s*$/;
const MOD_LINE = /^\s*(pub(\(\w+\))?\s+)?mod\s+\w+/;
const ITEM_LINE =
  /^\s*(pub(\(\w+\))?\s+)?(fn|struct|enum|use|impl|const|static|trait|type)\b/;

/** Every place one edit kind can apply, as [file, line index, extra]. */
function sites(kind) {
  const result = [];
  for (const file of rustFiles) {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    lines.forEach((line, i) => {
      const path = PATH_ATTR.exec(line);
      const cfg = CFG_BEFORE.exec(line);
      const next = lines[i + 1] ?? "";
      if (kind === "swap-path-alternatives" && path && PATH_ATTR.test(next))
        result.push([file, i]);
      if (
        (kind === "negate-path-predicate" ||
          kind === "drop-path-alternative") &&
        path
      )
        result.push([file, i]);
      if (
        (kind === "comment-in-path-file" ||
          kind === "cfg-on-item-in-path-file") &&
        path
      ) {
        const target = normalize(join(dirname(file), path[3]));
        if (rustFiles.includes(target)) result.push([target, 0]);
      }
      if (kind === "negate-module-cfg" && cfg && MOD_LINE.test(next))
        result.push([file, i]);
      if (
        (kind === "negate-item-cfg" || kind === "remove-item-cfg") &&
        cfg &&
        ITEM_LINE.test(next)
      )
        result.push([file, i]);
    });
  }
  return result;
}

const KINDS = [
  "swap-path-alternatives",
  "negate-path-predicate",
  "drop-path-alternative",
  "comment-in-path-file",
  "cfg-on-item-in-path-file",
  "negate-module-cfg",
  "negate-item-cfg",
  "remove-item-cfg",
];
const r = rng(only === undefined ? seed : seed + only);
const steps = [];
for (let step = 0; step < count; step++) {
  if (only !== undefined && step !== only) continue;
  // Every kind in turn, a seeded site of that kind.
  const kind = KINDS[step % KINDS.length];
  const options = sites(kind);
  if (!options.length) {
    steps.push({ step, kind, skipped: "no site" });
    continue;
  }
  const [file, at] = options[r.int(options.length)];
  const full = join(root, file);
  const lines = readFileSync(full, "utf8").split("\n");
  let detail;
  if (kind === "swap-path-alternatives") {
    [lines[at], lines[at + 1]] = [lines[at + 1], lines[at]];
    detail = `${file}:${at + 1}`;
  } else if (kind === "negate-path-predicate") {
    const m = PATH_ATTR.exec(lines[at]);
    lines[at] = `${m[1]}#[cfg_attr(not(${m[2]}), path = "${m[3]}")]`;
    detail = `${file}:${at + 1}`;
  } else if (kind === "drop-path-alternative") {
    detail = `${file}:${at + 1} ${lines[at].trim()}`;
    lines.splice(at, 1);
  } else if (kind === "comment-in-path-file") {
    lines.unshift(`// c57 edit ${"x".repeat(1 + r.int(400))}`);
    detail = file;
  } else if (kind === "cfg-on-item-in-path-file") {
    const i = lines.findIndex((l) =>
      /^\s*(pub(\(\w+\))?\s+)?(fn|struct|enum|const|static)\b|^\s*macro_rules!/.test(
        l,
      ),
    );
    if (i < 0) {
      steps.push({ step, kind, skipped: `no item in ${file}` });
      continue;
    }
    lines.splice(i, 0, '#[cfg(feature = "c57-edit")]');
    detail = `${file}:${i + 1}`;
  } else if (kind === "negate-module-cfg" || kind === "negate-item-cfg") {
    const m = CFG_BEFORE.exec(lines[at]);
    lines[at] = `${m[1]}#[cfg(not(${m[2]}))]`;
    detail = `${file}:${at + 1}`;
  } else {
    detail = `${file}:${at + 1} ${lines[at].trim()}`;
    lines.splice(at, 1);
  }
  writeFileSync(full, lines.join("\n"));
  index(graph);
  drop(cold);
  index(cold);
  const differences = compareRows(storeRows(graph), storeRows(cold));
  drop(cold);
  steps.push({
    step,
    kind,
    detail,
    equal: differences.length === 0,
    differences,
  });
  console.log(
    `${step} ${kind} ${detail} ${differences.length ? "DIFFERENT" : "equal"}`,
  );
  writeFileSync(out, JSON.stringify({ seed, count, steps }, null, 1));
}
writeFileSync(out, JSON.stringify({ seed, count, steps }, null, 1));
const equal = steps.filter((s) => s.equal).length;
console.log(`equal ${equal} of ${steps.filter((s) => !s.skipped).length}`);
