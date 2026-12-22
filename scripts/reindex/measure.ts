// SPDX-License-Identifier: MIT
// C-22 measurement of one pin: cold index, a warm re-index with no edit, then
// each one-file edit (comment, body, export) followed by a re-index, each
// reverted and re-indexed again. After every revert the store must equal the
// cold store row for row (a free equality check of the incremental path).
// Each index runs in a fresh process (index-once.ts), as the CLI does.
//   (a Go pin may also give `signature` and `import` edits: cases.json)
//   node scripts/reindex/measure.ts <dist> <scratch> <repo id> <out dir> [--profile edit,...] [--cold-store FILE | --store-dir DIR] [--edits edit,...] [--seed-checkpoint]
import "../isolated-home.mjs";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compareRows, storeRows } from "./dump.ts";

const args = process.argv.slice(2);
const profileAt = args.indexOf("--profile");
const profile = profileAt >= 0 ? args.splice(profileAt, 2)[1]!.split(",") : [];
const coldAt = args.indexOf("--cold-store");
const coldStore = coldAt < 0 ? undefined : resolve(args.splice(coldAt, 2)[1]!);
const storeAt = args.indexOf("--store-dir");
const storeDir = storeAt < 0 ? undefined : resolve(args.splice(storeAt, 2)[1]!);
if (storeDir && coldStore) throw Error("Choose one cold store option");
const editsAt = args.indexOf("--edits");
const selectedEdits =
  editsAt < 0 ? null : args.splice(editsAt, 2)[1]!.split(",");
const seedCheckpoint = args.includes("--seed-checkpoint");
if (seedCheckpoint) args.splice(args.indexOf("--seed-checkpoint"), 1);
const [distArg, scratch, id, outArg] = args;
if (!distArg || !scratch || !id || !outArg)
  throw Error("usage: measure.ts <dist> <scratch> <repo id> <out dir>");
const dist = resolve(distArg);
const out = resolve(outArg);
const here = new URL(".", import.meta.url).pathname;
type Pin = {
  id: string;
  file: string;
  anchor: string;
  comment: string;
  body: string;
  export: string;
  signature?: { from: string; to: string };
  import?: string;
};
type IndexResult = {
  wallMs: number;
  cpuMs: number;
  maxRssKiB: number;
  complete: boolean;
  counts?: Record<string, number> | null;
};
const cases = JSON.parse(readFileSync(join(here, "cases.json"), "utf8")) as {
  pins: Pin[];
};
const pin = cases.pins.find((item) => item.id === id);
if (!pin) throw Error(`no case for ${id}`);
const name = id.replace(/[^A-Za-z0-9._-]/g, "_");
const label = out.split("/").pop();
const root = join(scratch, "work", label!, name);
mkdirSync(out, { recursive: true });
if (profile.length) mkdirSync(join(out, "profiles"), { recursive: true });
if (existsSync(root)) throw Error(`work copy exists: ${root}`);
mkdirSync(join(scratch, "work", label!), { recursive: true });
cpSync(join(scratch, "pins", name), root, { recursive: true });
const cli = (...rest: string[]) =>
  execFileSync(process.execPath, [join(dist, "cli/main.js"), ...rest], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
cli("init", ".", "--name", name, "--format", "json");
const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
const results: Record<string, IndexResult> = {};
function index(step: string) {
  const file = join(out, `${name}.${step}.json`);
  const flags = profile.includes(step)
    ? [
        "--cpu-prof",
        "--cpu-prof-dir",
        join(out, "profiles"),
        "--cpu-prof-name",
        `${name}.${step}.cpuprofile`,
      ]
    : [];
  execFileSync(
    process.execPath,
    [...flags, join(here, "index-once.ts"), dist, root, file],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  results[step] = JSON.parse(readFileSync(file, "utf8")) as IndexResult;
  const r = results[step];
  console.log(
    `${id} ${step}: wall ${r.wallMs} ms, cpu ${r.cpuMs} ms, rss ${Math.round(r.maxRssKiB / 1024)} MiB, parsed ${
      Object.entries(r.counts ?? {})
        .filter(([k]) => k.startsWith("parse."))
        .map(([, v]) => v)
        .join("+") || 0
    }, complete ${r.complete}`,
  );
}
if (storeDir) {
  const temporary = join(storeDir, `measure-${process.pid}.sqlite`);
  try {
    execFileSync(
      process.execPath,
      [join(here, "cold-once.ts"), dist, root, temporary, `measure-${name}`],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    mkdirSync(dirname(graph), { recursive: true });
    copyFileSync(temporary, graph);
  } finally {
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(temporary + suffix)) rmSync(temporary + suffix);
  }
  index("seed");
} else if (coldStore) {
  mkdirSync(dirname(graph), { recursive: true });
  copyFileSync(coldStore, graph);
  if (seedCheckpoint) index("seed");
} else index("cold");
const cold = storeRows(graph);
index("warm");
const path = join(root, pin.file);
const original = readFileSync(path, "utf8");
const edits = {
  comment: original + pin.comment,
  body: (() => {
    const at = original.indexOf(pin.anchor);
    if (at < 0 || original.indexOf(pin.anchor, at + 1) >= 0)
      throw Error(`${id}: anchor must occur once`);
    const end = at + pin.anchor.length;
    return original.slice(0, end) + pin.body + original.slice(end);
  })(),
  export: original + pin.export,
  // Go pins: a signature edit and an import edit, when the pin gives them.
  ...(pin.signature
    ? {
        signature: (() => {
          const { from, to } = pin.signature;
          if (original.split(from).length !== 2)
            throw Error(`${id}: signature must occur once`);
          return original.replace(from, to);
        })(),
      }
    : {}),
  ...(pin.import
    ? {
        import: (() => {
          const clause = /^package [^\n]*\n/m.exec(original);
          if (!clause) throw Error(`${id}: no package clause`);
          const end = clause.index + clause[0].length;
          return original.slice(0, end) + pin.import + original.slice(end);
        })(),
      }
    : {}),
};
const equality: Record<string, unknown> = {};
for (const [edit, text] of Object.entries(edits)) {
  if (selectedEdits && !selectedEdits.includes(edit)) continue;
  writeFileSync(path, text);
  index(edit);
  writeFileSync(path, original);
  index(`${edit}-revert`);
  const differences = compareRows(storeRows(graph), cold);
  equality[edit] = differences;
  console.log(
    `${id} ${edit}-revert equals cold: ${differences.length ? "NO " + JSON.stringify(differences).slice(0, 2000) : "yes"}`,
  );
}
writeFileSync(
  join(out, `${name}.summary.json`),
  JSON.stringify({ id, file: pin.file, results, equality }, null, 1),
);
