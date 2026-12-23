// SPDX-License-Identifier: MIT
// C-22 equality check on a real pin: seeded random single-file edits, each
// followed by an incremental `graph index` (a fresh process, as the CLI) and
// a cold index of the same tree into a new store with the same project id;
// the two stores must be identical row for row (dump.ts).
//   node scripts/reindex/random-edits.ts <dist> <scratch> <repo id> <seed> <count> <out.json>
import "../isolated-home.mjs";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as graphStore from "../../dist/graph/store.js";
import {
  compareRows,
  setPageCache,
  storeRows,
  type StoreRows,
} from "./dump.ts";
import { goEditor } from "./random-edits-go.ts";
import { rustEditor } from "./random-edits-rust.ts";
import { siblingEditor } from "./random-edits-sibling.ts";

const [distArg, scratch, id, seedArg, countArg, outArg, ...flags] =
  process.argv.slice(2);
if (!outArg)
  throw Error(
    "usage: random-edits.ts <dist> <scratch> <repo id> <seed> <count> <out.json> [--resume] [--store-dir DIR] [--cache-pages N] [--command] [--scoped-mix] [--more-go] [--gomod-meaning] [--name-delta] [--no-edit-runs] [--mcp] [--sync] [--readable] [--files LIST.json]",
  );
const dist = resolve(distArg!);
const expectedSteps = Number(countArg);
if (!Number.isSafeInteger(expectedSteps) || expectedSteps < 1)
  throw Error("The edit count must be a positive integer");
const here = new URL(".", import.meta.url).pathname;
type Repo = { id: string; language: "go" | "rust" | "typescript" };
/** One random edit: the file's new text, or none when it is deleted. */
type RandomEdit = {
  file: string;
  kind: string;
  text?: string | undefined;
  also?: string;
};
const manifest = JSON.parse(readFileSync("sweep/repos.json", "utf8")) as {
  repos?: Repo[];
};
const repo = (manifest.repos ?? (manifest as unknown as Repo[])).find(
  (item) => item.id === id,
)!;
const extensions = {
  go: [".go"],
  rust: [".rs"],
  typescript: [".ts", ".tsx", ".mts", ".cts"],
}[repo.language];
const name = id!.replace(/[^A-Za-z0-9._-]/g, "_");
const base = join(scratch!, "random", `${name}.${seedArg}`);
const root = join(base, "tree");
const resume = flags.includes("--resume");
const storeDirAt = flags.indexOf("--store-dir");
const storeDir = storeDirAt < 0 ? undefined : resolve(flags[storeDirAt + 1]!);
const temporary = storeDir && join(storeDir, `${name}.${seedArg}.sqlite`);
// C-33: the incremental side runs `graph index` on the project's own store,
// the cold side in the store directory, and each step is followed by an
// unchanged `graph index` that must verify without an index run and leave
// the store's bytes as they were.
const command = flags.includes("--command");
// C-49: TypeScript edits also copy, remove and swap whole declarations,
// members and object properties (same-named siblings) and insert a callback
// holding a local (an anonymous-scoped symbol; a repeated insert is its
// same-named sibling). A separate flag, so earlier seeds replay as they did.
const siblings = flags.includes("--siblings");
// C-55: Go edits also break a file's syntax, edit go.mod and rename a file
// (a separate flag, so earlier seeds replay as they did).
const moreGo = flags.includes("--more-go");
// C-55 review: a go.mod edit that changes meaning, alternately the module
// path and the first require's version, each toggled back on its next turn
// (a separate flag, so earlier seeds replay as they did).
const goModMeaning = flags.includes("--gomod-meaning");
// Name-delta re-resolution: renamed declarations also get their old names
// back, so a name other files already use appears again (a separate flag,
// so earlier seeds replay as they did).
const nameDelta = flags.includes("--name-delta");
// C-55 review: after each edit's comparison, the same incremental route runs
// again with nothing edited, and the store must still equal the cold rows.
const noEditRuns = flags.includes("--no-edit-runs");
// C-55: each incremental index runs through the MCP server's graph jobs:
// one persistent worker with its index session, as the server runs it.
// --sync: the same jobs in the sync child process, as auto-sync runs them;
// its session may keep a program. Records the child's CPU and its resting
// memory (RSS once the index has finished).
const sync = flags.includes("--sync");
const mcp = sync || flags.includes("--mcp");
// C-36: --scoped-mix weights Rust edits to those that can keep the surface.
const scopedMix = flags.includes("--scoped-mix");
// --readable: a TypeScript edit whose result does not parse cleanly is
// drawn again (from the same seeded sequence), so the tree stays readable and
// no file's failure withholds the library targets of its program.
const readable = flags.includes("--readable");
const parsesCleanly = await (async (): Promise<
  (path: string, text: string) => boolean
> => {
  if (!readable) return () => true;
  const ts = (
    (await import(
      join(dist, "../node_modules/typescript/lib/typescript.js")
    )) as { default: typeof import("typescript") }
  ).default;
  return (path, text) =>
    !(
      (
        ts.createSourceFile(path, text, ts.ScriptTarget.Latest) as unknown as {
          parseDiagnostics?: unknown[];
        }
      ).parseDiagnostics ?? []
    ).length;
})();
if (command && !temporary) throw Error("--command requires --store-dir");
const cacheAt = flags.indexOf("--cache-pages");
const cachePages = cacheAt < 0 ? undefined : Number(flags[cacheAt + 1]);
if (
  cachePages !== undefined &&
  (!temporary ||
    !Number.isSafeInteger(cachePages) ||
    cachePages < 1 ||
    cachePages > 262144)
)
  throw Error("--cache-pages requires --store-dir and 1 to 262144 pages");
if (existsSync(base) && !resume) throw Error(`exists: ${base}`);
mkdirSync(base, { recursive: true });
if (!existsSync(root))
  // verbatimSymlinks: a pnpm install links packages by relative symlinks,
  // which must point into the copy, not back into the pin.
  cpSync(join(scratch!, "pins", name), root, {
    recursive: true,
    verbatimSymlinks: true,
  });

// Deterministic PRNG (mulberry32).
let state = Number(seedArg) >>> 0;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!;
const sourceFiles = execFileSync("git", ["ls-files", "-z"], { cwd: root })
  .toString()
  .split("\0")
  .filter((path) => extensions.some((extension) => path.endsWith(extension)))
  .sort();
// C-46: --files LIST.json names files (package manifests, followed source
// entries) that half of the edits target; the rest pick any source file.
const filesAt = flags.indexOf("--files");
const targeted: string[] =
  filesAt < 0
    ? []
    : (JSON.parse(readFileSync(flags[filesAt + 1]!, "utf8")) as string[]);
const files = sourceFiles;
const pickFile = () =>
  targeted.length && random() < 0.5 ? pick(targeted) : pick(files);
/** A manifest edit that keeps the JSON valid: add a field, drop the type
 * entry, or change the version. */
function manifestEdit(file: string, source: string) {
  const json = JSON.parse(source) as Record<string, unknown>;
  const kind = pick(["manifest-field", "manifest-types", "manifest-version"]);
  if (kind === "manifest-field")
    json.c46RandomEdit = ((json.c46RandomEdit as number | undefined) ?? 0) + 1;
  if (kind === "manifest-types") {
    delete json.types;
    delete json.typings;
  }
  if (kind === "manifest-version")
    json.version = `0.0.${Math.floor(random() * 1000)}`;
  return { file, kind, text: JSON.stringify(json, null, 2) + "\n" };
}
const run = (script: string, ...rest: string[]) =>
  execFileSync(process.execPath, [join(here, script), dist, ...rest], {
    stdio: ["ignore", "ignore", "inherit"],
  });
const init = () =>
  execFileSync(
    process.execPath,
    [
      join(dist, "cli/main.js"),
      "init",
      ".",
      "--name",
      name,
      "--format",
      "json",
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
const graph =
  temporary && !command
    ? join(base, "incremental.sqlite")
    : join(root, ".pymtheg/rebuildable/code-graph.sqlite");
const directId = `random-${name}-${seedArg}`;
const clearStore = (store: string) => {
  for (const suffix of ["", "-wal", "-shm"])
    if (existsSync(store + suffix)) rmSync(store + suffix);
};
function prepareStore(path: string) {
  if (cachePages !== undefined) setPageCache(path, cachePages);
}
type GraphJobs = { generation: unknown };
type GraphJob = {
  done: Promise<unknown>;
  state: string;
  error?: unknown;
  work?: { counts?: unknown; stages?: unknown };
  memory?: unknown;
  session?: unknown;
};
let graphJobs:
    | {
        createGraphJobs: (
          root: string,
          options: { separateProcess?: boolean },
        ) => GraphJobs;
        start: (jobs: GraphJobs, request: { command: string }) => GraphJob;
        close: (jobs: GraphJobs) => Promise<void>;
      }
    | undefined,
  jobs: GraphJobs | undefined;
/** One index through the MCP server's persistent graph worker (C-55). */
async function incrementalMcp(metrics: string) {
  if (!jobs) {
    graphJobs = (await import(
      pathToFileURL(join(dist, "mcp/graph-jobs.js")).href
    )) as typeof graphJobs;
    jobs = graphJobs!.createGraphJobs(
      root,
      sync ? { separateProcess: true } : {},
    );
  }
  const childCpu = sync ? childUsage().cpuMs : 0;
  const cpu = process.cpuUsage();
  const started = performance.now();
  const job = graphJobs!.start(jobs, { command: "index" });
  await job.done;
  const used = process.cpuUsage(cpu);
  if (job.state !== "complete")
    throw Error(`MCP index ${job.state}: ${JSON.stringify(job.error)}`);
  writeFileSync(
    metrics,
    JSON.stringify({
      wallMs: Math.round(performance.now() - started),
      cpuMs: Math.round((used.user + used.system) / 1000),
      counts: job.work?.counts ?? {},
      stages: job.work?.stages ?? {},
      memory: job.memory,
      session: job.session,
      generation: jobs.generation,
      maxRssKiB: process.resourceUsage().maxRSS,
      ...(sync
        ? {
            childCpuMs: childUsage().cpuMs - childCpu,
            childRestingRssKiB: childUsage().rssKiB,
            childPeakRssKiB: childUsage().peakKiB,
          }
        : {}),
    }),
  );
}
/**
 * This process's descendants (the sync process and any process it keeps):
 * CPU used, RSS now, and the sum of each one's own peak (Linux).
 */
function childUsage() {
  const parents = new Map<string, string[]>();
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      parents.set(pid, stat.slice(stat.lastIndexOf(")") + 2).split(" "));
    } catch {
      // Gone since the listing.
    }
  }
  const mine = new Set([String(process.pid)]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, fields] of parents)
      if (!mine.has(pid) && mine.has(fields[1]!)) {
        mine.add(pid);
        grew = true;
      }
  }
  mine.delete(String(process.pid));
  let cpuMs = 0,
    rssKiB = 0,
    peakKiB = 0;
  for (const pid of mine) {
    const fields = parents.get(pid)!;
    // utime and stime, and those of the children it has reaped (a kept
    // process that ended), in clock ticks (100 a second); RSS in pages.
    cpuMs +=
      (Number(fields[11]) +
        Number(fields[12]) +
        Number(fields[13]) +
        Number(fields[14])) *
      10;
    rssKiB += Number(fields[21]) * 4;
    try {
      const peak = /VmHWM:\s+(\d+)/.exec(
        readFileSync(`/proc/${pid}/status`, "utf8"),
      );
      peakKiB += Number(peak?.[1] ?? 0);
    } catch {
      // Gone since the listing.
    }
  }
  return { cpuMs, rssKiB, peakKiB };
}
async function incremental(metrics: string) {
  if (mcp) return await incrementalMcp(metrics);
  if (!temporary || command) return run("index-once.ts", root, metrics);
  clearStore(temporary);
  try {
    if (existsSync(graph)) copyFileSync(graph, temporary);
    prepareStore(temporary);
    run("cold-once.ts", root, temporary, directId, metrics);
    copyFileSync(temporary, `${graph}.tmp`);
    renameSync(`${graph}.tmp`, graph);
  } finally {
    clearStore(temporary);
  }
}
if (!existsSync(graph)) {
  if (!temporary || command) init();
  await incremental(join(base, "first.json"));
}
const projectId =
  temporary && !command ? directId : storeRows(graph).project[0]!;
/** Reads the incremental store. */
function reading<T>(read: (store: graphStore.SqliteGraphStore) => T): T {
  const store = graphStore.openSqliteGraphStore(graph, undefined, {
    readOnly: true,
  });
  try {
    return read(store);
  } finally {
    graphStore.close(store);
  }
}
// Choose renames from declarations a different file actually called in the
// initial graph. Keep that list for deterministic replay after an interruption.
const signatureTargetPath = join(base, "signature-targets.json");
let signatureTargets: { file: string; name: string }[] = [];
if (repo.language === "go" || repo.language === "rust") {
  if (!existsSync(signatureTargetPath)) {
    const targets = reading((store) => {
      const functions = new Map(
        graphStore
          .findSymbols(store, { kind: "function" })
          .map(({ id, file, name }) => [id, { file, name }]),
      );
      const called = new Map<string, { file: string; name: string }>();
      for (const link of graphStore.links(store)) {
        if (link.module !== repo.language || link.kind !== "calls") continue;
        const target = functions.get(link.targetId ?? "");
        if (target && target.file !== link.file)
          called.set(`${target.file}\0${target.name}`, target);
      }
      return [...called].sort(([x], [y]) => (x < y ? -1 : 1));
    });
    writeFileSync(
      signatureTargetPath,
      JSON.stringify(targets.map(([, target]) => target)),
    );
  }
  signatureTargets = JSON.parse(
    readFileSync(signatureTargetPath, "utf8"),
  ) as typeof signatureTargets;
}
// The Go methods called somewhere on a value of no known type.
const looseCallPath = join(base, "loose-calls.json");
let looseCalls: string[] = [];
if (repo.language === "go") {
  if (!existsSync(looseCallPath)) {
    const names = reading((store) => {
      const methods = new Set(
        graphStore
          .findSymbols(store, { kind: "method" })
          .map(({ name }) => name),
      );
      return graphStore
        .links(store)
        .filter(
          ({ kind, data }) =>
            kind === "calls" &&
            JSON.stringify(data ?? null).includes('"receiver-type-unknown"'),
        )
        .map(({ targetName }) => targetName.split(".").at(-1)!)
        .filter((name) => methods.has(name));
    });
    writeFileSync(looseCallPath, JSON.stringify([...new Set(names)].sort()));
  }
  looseCalls = JSON.parse(readFileSync(looseCallPath, "utf8")) as string[];
}
// Edits that keep, move or break code: a comment line, a blank line, a
// duplicated line, a deleted line, a no-op statement after an opening brace.
const kinds = ["comment", "blank", "duplicate", "delete", "statement"];
if (siblings) kinds.push("copy", "remove", "swap", "anonymous");

const statement = { go: "_ = 0", rust: "let _ = 0;", typescript: "void 0;" }[
  repo.language
];
const steps: ({ equal: boolean } & Record<string, unknown>)[] =
  resume && existsSync(outArg)
    ? (
        JSON.parse(readFileSync(outArg, "utf8")) as {
          steps: ({ equal: boolean } & Record<string, unknown>)[];
        }
      ).steps
    : [];
if (steps.some((step) => !step.equal))
  throw Error(
    "The previous run found a difference. Start a fresh run to retest.",
  );

function report() {
  writeFileSync(
    `${outArg}.tmp`,
    JSON.stringify(
      {
        id,
        seed: Number(seedArg),
        expectedSteps,
        steps,
        equal:
          steps.length === expectedSteps && steps.every((step) => step.equal),
      },
      null,
      1,
    ),
  );
  renameSync(`${outArg}.tmp`, outArg!);
}

// Replay the seed from pristine source when resuming so no PRNG state or
// generated source needs to be kept in the evidence.
const sourceByFile = new Map<string, string>();
const sourceOf = (file: string) =>
  sourceByFile.get(file) ??
  readFileSync(join(scratch!, "pins", name, file), "utf8");
const goEdit = goEditor({
  random,
  pick,
  moreGo,
  goModMeaning,
  nameDelta,
  signatureTargets,
  looseCalls,
  sourceOf,
  sourceByFile,
});
const rustEdit = rustEditor({
  random,
  pick,
  scopedMix,
  nameDelta,
  signatureTargets,
  sourceOf,
  sourceByFile,
});
const siblingEdit = siblingEditor({ random, pick });
for (let step = 0; step < expectedSteps; step++) {
  let file = pickFile();
  let original = sourceOf(file);
  let edit: RandomEdit;
  let at = 0;
  if (repo.language === "go") edit = goEdit(step, file, original);
  else if (file.endsWith(".json")) edit = manifestEdit(file, original);
  else if (repo.language === "rust") edit = rustEdit(step, file, original);
  else
    for (let draw = 0; ; draw++) {
      if (draw) {
        file = pickFile();
        original = sourceOf(file);
      }
      const lines = original.split("\n");
      let kind = pick(kinds);
      at = Math.floor(random() * lines.length);
      if (kind === "statement") {
        const braces = lines
          .map((line, index) => (line.trimEnd().endsWith("{") ? index : -1))
          .filter((index) => index >= 0);
        if (braces.length) lines.splice(pick(braces) + 1, 0, statement);
        else kind = "comment";
      }
      let text: string | undefined;
      if (["copy", "remove", "swap", "anonymous"].includes(kind)) {
        text = siblingEdit(kind, file, original);
        if (text === undefined) kind = "comment";
      }
      if (kind === "comment") lines.splice(at, 0, "// c22 random edit");
      if (kind === "blank") lines.splice(at, 0, "");
      if (kind === "duplicate") lines.splice(at, 0, lines[at] ?? "");
      if (kind === "delete") lines.splice(at, 1);
      edit = { file, kind, text: text ?? lines.join("\n") };
      if (parsesCleanly(file, edit.text!) || draw >= 100) break;
    }
  file = edit.file;
  const { kind, text } = edit;
  if (text !== undefined) sourceByFile.set(file, text);
  else sourceByFile.delete(file);
  if (step < steps.length) continue;
  const path = join(root, file);
  if (text !== undefined) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  } else if (existsSync(path)) rmSync(path);
  if (edit.also) {
    mkdirSync(dirname(join(root, edit.also)), { recursive: true });
    writeFileSync(join(root, edit.also), sourceByFile.get(edit.also)!);
  }
  await incremental(join(base, `step-${step}.json`));
  const cold = temporary ?? join(base, `cold-${step}.sqlite`);
  clearStore(cold);
  // What the compared stores hold, so an "equal" over empty sets shows.
  const held = reading((store) => {
    const { links, library } = graphStore.counts(store);
    const merged = graphStore
      .links(store)
      .filter(
        ({ data }) =>
          (data as { mergedGlobal?: boolean } | undefined)?.mergedGlobal,
      ).length;
    return { links, library, merged };
  });
  let differences: unknown[];
  let coldRows: StoreRows;
  try {
    prepareStore(cold);
    run("cold-once.ts", root, cold, projectId);
    coldRows = storeRows(cold);
    differences = compareRows(storeRows(graph), coldRows);
  } finally {
    clearStore(cold);
  }
  const measured = JSON.parse(
    readFileSync(join(base, `step-${step}.json`), "utf8"),
  ) as {
    wallMs: number;
    report?: { failedCount?: number };
    counts?: Record<string, number>;
    childCpuMs?: number;
    childRestingRssKiB?: number;
    childPeakRssKiB?: number;
  };
  let noEdit:
    | {
        equal?: boolean;
        filesWritten?: number;
        complete?: boolean;
        verified?: boolean;
        identical?: boolean;
        cpuMs?: number;
      }
    | undefined;
  if (noEditRuns) {
    await incremental(join(base, `no-edit-${step}.json`));
    const again = compareRows(storeRows(graph), coldRows);
    const counts =
      (
        JSON.parse(
          readFileSync(join(base, `no-edit-${step}.json`), "utf8"),
        ) as {
          counts?: Record<string, number>;
        }
      ).counts ?? {};
    noEdit = {
      equal: again.length === 0,
      filesWritten: counts["store.filesWritten"] ?? 0,
    };
    if (again.length)
      differences.push({ table: "no-edit", differences: again.slice(0, 3) });
  }
  if (command) {
    const before = readFileSync(graph);
    run("index-once.ts", root, join(base, `no-edit-${step}.json`));
    const again = JSON.parse(
      readFileSync(join(base, `no-edit-${step}.json`), "utf8"),
    ) as { complete: boolean; stages: Record<string, unknown>; cpuMs: number };
    noEdit = {
      complete: again.complete,
      verified: again.stages["store.beginRun"] === undefined,
      identical: before.equals(readFileSync(graph)),
      cpuMs: again.cpuMs,
    };
    if (!noEdit.complete || !noEdit.verified || !noEdit.identical)
      differences.push({ table: "no-edit", noEdit });
  }
  steps.push({
    step,
    file,
    kind,
    line: at + 1,
    equal: differences.length === 0,
    differences,
    held,
    wallMs: measured.wallMs,
    failed: measured.report?.failedCount,
    resolvedFiles:
      measured.counts?.[`resolve.${repo.language}.decisionFiles`] ?? 0,
    ...(repo.language === "rust"
      ? {
          scoped: measured.counts?.["analyze.rust.scopedFiles"] ?? 0,
          fullPass: Object.keys(measured.counts ?? {})
            .filter((key) => key.startsWith("analyze.rust.fullPass."))
            .map((key) => key.slice("analyze.rust.fullPass.".length)),
          residentFactsKept:
            measured.counts?.["analyze.rust.residentFactsKept"] ?? 0,
        }
      : {}),
    ...(sync
      ? {
          childCpuMs: measured.childCpuMs,
          childRestingRssKiB: measured.childRestingRssKiB,
          childPeakRssKiB: measured.childPeakRssKiB,
        }
      : {}),
    ...(noEdit ? { noEdit } : {}),
  });
  console.log(
    `${id} step ${step} ${kind} ${file}:${at + 1}: ${differences.length ? "DIFFERENT " + JSON.stringify(differences).slice(0, 1500) : "equal"} (links ${held.links}, library ${held.library}, merged ${held.merged})`,
  );
  report();
  if (differences.length)
    throw Error(`Incremental graph differs after ${id} step ${step}`);
}
report();
if (jobs) await graphJobs!.close(jobs);
