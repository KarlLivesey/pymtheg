// SPDX-License-Identifier: MIT
// The core CLI, link, Studio and legacy-init steps every scenario runs.

import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  BROKEN,
  BROKEN_DIAGNOSTIC,
  DESIGN,
  HOME,
  PROJECT,
  SAMPLE_SOURCE_FILES,
  VIOLATION,
  baseEnv,
} from "./driver-env.ts";
import {
  all,
  callers,
  exit,
  graphFingerprint,
  hasLine,
  includes,
  json,
  linkSummary,
  propertyRows,
  same,
  snapshotTree,
  treeChanges,
} from "./driver-expect.ts";
import { mcpSteps } from "./driver-mcp.ts";
import { killGroup, run } from "./driver-process.ts";
import { parseJson, step } from "./driver-record.ts";
import type { Json, Pym, StepDef } from "./driver-record.ts";

// ---------------------------------------------------------------- Studio

async function studioSteps(pym: Pym) {
  const cmd = pym(["studio", PROJECT, "--port", "0"]);
  const child = spawn(cmd[0]!, cmd.slice(1), {
    cwd: PROJECT,
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "",
    stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) =>
    child.on("close", (code, signal) => resolve({ code, signal })),
  );
  const url = await new Promise<{ origin: string; token: string } | null>(
    (resolve) => {
      const timer = setTimeout(() => resolve(null), 300_000);
      child.stdout.on("data", (d) => {
        stdout += d;
        const m = /(http:\/\/127\.0\.0\.1:\d+)\/#token=([0-9a-f]+)/.exec(
          stdout,
        );
        if (m) {
          clearTimeout(timer);
          resolve({ origin: m[1]!, token: m[2]! });
        }
      });
      void exited.then(() => resolve(null));
    },
  );
  const take = () => {
    const io = { stdout, stderr };
    stdout = "";
    stderr = "";
    return io;
  };
  const get = async (path: string, auth: boolean) => {
    const response = await fetch(url!.origin + path, {
      headers: auth ? { authorization: "Bearer " + url!.token } : {},
      signal: AbortSignal.timeout(120_000),
    });
    return {
      http: response.status,
      type: response.headers.get("content-type") ?? "",
      body: await response.text(),
    };
  };
  await step({
    id: "studio-start",
    display: "pymtheg studio PROJECT --port 0 (prints session URL)",
    expect: () => (url ? null : "no session URL printed"),
    run: () => ({ exitCode: null, ...take() }),
  });
  await step({
    id: "studio-status",
    display: "GET /api/project (Bearer session token)",
    run: async () => {
      if (!url)
        return {
          exitCode: null,
          ...take(),
          harnessError: "studio did not start",
        };
      const r = await get("/api/project", true);
      const io = take();
      return {
        exitCode: null,
        http: r.http,
        type: r.type,
        stdout: r.body + io.stdout,
        stderr: io.stderr,
        json: parseJson(r.body),
      };
    },
    expect: (r) =>
      r.http !== 200 || !/json/.test(r.type)
        ? `HTTP ${r.http} ${r.type}`
        : same(r.json?.workspace?.name, "Acceptance shop", "workspace name"),
  });
  await step({
    id: "studio-assets",
    display: "GET / and every script and stylesheet it references",
    skipWording: true, // minified web bundle bytes, not user-facing text
    run: async () => {
      if (!url)
        return {
          exitCode: null,
          ...take(),
          harnessError: "studio did not start",
        };
      const index = await get("/", false);
      const assets = [
        ...index.body.matchAll(
          /<(?:script|link)[^>]+(?:src|href)="(\/[^"]+)"/g,
        ),
      ].map((m) => m[1]!);
      const statuses: [string, number][] = [];
      for (const a of assets) statuses.push([a, (await get(a, false)).http]);
      return { exitCode: null, ...take(), http: index.http, statuses };
    },
    expect: (r) =>
      r.http !== 200
        ? `GET / HTTP ${r.http}`
        : !r.statuses.length
          ? "index.html references no assets"
          : r.statuses
              .filter(([, s]: [string, number]) => s !== 200)
              .map(([a, s]: [string, number]) => `${a} HTTP ${s}`)
              .join(", ") || null,
    note: (r) => `${r.statuses.length} assets HTTP 200`,
  });
  await step({
    id: "studio-stop",
    display: "SIGINT to the studio process group (Ctrl-C)",
    expect: (r) =>
      r.exitCode === 0 || r.exitCode === 130 || r.signal === "SIGINT"
        ? null
        : `exit ${r.exitCode} ${r.signal ?? ""}`,
    run: async () => {
      killGroup(child, "SIGINT");
      const timer = setTimeout(() => killGroup(child, "SIGKILL"), 60_000);
      const { code, signal } = await exited;
      clearTimeout(timer);
      return { exitCode: code, signal, ...take() };
    },
  });
}

/** The steps every install shape must pass. */
export async function coreSteps(
  P: Pym,
  { afterInit = [] }: { afterInit?: StepDef[] } = {},
) {
  await step({
    id: "help",
    cmd: P(["--help"]),
    expect: all(
      exit(0),
      includes("graph index"),
      includes("link requirement"),
      includes("init [DIRECTORY]"),
    ),
  });
  await step({
    id: "version",
    cmd: P(["--version"]),
    expect: all(exit(0), (r) =>
      /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?\n?$/.test(r.stdout)
        ? null
        : `version output ${JSON.stringify(r.stdout)}`,
    ),
  });
  // init: identity created; nothing outside .pymtheg/ created or changed.
  const rootBefore = snapshotTree(PROJECT);
  await step({
    id: "init",
    cmd: P(["init", PROJECT, "--name", "Acceptance shop"]),
    expect: all(
      exit(0),
      includes("3 existing documents found"),
      () =>
        existsSync(join(PROJECT, ".pymtheg/project.json"))
          ? null
          : "no .pymtheg/project.json",
      () =>
        same(
          treeChanges(rootBefore, snapshotTree(PROJECT)),
          [],
          "files changed outside .pymtheg/ by init",
        ),
    ),
  });
  const metadata = () =>
    ["project.json", "settings.json"].map((f) => {
      try {
        return readFileSync(join(PROJECT, ".pymtheg", f), "utf8");
      } catch {
        return null;
      }
    });
  const before = metadata();
  await step({
    id: "init-repeat",
    cmd: P(["init", PROJECT]),
    expect: all(exit(0), () =>
      before.includes(null)
        ? "no metadata after init"
        : same(metadata(), before, "metadata bytes after re-init"),
    ),
  });
  for (const extra of afterInit) await step(extra);
  await step({
    id: "doctor",
    cmd: P(["doctor", "--format", "json"]),
    expect: all(
      exit(0),
      json((j) => {
        const checks = j.checks ?? [];
        const notReady = checks
          .filter((c: Json) => c.status !== "ready")
          .map((c: Json) => `${c.name}: ${c.status}`);
        return !checks.length
          ? "no checks"
          : notReady.length
            ? `not ready: ${notReady.join(", ")}`
            : null;
      }),
    ),
    note: (r) => r.json.checks.map((c: Json) => c.name).join(", ") + ": ready",
  });
  await step({
    id: "check-valid",
    cmd: P(["check", DESIGN, "--format", "json"]),
    expect: all(
      exit(0),
      json((j) => same((j.diagnostics ?? null)?.length, 0, "diagnostics")),
    ),
  });
  const allClean = (exhaustive: boolean) => [
    ["chargedOnce", "no_counterexample", "complete", exhaustive],
    ["shippedOnlyWhenPaid", "no_counterexample", "complete", exhaustive],
    ["state-domains", "no_counterexample", "complete", exhaustive],
  ];
  await step({
    id: "verify-valid",
    cmd: P(["verify", DESIGN, "--entry", "Order", "--format", "json"]),
    expect: all(
      exit(0),
      json((j) =>
        same(
          propertyRows(j, ["outcome", "completion", "exhaustive"]),
          allClean(true),
          "verify results",
        ),
      ),
    ),
  });
  await step({
    id: "simulate-valid",
    cmd: P([
      "simulate",
      DESIGN,
      "--entry",
      "Order",
      "--seed",
      "42",
      "--max-steps",
      "6",
      "--max-samples",
      "200",
      "--format",
      "json",
    ]),
    expect: all(
      exit(0),
      json((j) =>
        same(
          propertyRows(j, ["outcome", "completion", "exhaustive"]),
          allClean(false),
          "simulate results",
        ),
      ),
    ),
  });
  // A real behaviour violation must be reported as one (exhaustive search finds it).
  await step({
    id: "verify-violation",
    expectFail: true,
    cmd: P(["verify", VIOLATION, "--entry", "Overcharge", "--format", "json"]),
    expect: all(
      exit(1),
      json((j) =>
        same(
          propertyRows(j, ["outcome", "completion"]),
          [
            ["chargedOnce", "counterexample", "complete"],
            ["state-domains", "no_counterexample", "complete"],
          ],
          "verify results on the violating design",
        ),
      ),
    ),
  });
  await step({
    id: "check-broken",
    expectFail: true,
    cmd: P(["check", BROKEN]),
    expect: all(exit(1), hasLine(BROKEN_DIAGNOSTIC)),
  });
  await step({
    id: "verify-broken",
    expectFail: true,
    cmd: P(["verify", BROKEN, "--entry", "BrokenOrder"]),
    expect: all(exit(1), hasLine(BROKEN_DIAGNOSTIC)),
  });
  await step({
    id: "graph-index",
    cmd: P(["graph", "index", "--root", PROJECT, "--json"]),
    expect: all(
      exit(0),
      json((j) =>
        j.status !== "ok"
          ? `status ${j.status}`
          : j.failedFiles?.length
            ? `failed files: ${j.failedFiles.map((f: Json) => f.path).join(", ")}`
            : same(j.counts?.files, SAMPLE_SOURCE_FILES, "indexed files"),
      ),
    ),
    note: (r) =>
      `${r.json.counts.files} files, ${r.json.counts.symbols} symbols, ${r.json.counts.links} links`,
    fingerprint: graphFingerprint,
  });
  await step({
    id: "graph-status",
    cmd: P(["graph", "status", "--root", PROJECT, "--json"]),
    expect: all(
      exit(0),
      json((j) =>
        j.status !== "ok"
          ? `status ${j.status}`
          : j.staleFiles?.length
            ? "stale files right after index"
            : same(
                (j.modules ?? []).map((m: Json) => m.id).sort(),
                ["go", "rust", "typescript"],
                "modules",
              ),
      ),
    ),
  });
  // Five cross-file calls and one same-file call; each must be exactly this
  // caller, in this file, with definite certainty.
  const q = (id: string, symbol: string, expected: [string, string][]) =>
    step({
      id,
      cmd: P(["graph", "callers", symbol, "--root", PROJECT, "--json"]),
      expect: callers(symbol, expected),
      note: linkSummary,
      fingerprint: graphFingerprint,
    });
  await q("graph-ts-callers", "formatTotal", [
    ["renderBasket", "web/src/main.ts"],
  ]);
  await q("graph-ts-callers-2", "roundCents", [
    ["formatTotal", "web/src/format.ts"],
  ]);
  await q("graph-go-callers", "ComputeTotal", [["main", "service/main.go"]]);
  await q("graph-go-same-package", "taxFor", [
    ["ComputeTotal", "service/pricing/total.go"],
  ]);
  await q("graph-rust-callers", "apply_discount", [
    ["main", "engine/src/main.rs"],
  ]);
  await q("graph-rust-same-file", "percent_of", [
    ["apply_discount", "engine/src/discount.rs"],
  ]);
  await step({
    id: "graph-ts-path",
    cmd: P([
      "graph",
      "path",
      "renderBasket",
      "roundCents",
      "--root",
      PROJECT,
      "--json",
    ]),
    expect: all(
      exit(0),
      json((j) =>
        same(
          [j.data?.found, j.data?.certainty],
          [true, "definite"],
          "path renderBasket → roundCents",
        ),
      ),
    ),
    fingerprint: graphFingerprint,
  });
  await step({
    id: "graph-search",
    cmd: P(["graph", "search", "Total", "--root", PROJECT, "--json"]),
    expect: all(
      exit(0),
      json((j) =>
        same(
          (j.data?.matches ?? []).map((m: Json) => m.name).sort(),
          ["ComputeTotal", "formatTotal", "total.go"],
          "matches for Total (two symbols, one file)",
        ),
      ),
    ),
    fingerprint: graphFingerprint,
  });
  await linkSteps(P);
  await mcpSteps(P);
  await studioSteps(P);
  await legacyInit(P);
}

/**
 * `pymtheg link` (R1-D): requirement plan:R2 linked to a Go, a Rust and a TypeScript
 * symbol; `check` passes; a body edit makes exactly that link `changed` and
 * `check` exit 1; `refresh` makes it ok again. The edit is undone (and
 * refreshed) at the end so the project is unchanged for later steps.
 */
async function linkSteps(P: Pym) {
  const root = ["--root", PROJECT, "--json"];
  const DISCOUNT = join(PROJECT, "engine/src/discount.rs");
  const original = readFileSync(DISCOUNT, "utf8");
  const ids: Record<string, Json> = {};
  await step({
    id: "link-requirement",
    cmd: P([
      "link",
      "requirement",
      "R2",
      "--title",
      "Totals are computed from item prices",
      ...root,
    ]),
    expect: all(
      exit(0),
      json((j) =>
        same([j.status, j.record?.id], ["created", "plan:R2"], "requirement"),
      ),
    ),
  });
  for (const [lang, symbol] of [
    ["go", "ComputeTotal"],
    ["rust", "apply_discount"],
    ["ts", "formatTotal"],
  ] as [string, string][])
    await step({
      id: `link-add-${lang}`,
      cmd: P(["link", "add", "R2", symbol, ...root]),
      expect: all(
        exit(0),
        json((j) => {
          ids[symbol] = j.link?.id;
          return same(
            [j.status, typeof j.link?.id],
            ["created", "string"],
            `link to ${symbol}`,
          );
        }),
      ),
    });
  const states = (j: Json) =>
    (j.links ?? [])
      .map(
        (l: Json) =>
          `${l.current?.name ?? l.link?.symbol?.identity}:${l.state}`,
      )
      .sort();
  const allOk = ["ComputeTotal:ok", "apply_discount:ok", "formatTotal:ok"];
  await step({
    id: "link-list",
    cmd: P(["link", "list", "--record", "R2", ...root]),
    expect: all(
      exit(0),
      json(
        (j) =>
          same(states(j), allOk, "links of R2") ??
          same(j.counts?.ok, 3, "ok count"),
      ),
    ),
  });
  const check = (
    id: string,
    code: number,
    expectedStates: string[],
    extra: Partial<StepDef> = {},
  ) =>
    step({
      id,
      cmd: P(["link", "check", ...root]),
      ...extra,
      expect: all(
        exit(code),
        json(
          (j) =>
            same(states(j), expectedStates, "link states") ??
            same(j.passed, code === 0, "passed"),
        ),
      ),
    });
  await check("link-check", 0, allOk);
  writeFileSync(
    DISCOUNT,
    original.replace(
      "cents - percent_of(cents, percent)",
      "cents - percent_of(cents, percent) * 1",
    ),
  );
  await check(
    "link-check-after-edit",
    1,
    ["ComputeTotal:ok", "apply_discount:changed", "formatTotal:ok"],
    { expectFail: true },
  );
  const refresh = (id: string) =>
    step({
      id,
      display: "pymtheg link refresh <apply_discount link> --json",
      run: () =>
        run(
          P([
            "link",
            "refresh",
            ids.apply_discount ?? "missing-link-id",
            ...root,
          ]),
        ),
      expect: all(
        exit(0),
        json((j) => same(j.status, "refreshed", "refresh status")),
      ),
    });
  await refresh("link-refresh");
  await check("link-check-after-refresh", 0, allOk);
  writeFileSync(DISCOUNT, original);
  await refresh("link-refresh-restored");
  await check("link-check-final", 0, allOk);
}

async function legacyInit(P: Pym) {
  const legacy = join(HOME, "legacy");
  rmSync(legacy, { recursive: true, force: true });
  cpSync(PROJECT, legacy, {
    recursive: true,
    filter: (src) => !src.includes("/.pymtheg") && !src.includes("/.git"),
  });
  mkdirSync(join(legacy, ".pymtheg-studio"));
  writeFileSync(join(legacy, ".pymtheg-studio", "old.json"), "{}");
  await step({
    id: "init-with-legacy-folder",
    display: "pymtheg init (project with an old .pymtheg-studio/ folder)",
    cmd: P(["init", legacy]),
    cwd: legacy,
    expect: all(
      exit(0),
      includes(".pymtheg-studio", "a notice naming the old folder"),
      () =>
        readFileSync(join(legacy, ".pymtheg-studio", "old.json"), "utf8") ===
        "{}"
          ? null
          : "old folder was changed",
    ),
  });
}
