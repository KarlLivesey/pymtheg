// SPDX-License-Identifier: MIT
// Fetching one repository and running each tool on it.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import * as pymtheg from "./adapters/pymtheg.ts";
import * as codegraph from "./adapters/codegraph.ts";
import * as graphify from "./adapters/graphify.ts";
import {
  repoDir,
  languageOf,
  readNormalised,
  summarise,
  writeNormalised,
} from "./lib/common.ts";
import { diff } from "./lib/match.ts";
import { ADAPTERS } from "./run-args.ts";
import {
  binFor,
  log,
  readJson,
  run,
  sameIsolation,
  scrub,
  tail,
  writeJson,
} from "./run-process.ts";
import type { Normalised, Repo } from "./lib/common.ts";
import type { Outcome } from "./lib/report.ts";
import type { Options } from "./run-args.ts";
import type { Pool, RunResult } from "./run-process.ts";

async function fetchRepo(
  repo: Repo,
  o: Options,
): Promise<
  | { ok: true; src: string; error?: undefined }
  | { ok: false; error: string; src?: undefined }
> {
  const src = join(o.work, repoDir(repo.id), "src");
  const marker = join(o.work, repoDir(repo.id), "fetched.json");
  if (
    existsSync(marker) &&
    readJson<{ commit: string }>(marker).commit === repo.commit
  )
    return { ok: true, src };
  rmSync(join(o.work, repoDir(repo.id)), { recursive: true, force: true });
  mkdirSync(src, { recursive: true });
  const env = {
    PATH: process.env.PATH,
    HOME: join(o.work, repoDir(repo.id)),
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (args: string[]) =>
    run(
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "protocol.file.allow=never",
        "-c",
        "advice.detachedHead=false",
        ...args,
      ],
      {
        cwd: src,
        env,
        timeoutMs: 600_000,
        isolate: false,
        timeFile: join(o.work, repoDir(repo.id), "git.time"),
      },
    );
  let last: RunResult | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const steps = [
      ["init", "-q"],
      ["fetch", "-q", "--depth", "1", "--no-tags", repo.url, repo.commit],
      ["checkout", "-q", "--detach", "FETCH_HEAD"],
    ];
    let ok = true;
    for (const s of steps) {
      last = await git(s);
      if (last.code !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const head = (await git(["rev-parse", "HEAD"])).stdout.trim();
      if (head !== repo.commit)
        return {
          ok: false,
          error: `checked out ${head}, expected ${repo.commit}`,
        };
      writeJson(marker, { commit: repo.commit, url: repo.url });
      return { ok: true, src };
    }
  }
  return {
    ok: false,
    error: scrub(tail(last?.stderr ?? "fetch failed", 600), o),
  };
}

function sourceCounts(dir: string, exclude: string[] = []) {
  const counts = { go: 0, rust: 0, typescript: 0 };
  const skip = new Set(exclude.map((p) => join(dir, p)));
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === ".git" || name === "node_modules") continue;
      const p = join(d, name);
      if (skip.has(p)) continue;
      let st;
      try {
        st = statSync(p, { throwIfNoEntry: false });
      } catch {
        continue;
      }
      if (!st) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) {
        const lang = languageOf(name);
        if (lang !== "other") counts[lang]++;
      }
    }
  };
  walk(dir);
  return counts;
}

function toolEnv(tool: string, o: Options, home: string) {
  mkdirSync(home, { recursive: true });
  const nodeDir = dirname(process.execPath);
  const base = {
    HOME: home,
    TMPDIR: home,
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    DO_NOT_TRACK: "1",
  };
  if (tool === "graphify")
    return {
      ...base,
      PATH: `${dirname(binFor("graphify", o)!)}:/usr/bin:/bin`,
    };
  const heap = o.nodeHeap
    ? { NODE_OPTIONS: `--max-old-space-size=${o.nodeHeap}` }
    : {};
  if (tool === "codegraph")
    return {
      ...base,
      ...heap,
      PATH: `${nodeDir}:/usr/bin:/bin`,
      CODEGRAPH_TELEMETRY: "0",
    };
  return {
    ...base,
    ...heap,
    PATH: `${nodeDir}:/usr/bin:/bin`,
    npm_config_update_notifier: "false",
  };
}

function normaliseInto(
  tool: string,
  copy: string,
  toolOut: string,
  dir: string,
  outcome: Outcome,
  failed: string | undefined,
  o: Options,
) {
  try {
    let normalised: Normalised | undefined;
    if (tool === "pymtheg") {
      if (!existsSync(pymtheg.dbPath(copy)))
        throw new Error("no graph store written");
      normalised = pymtheg.normalise({
        db: pymtheg.dbPath(copy),
        readText: pymtheg.readFrom(copy),
      });
      const idxFile = join(dir, "index.json");
      if (existsSync(idxFile)) {
        try {
          const idx = JSON.parse(readFileSync(idxFile, "utf8")) as {
            status?: unknown;
            counts?: unknown;
            toolchain?: unknown;
            sync?: {
              complete?: unknown;
              report?: {
                failed?: unknown[];
                partialCount?: unknown;
                unclaimedCount?: unknown;
                errors?: unknown[];
              };
            };
          };
          const rep = idx.sync?.report ?? {};
          outcome.pymtheg = {
            status: idx.status,
            complete: idx.sync?.complete,
            counts: idx.counts,
            failed: (rep.failed ?? []).slice(0, 20),
            partialCount: rep.partialCount,
            unclaimedCount: rep.unclaimedCount,
            errors: (rep.errors ?? []).slice(0, 5),
            toolchain: idx.toolchain ?? null,
          };
        } catch {
          // No readable report: the run keeps its defaults.
        }
      }
    } else if (tool === "codegraph") {
      if (!existsSync(codegraph.dbPath(copy)))
        throw new Error("no .codegraph/codegraph.db written");
      normalised = codegraph.normalise({ db: codegraph.dbPath(copy) });
    } else if (tool === "graphify") {
      if (!existsSync(graphify.graphPath(toolOut)))
        throw new Error("no graphify-out/graph.json written");
      normalised = graphify.normalise({ graph: graphify.graphPath(toolOut) });
    }
    writeNormalised(join(dir, "normalised.jsonl"), normalised!);
    outcome.counts = summarise(normalised!);
    outcome.outcome = failed ? `partial (${failed})` : (outcome.note ?? "ok");
  } catch (e) {
    outcome.outcome = failed ?? "normalise-failed";
    outcome.error = scrub(String((e as Error)?.message ?? e), o);
  }
}

async function runTool(
  tool: string,
  repo: Repo,
  src: string,
  o: Options,
  pool: Pool,
): Promise<Outcome> {
  const dir = join(o.out, "repos", repoDir(repo.id), tool);
  const outcomeFile = join(dir, "outcome.json");
  if (o.renormalise && existsSync(outcomeFile)) {
    // Re-read kept tool output (needs an earlier --keep run); no tool runs.
    const outcome = readJson<Outcome>(outcomeFile);
    const copy = join(o.work, repoDir(repo.id), tool, "repo");
    if (!existsSync(copy)) return outcome;
    const failed = /^partial \((.*)\)$/.exec(outcome.outcome ?? "")?.[1];
    normaliseInto(
      tool,
      copy,
      join(o.work, repoDir(repo.id), tool, "out"),
      dir,
      outcome,
      failed,
      o,
    );
    writeJson(outcomeFile, outcome);
    return outcome;
  }
  if (!o.force && existsSync(outcomeFile)) {
    const kept = readJson<Outcome>(outcomeFile);
    if (sameIsolation(kept, o.isolate)) return kept;
    log(
      `${repo.id} ${tool}: kept result was recorded with isolated: ${kept.isolated}; running again`,
    );
  }
  return pool.use(async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const adapter = ADAPTERS[tool]!;
    const bin = binFor(tool, o);
    const copy = join(o.work, repoDir(repo.id), tool, "repo");
    const toolOut = join(o.work, repoDir(repo.id), tool, "out");
    rmSync(join(o.work, repoDir(repo.id), tool), {
      recursive: true,
      force: true,
    });
    mkdirSync(toolOut, { recursive: true });
    const outcome: Outcome & { steps: NonNullable<Outcome["steps"]> } = {
      tool,
      repo: repo.id,
      commit: repo.commit,
      isolated: o.isolate,
      steps: [],
    };
    if (o.nodeHeap && tool !== "graphify") outcome.nodeHeapMb = o.nodeHeap;
    if (!bin || !existsSync(bin)) {
      outcome.outcome = "not-installed";
      writeJson(outcomeFile, outcome);
      return outcome;
    }
    const cp = await run(["cp", "-a", "--reflink=auto", src, copy], {
      cwd: o.work,
      env: process.env,
      timeoutMs: 600_000,
      isolate: false,
      timeFile: join(dir, "cp.time"),
    });
    if (cp.code !== 0) {
      outcome.outcome = "copy-failed";
      outcome.error = scrub(tail(cp.stderr, 400), o);
      writeJson(outcomeFile, outcome);
      return outcome;
    }
    for (const rel of repo.exclude ?? [])
      rmSync(join(copy, rel), { recursive: true, force: true });
    if (repo.exclude?.length) outcome.excluded = repo.exclude;
    const env = toolEnv(tool, o, join(o.work, repoDir(repo.id), tool, "home"));
    let wallMs = 0;
    let peakKb = 0;
    let failed: string | undefined;
    for (const step of adapter.commands({
      bin,
      repoDir: copy,
      outDir: toolOut,
    })) {
      const r = await run(step.args, {
        cwd: copy,
        env,
        timeoutMs: o.timeout * 1000,
        isolate: o.isolate,
        timeFile: join(dir, `${step.label}.time`),
        stdoutFile: step.stdoutFile ? join(dir, step.stdoutFile) : undefined,
      });
      wallMs += r.wallMs;
      peakKb = Math.max(peakKb, r.peakKb ?? 0);
      outcome.steps.push({
        label: step.label,
        code: r.code,
        signal: r.signal,
        timedOut: r.timedOut,
        wallMs: Math.round(r.wallMs),
        peakKb: r.peakKb,
        stderrTail: scrub(tail(r.stderr, 1200), o),
      });
      const meaning =
        adapter.exitMeaning?.[r.code as number] ??
        (r.code === 0 ? "ok" : undefined);
      if (r.timedOut || !meaning) {
        failed = r.timedOut ? "timeout" : `exit ${r.code ?? r.signal!}`;
        break;
      }
      if (meaning !== "ok") outcome.note = `${meaning} (exit ${r.code})`;
    }
    outcome.wallMs = Math.round(wallMs);
    outcome.peakMb = peakKb ? Math.round(peakKb / 102.4) / 10 : null;
    normaliseInto(tool, copy, toolOut, dir, outcome, failed, o);
    writeJson(outcomeFile, outcome);
    if (!o.keep)
      rmSync(join(o.work, repoDir(repo.id), tool), {
        recursive: true,
        force: true,
      });
    log(
      `${repo.id} ${tool}: ${outcome.outcome} ${(outcome.wallMs / 1000).toFixed(1)}s`,
    );
    return outcome;
  });
}

export async function runRepo(repo: Repo, o: Options, pool: Pool) {
  const base = join(o.out, "repos", repoDir(repo.id));
  mkdirSync(base, { recursive: true });
  const f = await pool.use(() => fetchRepo(repo, o));
  const meta: Repo & {
    fetched: boolean;
    error: string | undefined;
    sourceFiles?: ReturnType<typeof sourceCounts>;
  } = { ...repo, fetched: f.ok, error: f.error };
  if (f.ok) meta.sourceFiles = sourceCounts(f.src, repo.exclude);
  writeJson(join(base, "meta.json"), meta);
  if (!f.ok) {
    log(`${repo.id}: fetch failed`);
    return;
  }
  const outcomes = await Promise.all(
    o.tools.map((t) =>
      runTool(t, repo, f.src, o, pool).catch((e: unknown) => ({
        tool: t,
        outcome: "harness-error",
        error: String((e as Error)?.message ?? e),
      })),
    ),
  );
  const ran: [string, Normalised][] = [];
  for (const oc of outcomes) {
    const file = join(base, oc.tool, "normalised.jsonl");
    if (
      existsSync(file) &&
      !/^(normalise-failed|timeout|exit|partial)/.test(oc.outcome ?? "")
    )
      ran.push([oc.tool, readNormalised(file)]);
  }
  try {
    writeJson(
      join(base, "diff.json"),
      diff(ran, { seed: o.seed, sample: o.sample }),
    );
  } catch (e) {
    writeJson(join(base, "diff.json"), {
      error: String((e as Error)?.stack ?? e),
    });
  }
}
