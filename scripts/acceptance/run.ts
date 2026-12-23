#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Clean-machine acceptance harness (R1-F). Run on the dev server from the
// repository root (it needs Docker):
//
//   pymtheg-dev --name r1f-xxxx -- node scripts/acceptance/run.ts [options]
//
// Options:
//   --scenarios a-node-only,b-node-git,...   subset (default: all; an unknown name is an error)
//   --tarball PATH                           reuse a packed tarball (skip build)
//   --pack-only                              build the tarball, print `TARBALL=<path>`, stop
//   --out DIR                                result directory; the report goes to its own run-<id> folder inside (default $PYM_SCRATCH/pymtheg-acceptance, or a temporary folder)
//   --commit SHA                             recorded in the result (the mirror has no .git)
//   --restic DIR                             restic checkout (default ~/pymtheg-dev/corpora/restic)
//   --keep-images                            do not remove images this harness pulled
//   --list-images                            print every image the selected scenarios need, one per line, and stop
//
// Images: the harness pulls a missing image itself (network needed) and
// removes the images it pulled when it ends. Images that were already on the
// server are never removed, so a reviewer who may not pull during a run can
// fetch them first and keep them:
//   pymtheg-dev --name X -- sh -c 'node scripts/acceptance/run.ts --list-images | xargs -n1 docker pull -q'
// and remove them afterwards with the same list and `docker image rm`.
//
// It pulls every missing image while it builds the tarball as a release would
// (npm ci, npm run build, npm pack) in a throwaway node:24 container, then
// runs all selected scenarios at once, each in a fresh container started from
// an official node image with nothing else installed, as the unprivileged
// `node` user. Only the install step has network; the container is
// disconnected from every network before the remaining steps.
//
// The report goes to a folder of its own, <out>/run-<run id>/latest.{json,md},
// printed as `REPORT=<folder>` at the end, so runs sharing --out never read
// each other's verdicts.
//
// Exit status: 0 every required step passes; 2 no failures but known gaps
// remain (named chunks still in flight); 1 a required step fails; 3 harness
// or usage error; 129/130/143 stopped by a signal (everything removed).
// Durations, sizes and memory are observations, never assertions.
//
// Docker hygiene (the server is shared, and several runs may overlap):
// every container is named pymtheg-acc-<scenario>-<run id> and labelled with
// this harness, its owner and the run's pid and process start time; a container's own process is a
// bounded `sleep`, so even a lost container removes itself (--rm). At start-up
// the harness removes only its OWN owner's containers whose run has died.
// Images are shared between overlapping runs as images.ts describes: a run's
// clean-up never removes an image another live run has registered.
import "../isolated-home.mjs";
import { spawnSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
  writeSync,
  existsSync,
  copyFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve, basename } from "node:path";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { randomBytes } from "node:crypto";
import type {
  ChildProcess,
  SpawnSyncOptionsWithStringEncoding,
} from "node:child_process";
import {
  acquireImage,
  exec,
  processAlive,
  processStart,
  releaseImages,
  running,
} from "./images.ts";

/** One clean-machine scenario: the image it starts from and what it proves. */
type Scenario = {
  id: string;
  image: string;
  proves: string;
  setup?: string;
  restic?: boolean;
};
/** One result row, written by the driver or by this harness. */
type Row = {
  scenario: string;
  step: string;
  command: string;
  network: boolean;
  required: boolean;
  exitCode: number | null;
  status: string;
  reason: string;
  outputBytes: number;
  durationMs: number | null;
  excerpt: string;
  chunk?: string;
  fingerprint?: unknown;
  observation?: unknown;
  processes?: string[];
  image?: string;
  node?: string;
};
/** A harness error; `usage` marks a mistake in the command line. */
type HarnessError = Error & { usage?: boolean };
/** The release tarball's facts in the report. */
type TarballSummary = {
  file: string | null;
  packedBytes: number;
  unpackedBytes: number;
  files: number;
};

const argv = process.argv.slice(2);
const opt = <T>(name: string, fallback: T) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1]! : fallback;
};
const flag = (name: string) => argv.includes(name);
const REPO = resolve(new URL("../..", import.meta.url).pathname);
const HERE = join(REPO, "scripts/acceptance");
const OUT = resolve(
  opt("--out", join(process.env.PYM_SCRATCH ?? tmpdir(), "pymtheg-acceptance")),
);
const SCRATCH = mkdtempSync(join(process.env.PYM_SCRATCH ?? tmpdir(), "acc-"));
const RESTIC = resolve(
  opt("--restic", join(homedir(), "pymtheg-dev/corpora/restic")),
);
const RUN_ID = randomBytes(4).toString("hex");
/** This run's own report folder: runs sharing --out never read each other's verdicts. */
const RUN_OUT = join(OUT, `run-${RUN_ID}`);
const OWNER = `${userInfo().username}@${hostname()}`;
const LABELS = [
  "--label",
  "pymtheg-acc=1",
  "--label",
  `pymtheg-acc.owner=${OWNER}`,
  "--label",
  `pymtheg-acc.run=${RUN_ID}`,
  "--label",
  `pymtheg-acc.pid=${process.pid}`,
  "--label",
  `pymtheg-acc.start=${processStart(process.pid)}`,
];
/** A container's main process: a bounded life, never `sleep infinity`. */
const LIFETIME = ["sleep", "14400"];
const BASE = "node:24-bookworm-slim";
const BUILD_IMAGE = "node:24.21.0-bookworm-slim";
/** Official images the Go and Rust toolchains are mounted from, read-only (scenario c). */
const TOOLCHAIN_SOURCES: [string, string[]][] = [
  ["golang:1-bookworm", ["/usr/local/go"]],
  ["rust:1-slim-bookworm", ["/usr/local/cargo", "/usr/local/rustup"]],
];

const SCENARIOS: Scenario[] = [
  {
    id: "a-node-only",
    image: BASE,
    proves:
      "Node only: install from the tarball with npx, then init, doctor, check/verify/simulate, a broken design, graph (TypeScript, Go and Rust source-only), requirement links, MCP over stdio and Studio over HTTP; no backend or toolchain process and no Java/Quint/TLC wording.",
  },
  {
    id: "b-node-git",
    image: BASE,
    setup: "git",
    proves:
      "Same as (a) in a git repository (git installed with apt before the install step), plus exactly what init does to git state.",
  },
  {
    id: "c-node-go-rust",
    image: BASE,
    setup: "toolchains",
    proves:
      "Same as (a) with Go and Rust toolchains (mounted read-only from the official golang and rust images) on PATH: the source-only graph is identical and nothing runs them by default; on a separately trusted Go checkout, `go` runs and upgrades links until the route is turned off.",
  },
  {
    id: "d-global",
    image: BASE,
    proves:
      "npm install --global of the tarball: the binary resolves grammars, web assets and helpers from the installed location.",
  },
  {
    id: "d-local",
    image: BASE,
    proves:
      "npm install of the tarball as a dependency of another package, then npx pymtheg.",
  },
  {
    id: "e-node-24.15.0",
    image: "node:24.15.0-bookworm-slim",
    proves:
      'Lowest Node release engines "^24.15.0 || >=25.7.0" allows: install, doctor and the core commands.',
  },
  {
    id: "e-node-25",
    image: "node:25-bookworm-slim",
    proves:
      "Node 25 (supported from 25.7 by engines): install, doctor and the core commands.",
  },
  {
    id: "e-node-26",
    image: "node:26-bookworm-slim",
    proves:
      "Node 26 (supported by engines): install, doctor and the core commands.",
  },
  {
    id: "f-restic",
    image: BASE,
    restic: true,
    proves:
      "restic (a larger real Go project): init, graph index and five queries; time and peak memory are observations.",
  },
];

const results: Row[] = [];
const containers = new Set<string>();
const children = new Set<ChildProcess>();
let outputBroken = false;
const log = (...a: unknown[]) => {
  if (outputBroken) return;
  try {
    console.log(`[acceptance ${new Date().toISOString().slice(11, 19)}]`, ...a);
  } catch {
    // Output is closed; logging is best effort.
  }
};
/**
 * A line a caller parses (TARBALL=, REPORT=), written straight to stdout so
 * the process.exit() that follows cannot drop it from a full pipe's queue.
 */
function printLine(line: string) {
  if (outputBroken) return;
  const data = Buffer.from(line + "\n");
  for (let done = 0; done < data.length; ) {
    try {
      done += writeSync(1, data, done);
    } catch (e) {
      // A non-blocking pipe that is full: wait for the reader, then retry.
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") return;
      spawnSync("sleep", ["0.05"]);
    }
  }
}

function sh(
  cmd: string,
  args: string[],
  {
    input,
    allowFail = true,
    quiet = false,
  }: {
    input?: NodeJS.ArrayBufferView;
    allowFail?: boolean;
    quiet?: boolean;
  } = {},
) {
  const r = spawnSync(cmd, args, {
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  } as SpawnSyncOptionsWithStringEncoding);
  if (!quiet && r.status !== 0)
    log(
      `${cmd} ${args.slice(0, 4).join(" ")} → ${r.status}\n${(r.stderr || "").slice(-2000)}`,
    );
  if (!allowFail && r.status !== 0)
    throw Error(`${cmd} ${args.join(" ")} failed: ${r.stderr}`);
  return r;
}
const docker = (...args: string[]) => sh("docker", args);
const dockerQuiet = (...args: string[]) => sh("docker", args, { quiet: true });
function dockerStream(args: string[], prefix: string) {
  return new Promise<{ code: number | null; out: string }>((resolveExit) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let out = "";
    const relay = (d: Buffer) => {
      out += String(d);
      for (const line of String(d).split("\n"))
        if (line.trim()) log(`  ${prefix} ${line}`);
    };
    child.stdout.on("data", relay);
    child.stderr.on("data", relay);
    child.on("close", (code) => {
      children.delete(child);
      resolveExit({ code, out });
    });
  });
}
function add(scenario: string, step: string, fields: Partial<Row>) {
  const r: Row = {
    scenario,
    step,
    command: step,
    network: false,
    required: true,
    exitCode: null,
    status: "fail",
    reason: "",
    outputBytes: 0,
    durationMs: null,
    excerpt: "",
    ...fields,
  };
  results.push(r);
  log(`${r.status.padEnd(13)} ${scenario}/${step}: ${r.reason.slice(0, 200)}`);
  return r;
}

// ------------------------------------------------------------------ containers and images

/** A docker command that does not block the other scenarios; a failure is logged. */
async function dockerAsync(...args: string[]) {
  const r = await exec("docker", args);
  if (r.status !== 0)
    log(
      `docker ${args.slice(0, 4).join(" ")} → ${r.status}\n${r.stderr.slice(-2000)}`,
    );
  return r;
}

async function run(image: string, name: string, extra: string[] = []) {
  // --pull never: the image was pulled (and registered) by acquireImage; never re-pull here.
  const r = await dockerAsync(
    "run",
    "-d",
    "--rm",
    "--pull",
    "never",
    "--name",
    name,
    ...LABELS,
    ...extra,
    image,
    ...LIFETIME,
  );
  if (r.status === 0) containers.add(name);
  return r;
}
function removeContainer(name: string) {
  dockerQuiet("rm", "-f", name);
  containers.delete(name);
}

/** Remove containers left by this owner's earlier runs whose harness process is gone. Never others'. */
function reapOrphans() {
  const rows = dockerQuiet(
    "ps",
    "-a",
    "--filter",
    "label=pymtheg-acc=1",
    "--filter",
    `label=pymtheg-acc.owner=${OWNER}`,
    "--format",
    '{{.Names}} {{.Label "pymtheg-acc.pid"}} {{.Label "pymtheg-acc.start"}}',
  )
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
  for (const row of rows) {
    const [name, pid, start] = row.split(" ");
    // The run is the process with that pid and start time. A container from
    // an older harness has no start label: kept while its pid exists at all.
    const alive = start
      ? processAlive(pid!, start)
      : processStart(pid!) !== null;
    if (!alive) {
      log(`removing leftover ${name} (its run, pid ${pid}, has ended)`);
      dockerQuiet("rm", "-f", name!);
    }
  }
}

/** Every image this run needs, each pulled (if absent) once, all at the same time, while the tarball builds. */
const images = new Map<string, ReturnType<typeof acquireImage>>();
function image(name: string) {
  // A failure (e.g. the lock) is the image's outcome, never an unhandled rejection.
  if (!images.has(name))
    images.set(
      name,
      acquireImage(name).catch((e: Error) => ({ ok: false, note: e.message })),
    );
  return images.get(name)!;
}

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of [...children, ...running]) {
    try {
      child.kill("SIGKILL");
    } catch {
      // The child has already exited.
    }
  }
  for (const c of [...containers]) removeContainer(c);
  try {
    releaseImages(!flag("--keep-images"), log);
  } catch (e) {
    log("image cleanup: " + (e as Error).message);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
}
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as [NodeJS.Signals, number][])
  process.on(signal, () => {
    log(`${signal}: removing this run's containers and pulled images`);
    cleanup();
    process.exit(code);
  });
// Through pymtheg-dev (ssh, no tty) a dropped connection shows up as a broken pipe, not a signal.
for (const stream of [process.stdout, process.stderr])
  stream.on("error", (e: NodeJS.ErrnoException) => {
    outputBroken = true;
    if (e.code === "EPIPE") {
      cleanup();
      process.exit(141);
    }
  });

// ------------------------------------------------------------------ build

async function buildTarball() {
  const given = opt("--tarball", null);
  if (given) return resolve(given);
  const pulled = await image(BUILD_IMAGE);
  if (!pulled.ok) throw Error(`cannot pull ${BUILD_IMAGE}: ${pulled.note}`);
  const name = `pymtheg-acc-build-${RUN_ID}`;
  if ((await run(BUILD_IMAGE, name)).status !== 0)
    throw Error("cannot start the build container");
  docker("exec", name, "mkdir", "-p", "/build");
  // Copy the source tree only: no node_modules, build output, evidence or research.
  const tar = spawnSync(
    "tar",
    [
      "-c",
      "--exclude=./node_modules",
      "--exclude=./dist",
      "--exclude=./dist-web",
      "--exclude=./evidence",
      "--exclude=./research",
      "--exclude=./.git",
      "--exclude=./.pymtheg",
      "--exclude=*.tgz",
      "-C",
      REPO,
      ".",
    ],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  if (tar.status !== 0) throw Error("tar failed " + String(tar.stderr));
  sh("docker", ["cp", "-", `${name}:/build`], {
    input: tar.stdout,
    allowFail: false,
  });
  for (const [step, command] of [
    ["npm-ci", "npm ci --no-audit --no-fund"],
    ["npm-run-build", "npm run build"],
    ["npm-pack", "npm pack --json > /build/pack.json"],
  ] as [string, string][]) {
    const started = Date.now();
    const r = await dockerStream(
      ["exec", "-w", "/build", name, "sh", "-c", command],
      "build|",
    );
    const warnings = [
      ...new Set(
        r.out
          .split("\n")
          .filter((l) => /npm (warn|WARN|ERR)/.test(l))
          .map((l) => l.trim().slice(0, 200)),
      ),
    ];
    add("0-build", step, {
      command,
      network: step === "npm-ci",
      exitCode: r.code,
      status: r.code === 0 ? "pass" : "fail",
      reason:
        r.code === 0
          ? `${((Date.now() - started) / 1000).toFixed(1)} s (observation); ${warnings.length} npm warning lines`
          : r.out.trim().split("\n").slice(-3).join(" | "),
      outputBytes: Buffer.byteLength(r.out),
      durationMs: Date.now() - started,
      excerpt: r.out.trim().slice(-360),
      observation: { npmWarnings: warnings.slice(0, 12) },
    });
    if (r.code !== 0) throw Error(`build step ${step} failed`);
  }
  const pack = (
    JSON.parse(docker("exec", name, "cat", "/build/pack.json").stdout) as {
      filename: string;
    }[]
  )[0]!;
  mkdirSync(join(SCRATCH, "pkg"), { recursive: true });
  const local = join(SCRATCH, "pkg", pack.filename);
  docker("cp", `${name}:/build/${pack.filename}`, local);
  removeContainer(name);
  // Keep a copy outside the per-run scratch so `--tarball` can reuse it.
  const kept = join(
    process.env.PYM_SCRATCH ?? tmpdir(),
    `acceptance-tarball-${RUN_ID}`,
  );
  mkdirSync(kept, { recursive: true });
  copyFileSync(local, join(kept, pack.filename));
  log(`tarball kept at ${join(kept, pack.filename)} (reuse with --tarball)`);
  return join(kept, pack.filename);
}

function inspectTarball(tgz: string) {
  const list = sh("tar", ["-tvzf", tgz], { allowFail: false })
    .stdout.trim()
    .split("\n");
  const entries = list.map((l) => {
    const parts = l.trim().split(/\s+/);
    return {
      size: Number(parts[2]),
      path: parts
        .slice(5)
        .join(" ")
        .replace(/^package\//, ""),
    };
  });
  const files = entries.filter((e) => !e.path.endsWith("/"));
  const unpacked = files.reduce((n, e) => n + e.size, 0);
  const byTop: Record<string, number> = {};
  for (const e of files) {
    const top = e.path.split("/")[0]!;
    byTop[top] = (byTop[top] ?? 0) + e.size;
  }
  const needed = [
    "dist/cli/main.js",
    "dist-web/index.html",
    "grammars/go/tree-sitter-go.wasm",
    "grammars/rust/tree-sitter-rust.wasm",
    "readers/go/go-reader.wasm",
    "package.json",
    "README.md",
    "pymtheg",
  ];
  const missing = needed.filter((n) => !files.some((f) => f.path === n));
  // TypeScript sources, tests, evidence and research must not ship. Helper
  // sources the product runs (e.g. the Go toolchain helper under src/graph) may.
  const unexpected = files
    .filter(
      (f) =>
        /^(test|evidence|research|web\/src)\//.test(f.path) ||
        /^src\/.*\.tsx?$/.test(f.path),
    )
    .map((f) => f.path);
  const helpers = files
    .filter((f) => /^src\//.test(f.path) && !/\.tsx?$/.test(f.path))
    .map((f) => f.path);
  const summary = {
    file: basename(tgz),
    packedBytes: statSync(tgz).size,
    unpackedBytes: unpacked,
    files: files.length,
    largestTopLevel: Object.entries(byTop)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, v]) => `${k} ${(v / 1048576).toFixed(2)} MiB`),
  };
  const pkg = JSON.parse(
    sh("tar", ["-xzOf", tgz, "package/package.json"]).stdout || "{}",
  ) as {
    private?: boolean;
    engines?: { node?: string };
    optionalDependencies?: Record<string, string>;
  };
  add("0-build", "tarball-contents", {
    command: "tar -tvzf " + basename(tgz),
    status: missing.length || unexpected.length ? "fail" : "pass",
    reason: missing.length
      ? `missing ${missing.join(", ")}`
      : unexpected.length
        ? `unexpected source/test/evidence files: ${unexpected.slice(0, 5).join(", ")}`
        : `${files.length} files, ${(summary.packedBytes / 1048576).toFixed(2)} MiB packed, ${(unpacked / 1048576).toFixed(2)} MiB unpacked`,
    observation: { ...summary, helperSources: helpers },
  });
  add("0-build", "package-private", {
    command: "package.json private",
    required: false,
    status: "observed",
    reason: pkg.private
      ? '"private": true — npm refuses to publish it, so `npx pymtheg` from the registry cannot work; `npx ./pymtheg-*.tgz` works without publishing'
      : 'no "private" flag — npm may publish it (publishing is a manual owner step, not part of this gate)',
  });
  // This gate installs only the tarball it built. Whether `npx pymtheg` works
  // from the npm registry is never tested here, so it is reported as not
  // verified, never as passing, whatever package.json says.
  add("0-build", "registry-npx", {
    command: "npx pymtheg (from the npm registry)",
    required: false,
    status: "observed",
    reason: pkg.private
      ? "not verified: the package is private, so it cannot be on the registry; scenarios install the local tarball only"
      : "not verified: scenarios install the local tarball only; check the published package by hand with `npx pymtheg@<version> --version` from an empty directory",
  });
  add("0-build", "package-engines", {
    command: "package.json engines",
    required: false,
    status: "observed",
    reason: `engines.node ${JSON.stringify(pkg.engines?.node)}; optionalDependencies ${JSON.stringify(pkg.optionalDependencies ?? {})}`,
  });
  return summary;
}

// ------------------------------------------------------------------ scenarios

const TOOLCHAIN_ENV = [
  "-e",
  "PATH=/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "-e",
  "RUSTUP_HOME=/usr/local/rustup",
  "-e",
  "CARGO_HOME=/usr/local/cargo",
];
/**
 * The Go and Rust toolchains, mounted read-only straight from their official
 * images: nothing is copied, so scenario c starts as fast as the others.
 */
const TOOLCHAIN_MOUNTS = TOOLCHAIN_SOURCES.flatMap(([source, paths]) =>
  paths.flatMap((path) => [
    "--mount",
    `type=image,source=${source},target=${path},image-subpath=${path.slice(1)}`,
  ]),
);
/** Root-only preparation before the scenario's own install step. */
async function setup(s: Scenario, name: string) {
  if (s.setup === "git") {
    const r = await dockerAsync(
      "exec",
      "-u",
      "root",
      name,
      "sh",
      "-c",
      "apt-get update -qq && apt-get install -y -qq --no-install-recommends git ca-certificates >/dev/null && rm -rf /var/lib/apt/lists/* && git --version",
    );
    return r.status === 0
      ? { ok: true, note: r.stdout.trim() }
      : {
          ok: false,
          note: "apt-get install git failed: " + r.stderr.slice(-300),
        };
  }
  if (s.setup === "toolchains") {
    const v = await dockerAsync(
      "exec",
      ...TOOLCHAIN_ENV,
      name,
      "sh",
      "-c",
      "env -u HOME -u XDG_CONFIG_HOME go version && cargo --version",
    );
    return v.status === 0
      ? {
          ok: true,
          note: `${TOOLCHAIN_SOURCES.map(([source]) => source).join(", ")}: ${v.stdout.trim().split("\n").join("; ")}`,
        }
      : { ok: false, note: "toolchain check failed: " + v.stderr.slice(-300) };
  }
  return { ok: true, note: "" };
}

/** The images a scenario's container needs. */
const scenarioImages = (s: Scenario) => [
  s.image,
  ...(s.setup === "toolchains"
    ? TOOLCHAIN_SOURCES.map(([toolchain]) => toolchain)
    : []),
];

async function runScenario(s: Scenario, tgz: string) {
  const begun = Date.now();
  log(`scenario ${s.id} (${s.image})`);
  for (const needed of scenarioImages(s)) {
    const pulled = await image(needed);
    if (!pulled.ok) {
      add(s.id, "image", {
        command: `docker pull ${needed}`,
        reason: `image ${needed} is not available: ${pulled.note}`,
      });
      return;
    }
  }
  const name = `pymtheg-acc-${s.id.replace(/[^a-z0-9-]/g, "")}-${RUN_ID}`;
  const started = await run(s.image, name, [
    // npm's own folder (cache, npx store) in memory: npm's installs write
    // thousands of small files, and on the server's shared disk overlapping
    // runs made each install about four times slower. The scenario's writes
    // there are still checked (writes-outside-project searches it too).
    "--tmpfs",
    "/home/node/.npm:exec,size=4g",
    ...(s.setup === "toolchains" ? TOOLCHAIN_MOUNTS : []),
    "--user",
    "node",
    "--memory",
    "16g",
    "--cpus",
    "8",
    "--pids-limit",
    "4096",
  ]);
  if (started.status !== 0) {
    add(s.id, "container", { reason: started.stderr.trim() });
    return;
  }
  try {
    const root = (...cmd: string[]) =>
      dockerAsync("exec", "-u", "root", name, ...cmd);
    await root("mkdir", "-p", "/acc/pkg", "/acc/shims", "/acc/out");
    await dockerAsync("cp", tgz, `${name}:/acc/pkg/`);
    const driverModules = readdirSync(HERE).filter((f) =>
      /^driver(-[a-z]+)?\.ts$/.test(f),
    );
    for (const f of [
      ...driverModules,
      "wording.ts",
      "spawn-trace.cjs",
      "shim.sh",
    ])
      await dockerAsync("cp", join(HERE, f), `${name}:/acc/${f}`);
    await root(
      "sh",
      "-c",
      "for n in java javac quint tlc go cargo rustc rustup; do cp /acc/shim.sh /acc/shims/$n; done; chmod 755 /acc/shims/*",
    );
    await dockerAsync(
      "cp",
      join(REPO, "test/fixtures/acceptance/sample"),
      `${name}:/home/node/project`,
    );
    if (s.restic) {
      if (!existsSync(RESTIC)) {
        add(s.id, "restic-copy", { reason: `no restic checkout at ${RESTIC}` });
        return;
      }
      await dockerAsync("cp", RESTIC, `${name}:/home/node/restic`);
    }
    // The pinned corpora are read-only on the server and docker cp keeps modes.
    await root(
      "sh",
      "-c",
      "chown -R node:node /home/node /acc/out && chmod -R u+w /home/node",
    );
    const nodeVersion = (
      await dockerAsync("exec", name, "node", "--version")
    ).stdout.trim();
    if (s.setup) {
      const { ok, note } = await setup(s, name);
      add(s.id, "setup-" + s.setup, {
        command:
          s.setup === "git"
            ? "apt-get install git (root, network)"
            : "mount Go and Rust toolchains read-only from official images",
        network: s.setup === "git",
        status: ok ? "pass" : "fail",
        reason: note,
      });
      if (!ok) return;
    }
    const env = s.setup === "toolchains" ? TOOLCHAIN_ENV : [];
    const install = await dockerStream(
      [
        "exec",
        ...env,
        "-u",
        "node",
        "-w",
        "/home/node",
        name,
        "node",
        "/acc/driver.ts",
        s.id,
        "install",
      ],
      `${s.id}|`,
    );
    // Cut every network before any step after the install.
    const networks = JSON.parse(
      (
        await dockerAsync(
          "inspect",
          "-f",
          "{{json .NetworkSettings.Networks}}",
          name,
        )
      ).stdout || "{}",
    ) as Record<string, unknown>;
    for (const net of Object.keys(networks))
      await dockerAsync("network", "disconnect", "-f", net, name);
    const runPhase = await dockerStream(
      [
        "exec",
        ...env,
        "-u",
        "node",
        "-w",
        "/home/node/project",
        name,
        "node",
        "/acc/driver.ts",
        s.id,
        "run",
      ],
      `${s.id}|`,
    );
    const got = await dockerAsync(
      "exec",
      name,
      "cat",
      "/acc/out/results.jsonl",
    );
    const rows = got.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Row);
    for (const row of rows)
      results.push({ ...row, image: s.image, node: nodeVersion });
    if (install.code !== 0 || runPhase.code !== 0 || !rows.length)
      add(s.id, "driver", {
        reason: `driver exited ${install.code}/${runPhase.code} with ${rows.length} results: ${runPhase.out.slice(-300)}`,
      });
  } finally {
    await exec("docker", ["rm", "-f", name]);
    containers.delete(name);
    log(
      `scenario ${s.id} finished in ${Math.round((Date.now() - begun) / 1000)} s (observation)`,
    );
  }
}

function compareGraphs() {
  const a = results.filter(
    (r) => r.scenario === "a-node-only" && r.fingerprint,
  );
  const c = results.filter(
    (r) =>
      r.scenario === "c-node-go-rust" &&
      r.fingerprint &&
      !r.step.startsWith("go-toolchain"),
  );
  if (!a.length || !c.length) return;
  const diffs = [];
  for (const row of a) {
    const other = c.find((r) => r.step === row.step);
    if (!other) diffs.push(`${row.step} missing`);
    else if (
      JSON.stringify(row.fingerprint) !== JSON.stringify(other.fingerprint)
    )
      diffs.push(row.step);
  }
  add("c-node-go-rust", "graph-identical-to-node-only", {
    command: "compare graph results of (c) with (a)",
    status: diffs.length ? "fail" : "pass",
    reason: diffs.length
      ? `differs: ${diffs.join(", ")}`
      : `${a.length} graph results identical`,
  });
}

// ------------------------------------------------------------------ report

function report(tarball: TarballSummary, selected: Scenario[]) {
  // Scenarios run at once and finish in any order; the report lists them in
  // the fixed scenario order (a stable sort keeps each one's step order).
  const order = ["0-build", ...SCENARIOS.map((s) => s.id)];
  results.sort((a, b) => order.indexOf(a.scenario) - order.indexOf(b.scenario));
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const requiredFails = results.filter(
    (r) => r.required && r.status === "fail",
  );
  const gaps = results.filter((r) => r.status === "known-gap");
  const verdict = requiredFails.length
    ? "fail"
    : gaps.length
      ? "known-gaps"
      : "pass";
  const doc = {
    schema: "pymtheg.acceptance/v1",
    generatedAt: new Date().toISOString(),
    commit: opt("--commit", null),
    verdict,
    counts,
    docker: dockerQuiet("version", "-f", "{{.Server.Version}}").stdout.trim(),
    tarball,
    scenarios: selected.map(({ id, image, proves }) => ({ id, image, proves })),
    results: results.map(({ ...row }) => {
      delete row.fingerprint;
      return row;
    }),
  };
  mkdirSync(RUN_OUT, { recursive: true });
  writeFileSync(
    join(RUN_OUT, "latest.json"),
    JSON.stringify(doc, null, 2) + "\n",
  );
  const cell = (t: string | undefined) =>
    String(t ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ")
      .slice(0, 220);
  const lines = [
    "# Clean-machine acceptance — latest run",
    "",
    `Generated ${doc.generatedAt} from commit ${doc.commit ?? "unknown"} by \`scripts/acceptance/run.ts\`. Verdict: **${verdict}**.`,
    "",
    `Counts: ${Object.entries(counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(
        ", ",
      )}. Tarball ${tarball.file}: ${(tarball.packedBytes / 1048576).toFixed(2)} MiB packed, ${(tarball.unpackedBytes / 1048576).toFixed(2)} MiB unpacked, ${tarball.files} files.`,
    "",
    "Durations, sizes and memory are observations on the dev server, not limits.",
    "",
  ];
  // An empty gap list is the normal, releasable state.
  lines.push("## Known gaps", "");
  if (gaps.length) {
    lines.push("| Scenario | Step | Chunk | Reason |", "|---|---|---|---|");
    for (const r of gaps)
      lines.push(
        `| ${r.scenario} | ${cell(r.step)} | ${r.chunk} | ${cell(r.reason)} |`,
      );
  } else lines.push("None.");
  lines.push("");
  for (const s of [
    {
      id: "0-build",
      proves:
        "Release build: npm ci, npm run build, npm pack in a node:24.21.0 container.",
    },
    ...doc.scenarios,
  ]) {
    const rows = results.filter((r) => r.scenario === s.id);
    if (!rows.length) continue;
    lines.push(
      `## ${s.id}`,
      "",
      s.proves,
      "",
      "| Step | Status | Exit | Req. | Reason |",
      "|---|---|---|---|---|",
    );
    for (const r of rows)
      lines.push(
        `| ${cell(r.step)} | ${r.status}${r.chunk ? " (" + r.chunk + ")" : ""} | ${r.exitCode ?? "–"} | ${r.required ? "yes" : "no"} | ${cell(r.reason)} |`,
      );
    lines.push("");
  }
  writeFileSync(join(RUN_OUT, "latest.md"), lines.join("\n"));
  log(
    `verdict ${verdict}; ${JSON.stringify(counts)}; wrote ${RUN_OUT}/latest.{json,md}`,
  );
  printLine(`REPORT=${RUN_OUT}`);
  return verdict;
}

// ------------------------------------------------------------------ main

let code: number | undefined;
try {
  const wanted = opt("--scenarios", null)?.split(",").filter(Boolean);
  const unknown = (wanted ?? []).filter(
    (w) => !SCENARIOS.some((s) => s.id === w),
  );
  if (unknown.length)
    throw Object.assign(
      Error(
        `unknown scenario(s): ${unknown.join(", ")}; known: ${SCENARIOS.map((s) => s.id).join(", ")}`,
      ),
      { usage: true },
    );
  if (wanted && !wanted.length)
    throw Object.assign(Error("--scenarios names no scenario"), {
      usage: true,
    });
  const selected = SCENARIOS.filter((s) => !wanted || wanted.includes(s.id));
  const packOnly = flag("--pack-only");
  const needed = new Set([
    ...(opt("--tarball", null) ? [] : [BUILD_IMAGE]),
    ...(packOnly ? [] : selected.flatMap(scenarioImages)),
  ]);
  if (flag("--list-images")) {
    console.log([...needed].join("\n"));
    rmSync(SCRATCH, { recursive: true, force: true });
    process.exit(0);
  }
  reapOrphans();
  // Every missing image is pulled now, alongside the tarball build.
  for (const name of needed) void image(name);
  const tgz = await buildTarball();
  if (packOnly) {
    printLine(`TARBALL=${tgz}`);
    code = 0;
  } else {
    const tarball = inspectTarball(tgz);
    // Each scenario has its own container, so they all run at once.
    await Promise.all(selected.map((s) => runScenario(s, tgz)));
    compareGraphs();
    const verdict = report(tarball, selected);
    code = verdict === "pass" ? 0 : verdict === "known-gaps" ? 2 : 1;
  }
} catch (e) {
  log(
    ((e as HarnessError).usage ? "usage error: " : "harness error: ") +
      ((e as HarnessError).usage
        ? (e as HarnessError).message
        : ((e as HarnessError)?.stack ?? (e as string))),
  );
  if (!(e as HarnessError).usage && results.length)
    try {
      report(
        { file: null, packedBytes: 0, unpackedBytes: 0, files: 0 },
        SCENARIOS,
      );
    } catch {
      // The harness error above is already the reported outcome.
    }
  code =
    !(e as HarnessError).usage && results.some((r) => r.status === "fail")
      ? 1
      : 3;
} finally {
  cleanup();
}
process.exit(code);
