// SPDX-License-Identifier: MIT
// The opted-in Go toolchain steps and the restic corpus steps.

import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  GO_PROJECT,
  GO_TOOLCHAIN_CACHE,
  HOME,
  PROJECT,
  TOOLCHAIN_TOOLS,
  TRUST_FILE,
} from "./driver-env.ts";
import { all, exit, json, same } from "./driver-expect.ts";
import { excerpt, step } from "./driver-record.ts";
import type { Json, Pym, StepResult } from "./driver-record.ts";

// ---------------------------------------------------------------- Go toolchain opt-in

/**
 * Trust the Go checkout and select the real binary in its local answer.
 * The index must run `go` and report the route `used` with upgraded links.
 * Then disable just the Go route and confirm the source-only result.
 */
const goAddLinks = (r: StepResult): string[] =>
  (r.json?.data?.links ?? [])
    .map(
      (l: Json) =>
        `${l.source?.name}@${l.source?.file}:${l.line}->${l.target?.name ?? l.targetName}:${l.certainty}:${l.decidedBy ?? "source"}`,
    )
    .sort();

const ADD_CALLERS_ON = [10, 10, 13, 15, 17].map(
  (line) => `main@main.go:${line}->Add:definite:toolchain`,
);
const REAL_GO = "/usr/local/go/bin/go";
export async function goOptIn(pym: Pym) {
  // The route needs go.mod at the project root, so the opt-in runs on the
  // sample's Go module as a project of its own (the shape a Go repository has).
  // The route accepts only <GOROOT>/bin/go, so the PATH shim (rightly) cannot
  // stand in: the local answer names the real binary, and the spawn trace records it.
  rmSync(GO_PROJECT, { recursive: true, force: true });
  cpSync(join(PROJECT, "service"), GO_PROJECT, { recursive: true });
  await step({
    id: "go-project-init",
    cmd: pym(["init", GO_PROJECT, "--trust"]),
    cwd: GO_PROJECT,
    expect: exit(0),
  });
  const trust = JSON.parse(readFileSync(TRUST_FILE, "utf8"));
  trust.checkouts[GO_PROJECT].toolchain = { go: REAL_GO };
  writeFileSync(TRUST_FILE, JSON.stringify(trust, null, 2) + "\n");
  const settingsFile = join(GO_PROJECT, ".pymtheg/settings.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  await step({
    id: "go-toolchain-index",
    display: "trusted Go checkout with local tool path; graph index --json",
    cmd: pym(["graph", "index", "--root", GO_PROJECT, "--json"]),
    cwd: GO_PROJECT,
    allowToolchain: ["go"],
    expect: (r) => {
      const go = r.json?.toolchain?.go;
      // Evidence that the route really resolved: `go env` is not enough; the
      // helper built from golinks.go must run from the user's toolchain
      // cache (it loads and type-checks the packages): the machine-wide tools
      // folder, or this checkout's folder.
      const goEnv = r.spawns!.some(
        (s) => s.path.split("/").pop() === "go" && s.args[0] === "env",
      );
      const goBuild = r.spawns!.some(
        (s) =>
          s.path.split("/").pop() === "go" &&
          s.args[0] === "build" &&
          s.args.includes("golinks.go"),
      );
      const helper = r.spawns!.filter(
        (s) =>
          s.path.startsWith(`${TOOLCHAIN_TOOLS}/`) ||
          s.path.startsWith(`${GO_TOOLCHAIN_CACHE}/`),
      );
      return (
        exit(0)(r) ??
        (go?.state !== "used"
          ? `toolchain ${excerpt(JSON.stringify(r.json?.toolchain ?? "absent"), 300)}, expected state "used"`
          : !(go.upgradedLinks > 0)
            ? `upgradedLinks ${go.upgradedLinks}, expected > 0`
            : !goEnv
              ? "reported used, but `go env` never ran"
              : !goBuild
                ? "reported used, but `go build … golinks.go` never ran"
                : !helper.length
                  ? `reported used, but the resolving helper never ran (spawns: ${r.spawns!.map((s) => s.path.split("/").pop()).join(", ")})`
                  : null)
      );
    },
    note: (r) =>
      `${r.json.toolchain.go.upgradedLinks} links upgraded; processes: ${r.spawns!.map((s) => [s.path.split("/").pop(), s.args[0]].join(" ")).join(", ")}`,
  });
  await step({
    id: "go-toolchain-callers",
    display:
      "opted in: graph callers Add --json (the generic-result call at main.go:13 is decided by the toolchain)",
    cmd: pym(["graph", "callers", "Add", "--root", GO_PROJECT, "--json"]),
    cwd: GO_PROJECT,
    allowToolchain: ["go"],
    // Exactly five definite calls of (*Cart).Add from main, each decided or
    // confirmed by the toolchain, including line 13 (pricing.First(...).Add(5)).
    // Self-contained: this answer itself must report the route used, not rely
    // on the index step having run go.
    expect: all(
      exit(0),
      json((j) =>
        same(j.toolchain?.go?.state, "used", "toolchain state in this answer"),
      ),
      (r) => same(goAddLinks(r), ADD_CALLERS_ON, "callers of Add, opted in"),
    ),
    note: (r) => goAddLinks(r).join(", "),
  });
  writeFileSync(
    settingsFile,
    JSON.stringify(
      {
        ...settings,
        graph: {
          ...settings.graph,
          toolchain: { ...settings.graph?.toolchain, go: false },
        },
      },
      null,
      2,
    ) + "\n",
  );
  await step({
    id: "go-toolchain-off-again",
    display: "Go route disabled; graph index --json runs no go",
    cmd: pym(["graph", "index", "--root", GO_PROJECT, "--json"]),
    cwd: GO_PROJECT,
    expect: all(
      exit(0),
      json((j) =>
        j.status !== "ok"
          ? `status ${j.status}`
          : "toolchain" in j
            ? `toolchain reported while off: ${JSON.stringify(j.toolchain)}`
            : null,
      ),
    ),
  });
  await step({
    id: "go-source-only-callers",
    display:
      "setting off: graph callers Add --json (source-only: main.go:13 is not a definite caller)",
    cmd: pym(["graph", "callers", "Add", "--root", GO_PROJECT, "--json"]),
    cwd: GO_PROJECT,
    // The same query without the toolchain: the generic-result call is not
    // definite, so the opted-in answer above is the toolchain's doing.
    expect: all(exit(0), (r) =>
      same(
        goAddLinks(r),
        ADD_CALLERS_ON.filter((l) => !l.includes(":13->")).map((l) =>
          l.replace(":toolchain", ":source"),
        ),
        "callers of Add, source-only",
      ),
    ),
    note: (r) => goAddLinks(r).join(", "),
  });
}

// ---------------------------------------------------------------- restic

export async function restic(pym: Pym) {
  const R = join(HOME, "restic");
  const q = (id: string, args: string[]) =>
    step({
      id,
      cmd: pym([...args, "--root", R, "--json"]),
      cwd: R,
      expect: all(
        exit(0),
        json((j) =>
          ["ok", "ambiguous"].includes(j.status) ? null : `status ${j.status}`,
        ),
      ),
      note: (r) =>
        `${r.json.status}; ${JSON.stringify(r.json.resultCounts)}; ${(r.durationMs! / 1000).toFixed(1)} s, peak RSS ≥ ${((r.peakRssKiB ?? 0) / 1024).toFixed(0)} MiB (observations)`,
    });
  await step({
    id: "restic-init",
    cmd: pym(["init", R]),
    cwd: R,
    expect: exit(0),
    note: (r) => `${(r.durationMs! / 1000).toFixed(1)} s (observation)`,
  });
  await step({
    id: "restic-graph-index",
    cmd: pym(["graph", "index", "--root", R, "--json"]),
    cwd: R,
    expect: all(
      exit(0),
      json((j) =>
        j.status !== "ok"
          ? `status ${j.status}`
          : j.failedFiles?.length
            ? `${j.failedFiles.length} failed files`
            : null,
      ),
    ),
    note: (r) =>
      `${r.json.counts.files} files, ${r.json.counts.symbols} symbols, ${r.json.counts.links} links, 0 failed; ${(r.durationMs! / 1000).toFixed(1)} s, peak RSS ≥ ${((r.peakRssKiB ?? 0) / 1024).toFixed(0)} MiB (observations)`,
  });
  await q("restic-status", ["graph", "status"]);
  await q("restic-search", ["graph", "search", "Snapshot", "--limit", "20"]);
  await q("restic-callers", ["graph", "callers", "SaveBlob"]);
  await q("restic-callees", ["graph", "callees", "runBackup"]);
  await q("restic-impact", ["graph", "impact", "LoadIndex", "--depth", "2"]);
  await q("restic-path", ["graph", "path", "runBackup", "SaveBlob"]);
}
