// SPDX-License-Identifier: MIT
// Install, network, size and write-boundary steps.

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  APP,
  GLOBAL_PREFIX,
  GO_PROJECT,
  GO_TOOLCHAIN_CACHE,
  HOME,
  OUT,
  PROJECT,
  TGZ,
  TOOLCHAIN_TOOLS,
  TRUST_FILE,
  npx,
  scenario,
} from "./driver-env.ts";
import { all, exit } from "./driver-expect.ts";
import type { Check } from "./driver-expect.ts";
import { run } from "./driver-process.ts";
import { excerpt, step } from "./driver-record.ts";
import type { Pym, StepResult } from "./driver-record.ts";

export async function networkOff() {
  await step({
    id: "network-off",
    display:
      "fetch https://registry.npmjs.org/ and http://1.1.1.1/ must both fail",
    harnessOutput: true,
    run: async () => {
      const reached: string[] = [];
      for (const target of ["https://registry.npmjs.org/", "http://1.1.1.1/"]) {
        try {
          await fetch(target, { signal: AbortSignal.timeout(15_000) });
          reached.push(target);
        } catch {
          // Unreachable targets are left out of the list.
        }
      }
      return { exitCode: null, reached };
    },
    expect: (r) =>
      r.reached.length ? `still reachable: ${r.reached.join(", ")}` : null,
  });
  writeFileSync(join(OUT, ".marker"), "");
}

/**
 * After the whole scenario, nothing outside these places may have been created
 * or modified (files newer than the marker written after the install):
 *  - the project folders the scenario works in (sample, legacy copy, Go
 *    project, restic, the local-install app);
 *  - npm's own cache, logs, npx store and update-notifier stamp
 *    (~/.npm/_cacache, _logs, _npx, _update-notifier-last-checked): npm and
 *    npx write there on every invocation, not Pymtheg;
 *  - the checkout trust answers and their SQLite lock (D22), and the
 *    toolchain cache for the trusted Go fixture and the machine-wide tools
 *    folder its helper is built into;
 *  - /tmp/node-compile-cache: Node's module compile cache, which the npm CLI
 *    enables for itself (Pymtheg's source never calls enableCompileCache);
 *  (Nothing for Go: the product runs go in a closed environment without HOME,
 *  so go writes nothing to ~/.config/go or ~/.cache; the harness's own
 *  `go version` also runs without HOME.)
 *  - /acc, the harness's own files;
 *  - ~/.cache/pymtheg/rust-derived-locks: Cargo's kept resolution of a Rust
 *    workspace without Cargo.lock (cargo-lock-cache.ts), written only once
 *    Cargo was asked.
 */
export async function writesOutside() {
  const npmOwn = [
    "_cacache/",
    "_logs/",
    "_npx/",
    "_update-notifier-last-checked",
  ].map((p) => `${HOME}/.npm/${p}`);
  const rustLocks = `${HOME}/.cache/pymtheg/rust-derived-locks/`;
  const allowed = [
    `${PROJECT}/`,
    `${HOME}/legacy/`,
    `${GO_PROJECT}/`,
    `${HOME}/restic/`,
    `${APP}/`,
    ...npmOwn,
    "/tmp/node-compile-cache/",
    "/acc/",
    rustLocks,
  ];
  if (scenario === "c-node-go-rust")
    allowed.push(GO_TOOLCHAIN_CACHE + "/", TOOLCHAIN_TOOLS + "/");
  const trustFiles = new Set([
    TRUST_FILE,
    join(HOME, ".config", "pymtheg", "trust.lock.sqlite"),
  ]);
  const allowedLocation = (path: string) =>
    trustFiles.has(path)
      ? path
      : allowed.find((prefix) => path.startsWith(prefix));
  await step({
    id: "writes-outside-project",
    display:
      "writes stay in project folders, trust files, toolchain, npm and Node caches, and harness files; nothing inside the installed package",
    harnessOutput: true,
    // ~/.npm is its own (in-memory) file system in the harness's containers,
    // so -xdev from / alone would not enter it; sort -u drops the repeats
    // when it is not.
    cmd: [
      "sh",
      "-c",
      `find / ${HOME}/.npm -xdev \\( -path /proc -o -path /sys -o -path /dev \\) -prune -o -newer ${OUT}/.marker \\( -type f -o -type l \\) -print 2>/dev/null | sort -u`,
    ],
    expect: (r) => {
      // Never inside the installed package, wherever it is installed (also
      // checked byte-for-byte by install-unchanged).
      const outside = r.stdout
        .split("\n")
        .filter(Boolean)
        .filter(
          (p) => p.includes("/node_modules/pymtheg/") || !allowedLocation(p),
        );
      return outside.length
        ? `written outside the allowed places: ${outside.slice(0, 8).join(", ")}${outside.length > 8 ? ` (+${outside.length - 8})` : ""}`
        : null;
    },
    note: (r) => {
      const counts: Record<string, number> = {};
      for (const p of r.stdout.split("\n").filter(Boolean)) {
        const a = allowedLocation(p) ?? "other";
        counts[a] = (counts[a] ?? 0) + 1;
      }
      return (
        "all inside allowed places: " +
        Object.entries(counts)
          .map(([k, v]) => `${k.replace(HOME, "~")} ${v}`)
          .join("; ")
      );
    },
  });
}

function sizeOf(path: string) {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const p = stack.pop()!;
    let st;
    try {
      st = lstatSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory())
      for (const e of readdirSync(p)) stack.push(join(p, e));
    else total += st.size;
  }
  return total;
}

/** The folder holding the installed pymtheg and its dependencies, and every file's size and SHA-256. */
export function installTree() {
  const global = join(GLOBAL_PREFIX, "lib/node_modules/pymtheg");
  const local = join(APP, "node_modules");
  // npx: the whole store folder (every spec's install), so a second install or
  // any write into an installed package shows up.
  const root = existsSync(global)
    ? global
    : existsSync(join(local, "pymtheg"))
      ? local
      : existsSync(join(HOME, ".npm/_npx"))
        ? join(HOME, ".npm/_npx")
        : null;
  const files: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e),
        r = rel ? `${rel}/${e}` : e,
        st = lstatSync(p);
      if (st.isDirectory()) walk(p, r);
      else
        files[r] = st.isSymbolicLink()
          ? `link`
          : `${st.size}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
    }
  };
  if (root) walk(root, "");
  return { root, files };
}

function installedRoot(kind: string) {
  if (kind === "global") return join(GLOBAL_PREFIX, "lib/node_modules/pymtheg");
  if (kind === "local") return join(APP, "node_modules/pymtheg");
  const base = join(HOME, ".npm/_npx");
  for (const dir of existsSync(base) ? readdirSync(base) : []) {
    const candidate = join(base, dir, "node_modules/pymtheg");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function installSize() {
  return step({
    id: "install-size",
    observe: true,
    harnessOutput: true,
    run: () => {
      const roots = [
        join(HOME, ".npm/_npx"),
        join(HOME, ".npm/_cacache"),
        GLOBAL_PREFIX,
        join(APP, "node_modules"),
      ].filter(existsSync);
      const sizes = roots.map(
        (p) =>
          `${p.replace(HOME, "~")} ${(sizeOf(p) / 1048576).toFixed(1)} MiB`,
      );
      const pkg = ["npx", "global", "local"]
        .map(installedRoot)
        .find((p) => p && existsSync(p));
      // Nested node_modules for a global install, hoisted otherwise.
      const modules = pkg
        ? existsSync(join(pkg, "node_modules"))
          ? join(pkg, "node_modules")
          : join(pkg, "..")
        : null;
      const packages: [string, number][] = [];
      if (modules)
        for (const e of readdirSync(modules)) {
          if (e.startsWith(".")) continue;
          const names = e.startsWith("@")
            ? readdirSync(join(modules, e)).map((n) => `${e}/${n}`)
            : [e];
          for (const n of names) packages.push([n, sizeOf(join(modules, n))]);
        }
      packages.sort((a, b) => b[1] - a[1]);
      return {
        exitCode: 0,
        stdout: sizes.join("; "),
        largest: packages
          .slice(0, 10)
          .map(([n, b]) => `${n} ${(b / 1048576).toFixed(1)} MiB`),
        packageCount: packages.length,
      };
    },
    note: (r) => `${r.stdout} (apparent file sizes)`,
    observation: (r) => ({
      packages: r.packageCount,
      largestPackages: r.largest,
    }),
  });
}

const npmWarnings = (r: StepResult) =>
  [
    ...new Set(
      (r.stdout + "\n" + r.stderr)
        .split("\n")
        .filter((l) => /npm (warn|WARN|error|ERR)/.test(l))
        .map((l) => l.trim().slice(0, 200)),
    ),
  ].slice(0, 12);

export function installStep(
  id: string,
  cmd: string[],
  cwd: string,
  extraExpect: Check = () => null,
) {
  return step({
    id,
    cmd,
    cwd,
    expect: all(exit(0), extraExpect),
    skipWarnings: true, // npm's own install output; Node warnings are checked on every later step
    note: (r) =>
      `${(r.durationMs! / 1000).toFixed(1)} s (observation); ${npmWarnings(r).length} npm warning lines`,
    observation: (r) => ({ npmWarnings: npmWarnings(r) }),
  });
}

/**
 * The program npx runs for the tarball, asked of npx itself (offline, from the
 * store the install filled). Later steps run that program directly: an
 * offline `npx file:<tgz>` re-reads the whole tarball on every call (about
 * 5 s of CPU each), which made a scenario take minutes, while the installed
 * files and the command line are the same.
 */
export async function npxProgram(): Promise<Pym> {
  let program = "";
  await step({
    id: "npx-program",
    display:
      "npx --yes --package file:/acc/pkg/pymtheg-*.tgz -c 'command -v pymtheg' (offline)",
    // Not harness output: npm's own launcher runs here, so its Node
    // warnings, stack traces and wording fail the step as they would on any
    // command (later steps run the program without npm).
    run: async () => {
      const r = await run(
        [
          "npx",
          "--yes",
          "--package",
          "file:" + TGZ,
          "-c",
          "command -v pymtheg",
        ],
        { cwd: HOME },
      );
      const path = r.stdout.trim();
      if (r.exitCode === 0 && path.startsWith(join(HOME, ".npm/_npx/")))
        program = path;
      return r;
    },
    expect: all(exit(0), (r) =>
      program ? null : `npx resolves pymtheg to ${JSON.stringify(r.stdout)}`,
    ),
    note: (r) => r.stdout.trim().replace(HOME, "~"),
  });
  // Unresolved: keep checking every command through npx (the step above fails).
  return (args) => (program ? [program, ...args] : npx(args));
}

export async function npxAbsolute() {
  await step({
    id: "npx-absolute-path",
    display: "npx --yes /acc/pkg/pymtheg-*.tgz --help (absolute path)",
    cmd: ["npx", "--yes", TGZ, "--help"],
    cwd: HOME,
    observe: true,
    harnessOutput: true,
    note: (r) =>
      r.exitCode === 0
        ? "works"
        : `exit ${r.exitCode}: ${excerpt(r.stdout + r.stderr, 120)}`,
  });
}
