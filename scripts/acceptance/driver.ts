// SPDX-License-Identifier: MIT
// In-container acceptance driver. Runs inside a fresh node:*-bookworm-slim
// container as the unprivileged `node` user, with only the packed tarball, the
// sample project and these harness files copied in. The host orchestrator
// (run.ts) calls it once per phase:
//
//   node /acc/driver.ts SCENARIO install   network on: install the tarball
//   node /acc/driver.ts SCENARIO run       network off: every other step
//
// Each step appends one JSON line to /acc/out/results.jsonl. Nothing here
// asserts on elapsed time; durations and sizes are observations only.
// Uses only Node built-ins (the container has nothing else).
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  ACC,
  APP,
  BROKEN,
  BROKEN_DIAGNOSTIC,
  DESIGN,
  GLOBAL_PREFIX,
  HOME,
  OUT,
  PROJECT,
  RESULTS,
  SAMPLE_SOURCE_FILES,
  TGZ,
  npx,
  phase,
  scenario,
} from "./driver-env.ts";
import {
  all,
  callers,
  exit,
  hasLine,
  includes,
  json,
  same,
} from "./driver-expect.ts";
import { goOptIn, restic } from "./driver-go.ts";
import {
  installSize,
  installStep,
  installTree,
  networkOff,
  npxAbsolute,
  npxProgram,
  writesOutside,
} from "./driver-install.ts";
import { step } from "./driver-record.ts";
import type { Json, StepDef } from "./driver-record.ts";
import { coreSteps } from "./driver-steps.ts";

// npx keys its store by the spec: the documented `./name.tgz` form and the
// `file:` form the run phase asks for its program (npxProgram) are two
// stores, so the install phase fills both (otherwise npx would quietly install
// the second offline, from its cache, during the run).
const npxInstall = async () => {
  await installStep(
    "install-npx",
    ["npx", "--yes", "./" + TGZ.split("/").pop()!, "--help"],
    join(ACC, "pkg"),
    includes("graph index"),
  );
  await installStep("install-npx-file-spec", npx(["--version"]), HOME);
};

// Init writes these; every later design write adds committed text under
// .pymtheg/design/ and nothing else in the repository.
const INIT_FILES = [
  "?? .pymtheg/.gitignore",
  "?? .pymtheg/design/.gitattributes",
  "?? .pymtheg/design/.gitignore",
  "?? .pymtheg/project.json",
  "?? .pymtheg/settings.json",
];
const gitStatus = (
  id: string,
  {
    designText = false,
    ...extra
  }: { designText?: boolean } & Partial<StepDef> = {},
): StepDef => ({
  id,
  cmd: ["git", "status", "--porcelain", "--untracked-files=all"],
  harnessOutput: true,
  expect: all(exit(0), (r) => {
    const lines = r.stdout.split("\n").filter(Boolean).sort();
    if (!designText) return same(lines, INIT_FILES, "untracked files");
    const other = lines.filter(
      (l) => !INIT_FILES.includes(l) && !l.startsWith("?? .pymtheg/design/"),
    );
    if (other.length)
      return `untracked files outside .pymtheg/design/: ${JSON.stringify(other)}`;
    return (
      same(
        INIT_FILES.filter((f) => !lines.includes(f)),
        [],
        "init files still untracked",
      ) ??
      (lines.some((l) => l.startsWith("?? .pymtheg/design/plan/"))
        ? null
        : "no plan text under .pymtheg/design/plan/")
    );
  }),
  ...extra,
});

/** What one scenario does in each phase. */
type Scenario = { install: () => Promise<unknown>; run: () => Promise<void> };
const scenarios: Record<string, Scenario> = {
  "a-node-only": {
    install: npxInstall,
    run: async () => {
      await networkOff();
      const P = await npxProgram();
      await installSize();
      await npxAbsolute();
      await coreSteps(P);
      await writesOutside();
    },
  },
  "b-node-git": {
    install: npxInstall,
    run: async () => {
      await networkOff();
      const P = await npxProgram();
      await step({
        id: "git-setup",
        harnessOutput: true,
        cmd: [
          "sh",
          "-c",
          "git init -q -b main && git -c user.email=a@example.invalid -c user.name=acc add -A && git -c user.email=a@example.invalid -c user.name=acc commit -qm sample && git status --porcelain",
        ],
        expect: all(exit(0), (r) =>
          r.stdout.trim() ? "tree not clean after commit" : null,
        ),
      });
      await coreSteps(P, {
        afterInit: [
          gitStatus("git-status-after-init"),
          {
            id: "git-tracked-unchanged",
            cmd: [
              "sh",
              "-c",
              "git diff --exit-code --stat && git diff --cached --exit-code --stat",
            ],
            harnessOutput: true,
            expect: exit(0),
          },
        ],
      });
      // After graph, links (edit undone), MCP and Studio: init's files and the design text only.
      await step(gitStatus("git-status-end", { designText: true }));
      await writesOutside();
    },
  },
  "c-node-go-rust": {
    install: npxInstall,
    run: async () => {
      await networkOff();
      const P = await npxProgram();
      await step({
        id: "toolchains-present",
        observe: true,
        harnessOutput: true,
        // Without HOME: Go 1.27's `go version` otherwise writes telemetry
        // counters to ~/.config/go even with GOTELEMETRY=off in the environment
        // (probed); without a home folder it writes nothing. The product's own
        // go runs use a closed environment that has no HOME either.
        cmd: [
          "sh",
          "-c",
          "PATH=$(echo $PATH | sed 's#/acc/shims:##'); env -u HOME -u XDG_CONFIG_HOME go version && cargo --version && rustc --version",
        ],
        note: (r) => r.stdout.trim().split("\n").join("; "),
      });
      await coreSteps(P);
      await goOptIn(P);
      await writesOutside();
    },
  },
  "d-global": {
    install: () =>
      installStep("install-global", ["npm", "install", "--global", TGZ], HOME),
    run: async () => {
      await networkOff();
      await installSize();
      await step({
        id: "bin-location",
        harnessOutput: true,
        cmd: ["sh", "-c", 'readlink -f "$(command -v pymtheg)"'],
        expect: all(exit(0), (r) =>
          r.stdout.trim() ===
          GLOBAL_PREFIX + "/lib/node_modules/pymtheg/dist/cli/main.js"
            ? null
            : `resolves to ${r.stdout.trim()}`,
        ),
      });
      await coreSteps((args) => ["pymtheg", ...args]);
      await writesOutside();
    },
  },
  "d-local": {
    install: async () => {
      mkdirSync(APP, { recursive: true });
      writeFileSync(
        join(APP, "package.json"),
        JSON.stringify({ name: "acc-app", version: "1.0.0", private: true }) +
          "\n",
      );
      await installStep("install-local", ["npm", "install", TGZ], APP);
    },
    run: async () => {
      await networkOff();
      await installSize();
      await coreSteps((args) => [
        "sh",
        "-c",
        `cd ${APP} && exec npx --no-install pymtheg "$@"`,
        "pymtheg",
        ...args,
      ]);
      await writesOutside();
    },
  },
  "f-restic": {
    install: npxInstall,
    run: async () => {
      await networkOff();
      await restic(await npxProgram());
      await writesOutside();
    },
  },
};

// e. Node version edges. engines is "^24.15.0 || >=25.7.0": all three are
// supported, so install, doctor and the core commands are required.
for (const edge of ["e-node-24.15.0", "e-node-25", "e-node-26"])
  scenarios[edge] = {
    install: npxInstall,
    run: async () => {
      await networkOff();
      const P = await npxProgram();
      await step({
        id: "node-version",
        cmd: ["node", "--version"],
        cwd: HOME,
        observe: true,
        harnessOutput: true,
        note: (r) => r.stdout.trim(),
      });
      await step({
        id: "help",
        cmd: P(["--help"]),
        expect: all(exit(0), includes("graph index")),
      });
      await step({ id: "init", cmd: P(["init", PROJECT]), expect: exit(0) });
      await step({
        id: "doctor",
        cmd: P(["doctor", "--format", "json"]),
        expect: all(
          exit(0),
          json((j) => {
            const bad = (j.checks ?? [])
              .filter((c: Json) => c.status !== "ready")
              .map((c: Json) => `${c.name}: ${c.status}`);
            return !j.checks?.length
              ? "no checks"
              : bad.length
                ? `not ready: ${bad.join(", ")}`
                : null;
          }),
        ),
      });
      await step({
        id: "check-valid",
        cmd: P(["check", DESIGN, "--format", "json"]),
        expect: all(
          exit(0),
          json((j) => same(j.diagnostics?.length, 0, "diagnostics")),
        ),
      });
      await step({
        id: "verify-valid",
        cmd: P(["verify", DESIGN, "--entry", "Order"]),
        expect: exit(0),
      });
      await step({
        id: "simulate-valid",
        cmd: P(["simulate", DESIGN, "--entry", "Order", "--seed", "42"]),
        expect: exit(0),
      });
      await step({
        id: "check-broken",
        expectFail: true,
        cmd: P(["check", BROKEN]),
        expect: all(exit(1), hasLine(BROKEN_DIAGNOSTIC)),
      });
      await step({
        id: "graph-index",
        cmd: P(["graph", "index", "--root", PROJECT, "--json"]),
        expect: all(
          exit(0),
          json((j) =>
            j.failedFiles?.length
              ? "failed files"
              : same(j.counts?.files, SAMPLE_SOURCE_FILES, "indexed files"),
          ),
        ),
      });
      await step({
        id: "graph-ts-callers",
        cmd: P([
          "graph",
          "callers",
          "formatTotal",
          "--root",
          PROJECT,
          "--json",
        ]),
        expect: callers("formatTotal", [["renderBasket", "web/src/main.ts"]]),
      });
      await writesOutside();
    },
  };

const chosen = scenarios[scenario as string];
if (!chosen || !["install", "run"].includes(phase as string)) {
  console.error(
    `usage: driver.ts (${Object.keys(scenarios).join("|")}) install|run`,
  );
  process.exit(64);
}
mkdirSync(OUT, { recursive: true });
await chosen[phase as keyof Scenario]();
// The installed package (and the dependencies installed with it) must be
// byte-for-byte unchanged by everything the scenario does: a product that
// writes into its own install folder fails on read-only or root-owned
// installs. Snapshot after the install, compare at the end of the run.
const SNAPSHOT = join(OUT, "install-snapshot.json");
if (phase === "install") writeFileSync(SNAPSHOT, JSON.stringify(installTree()));
else
  await step({
    id: "install-unchanged",
    display:
      "the installed package tree (paths, sizes, SHA-256) is unchanged since the install",
    harnessOutput: true,
    run: () => {
      const before: Json = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
      const after = installTree();
      const changed: string[] = [];
      for (const k of new Set([
        ...Object.keys(before.files),
        ...Object.keys(after.files),
      ]))
        if (before.files[k] !== after.files[k])
          changed.push(
            `${k} (${before.files[k] ? (after.files[k] ? "modified" : "removed") : "added"})`,
          );
      return { exitCode: null, before, after, changed: changed.sort() };
    },
    expect: (r) =>
      r.before.root !== r.after.root
        ? `install root moved: ${r.before.root} → ${r.after.root}`
        : r.changed.length
          ? `changed in ${r.after.root}: ${r.changed.slice(0, 8).join(", ")}${r.changed.length > 8 ? ` (+${r.changed.length - 8})` : ""}`
          : null,
    note: (r) =>
      `${Object.keys(r.after.files).length} files under ${r.after.root.replace(HOME, "~")} unchanged`,
  });
// Aggregate: every backend or toolchain process seen in any step of this phase.
if (phase === "run") {
  const rows = readFileSync(RESULTS, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l): Json => JSON.parse(l));
  // The opted-in Go steps may run `go` (and only `go`; checked per step).
  const seen = rows.filter(
    (r) => r.processes?.length && !r.step.startsWith("go-toolchain-"),
  );
  appendFileSync(
    RESULTS,
    JSON.stringify({
      scenario,
      step: "no-toolchain-processes",
      command:
        "PATH shims + spawn trace: java, javac, quint, tlc, go, cargo, rustc, rustup",
      network: false,
      required: true,
      exitCode: null,
      status: seen.length ? "fail" : "pass",
      reason: seen.length
        ? seen.map((r) => `${r.step}: ${r.processes.join("; ")}`).join(" | ")
        : "log empty in every step",
      outputBytes: 0,
      durationMs: null,
      excerpt: "",
    }) + "\n",
  );
}
