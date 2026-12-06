// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mergedGlobalLevel2, modules, outcomes, storedLibraryIdentity, storedTotalsAgree } from "./coverage-rules.mjs";
import { compare, firstBlocker, missColumns, sampleSize, seed, storedReasons } from "./coverage-refresh-data.mjs";

// Keep raw process output in scratch. Source excerpts are from public pins,
// but may still contain address or e-mail literals in test fixtures.
function excerpt(text, max = 240) {
  return text.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(\b(?:https?|wss?|ssh):\/\/)[^/\s`"'?]+/gi, "$1[host]")
    .replace(/(["'`])(?:[a-z\d-]+\.)+(?:com|org|net|local|internal|lan|example|test|invalid)(?=[:,'"`])/gi, "$1[host]")
    .replace(/\blocalhost\b/gi, "[host]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]")
    .replace(/\[[\da-f:]+:[\da-f:]+\]/gi, "[address]")
    .replace(/(["'`])(?:[\da-f]{0,4}:){2,}[\da-f:]+\1/gi, "$1[address]$1")
    .replace(/(?:\/home\/|\/Users\/|\/root\/|[A-Za-z]:\\Users\\)[^\s`"']+/g, "[path]")
    .trim().slice(0, max);
}

function retain(list, rank, make, limit) {
  if (list.length === limit && rank >= list.at(-1).rank) return;
  const index = list.findIndex((entry) => rank < entry.rank);
  list.splice(index < 0 ? list.length : index, 0, { rank, ...make() });
  if (list.length > limit) list.pop();
}

function scan(attempt, repo, mode) {
  const audit = mode.startsWith("source-only");
  const db = new DatabaseSync(join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
  try {
    if (!["4", "5", "6"].includes(db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value)) {
      throw Error("A fresh coverage export requires a schema 4 to 6 store");
    }
    // D17 clarified: `seen` counts the Level 2 links a toolchain route
    // decided whose selection label is `seen` (checkout upgrades and
    // applied library answers), so the scoreboard gives Level 2 counting
    // only none-seen ones.
    const counts = Object.fromEntries(modules.map((module) => [module, { links: 0, level2: 0, assumed: 0, seen: 0 }]));
    const byOutcome = new Map(outcomes.map((outcome) => [outcome, 0]));
    const inventory = new Map();
    const shortlist = new Map();
    const examples = new Map();
    const sourceFor = db.prepare("SELECT json_extract(body,'$.text') AS text FROM graph_files WHERE path=?");
    const candidatesFor = db.prepare(`SELECT s.file,s.name FROM graph_candidates c
      JOIN graph_symbols s ON s.id=c.symbol WHERE c.link=? ORDER BY s.file,s.name LIMIT 8`);
    const libraryCandidatesFor = db.prepare(`SELECT unit,symbol FROM graph_library_targets
      WHERE link=? AND role='candidate' ORDER BY unit,symbol LIMIT 8`);
    const mergedCandidates = db.prepare(`SELECT ecosystem,unit,symbol FROM graph_library_targets
      WHERE link=? AND role='candidate'`);
    const checkoutCount = db.prepare("SELECT count(*) AS n FROM graph_candidates WHERE link=?");
    const rows = db.prepare(`SELECT l.file,l.id,l.kind,l.module,l.resolution,l.body,
        t.unit,t.symbol,t.evidence FROM graph_links l LEFT JOIN graph_library_targets t
        ON l.resolution='library' AND t.link=l.id AND t.role='target' ORDER BY l.file`).iterate();
    let currentFile;
    let source;
    let lineStarts;
    const locate = (file, range) => {
      if (file !== currentFile) {
        currentFile = file;
        source = sourceFor.get(file)?.text ?? "";
        lineStarts = [0];
        for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) lineStarts.push(i + 1);
      }
      const start = range?.start ?? 0;
      let lo = 0, hi = lineStarts.length;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= start) lo = mid;
        else hi = mid;
      }
      const code = excerpt(source.slice(Math.max(lineStarts[lo], start - 95),
        Math.min(lineStarts[lo + 1] ?? source.length, start + 145)));
      return { file, line: lo + 1, column: start - lineStarts[lo] + 1, code };
    };
    for (const row of rows) {
      const { file, id, module, kind, resolution: outcome } = row;
      const { data = {}, range, targetName } = JSON.parse(row.body);
      if (!counts[module] || !byOutcome.has(outcome)) throw Error(`Unexpected graph link in ${repo.id}: ${module}/${outcome}`);
      const totals = counts[module];
      totals.links++;
      byOutcome.set(outcome, byOutcome.get(outcome) + 1);
      const library = outcome === "library" ? storedLibraryIdentity({ file, resolution: outcome, library: row }) : null;
      // D23: a merged environment global counts at Level 2 as proven (a
      // resolved set from graph schema 5; a candidate set before it).
      const merged = (outcome === "ambiguous" || outcome === "resolved") && data.mergedGlobal === true &&
        mergedGlobalLevel2(data, mergedCandidates.all(id), checkoutCount.get(id).n);
      if (merged) totals.merged = (totals.merged ?? 0) + 1;
      if (outcome === "resolved" || library?.level === 2 || merged) {
        totals.level2++;
        if (Array.isArray(data.assumes) && data.assumes.length) totals.assumed++;
        if ((data.toolchain?.from !== "definite" && data.toolchain?.selection === "seen") ||
            (row.evidence === "toolchain-declaring-path" && data.toolchainLibrary?.selection === "seen")) totals.seen++;
        continue;
      }
      const reasons = storedReasons(data);
      const tuple = [module, kind, outcome, reasons];
      const key = JSON.stringify(tuple);
      const group = inventory.get(key) ?? [...tuple, 0];
      group[4]++;
      inventory.set(key, group);

      const bucket = JSON.stringify([module, firstBlocker(reasons, outcome)]);
      const rank = hash("sha256", `${seed}\0${repo.id}\0${repo.commit}\0${id}`);
      const make = () => ({ repo: repo.id, ...locate(file, range), module, kind, outcome, reasons,
        target: excerpt(targetName ?? ""), ...(library ? { unit: excerpt(library.unit) } : {}) });
      const sites = examples.get(bucket) ?? [];
      if (sites.length < 2 || rank < sites.at(-1).rank) {
        const site = make();
        const duplicate = sites.findIndex((entry) => entry.file === site.file && entry.line === site.line);
        if (duplicate < 0 || rank < sites[duplicate].rank) {
          if (duplicate >= 0) sites.splice(duplicate, 1);
          retain(sites, rank, () => site, 2);
        }
      }
      examples.set(bucket, sites);
      if (!audit) continue;
      const candidates = shortlist.get(bucket) ?? [];
      retain(candidates, rank, () => ({ ...make(), ...(outcome === "ambiguous" && {
        candidates: candidatesFor.all(id).map(({ file, name }) => ({ file, name: excerpt(name) })),
        libraryCandidates: libraryCandidatesFor.all(id).map(({ unit, symbol }) => ({ unit: excerpt(unit), symbol: symbol && excerpt(symbol) })),
      }) }), sampleSize);
      shortlist.set(bucket, candidates);
    }
    const warm = JSON.parse(readFileSync(join(attempt, "warm.out"), "utf8"));
    if (!storedTotalsAgree([...byOutcome].map(([outcome, links]) => [null, null, outcome, null, null, null, null, links]), warm.counts)) {
      throw Error(`Stored link totals disagree with the warm CLI for ${repo.id}`);
    }
    const route = mode === "rust-toolchain" ? "rust" : mode === "go-toolchain" ? "go" : undefined;
    return { counts, inventory: [...inventory].sort(([a], [b]) => compare(a, b)).map(([, row]) => row),
      ...(route && { warmToolchainState: warm.toolchain?.[route]?.state ?? "absent" }),
      examples: Object.fromEntries(examples), shortlist: Object.fromEntries(shortlist) };
  } finally {
    db.close();
  }
}

function publicRun(repo) {
  const { id, language, commit, outcome, wallSeconds, peakRssKiB, cold, warm, install, toolchain, failure, index,
    documentationPreview, warmToolchainState } = repo;
  const failedFiles = index?.failedFileCount;
  const failedModules = index && Object.fromEntries(modules.map((module) => [module,
    index.failures.filter(({ language }) => language === module).reduce((sum, { count }) => sum + count, 0)]));
  // Count files marked failed for this reason. A single analysis error can affect the whole module.
  const invalidUtf16Files = index?.failures.filter(({ reason }) => reason === "Invalid UTF-16 range")
    .reduce((sum, { count }) => sum + count, 0);
  const indexErrors = index?.errors && Object.fromEntries(Object.entries(index.errors).map(([kind, value]) => [kind, value.count]));
  const compilerAssertion = index?.errors?.analysisErrors?.examples.some(({ module, message }) =>
    module === "typescript" && message.includes("Debug Failure. False expression."));
  const { reason: toolchainReason, ...publicToolchain } = toolchain ?? {};
  if (toolchainReason) {
    publicToolchain.reason = /^no go\.mod at the project root$|^go\.work workspaces are not supported yet$|^no toolchain report$|^no Cargo\.toml at the project root$|^no Rust files$/.test(toolchainReason)
      ? toolchainReason : toolchain.state === "partial" ? "offline toolchain index partial" : "offline toolchain unavailable";
  }
  const failureDetails = failure && { stage: failure.stage, ...(failure.code != null && { exit: failure.code }),
    ...(failure.signal && { signal: failure.signal }), wallSeconds: failure.wallSeconds,
    ...(failure.peakRssKiB && { peakRssKiB: failure.peakRssKiB }),
    ...(failure.lastProgress && { progress: excerpt(failure.lastProgress) }),
    ...(failure.memoryMessage && { memory: excerpt(failure.memoryMessage) }) };
  const rejectedOption = failure?.stage === "install" && failure.stderrTail?.map((line) =>
    /unexpected argument '(--[a-z-]+)' found/.exec(line)?.[1]).find(Boolean);
  const publicInstall = rejectedOption && !install?.reason ? { ...install, reason: `rejected ${rejectedOption}` } : install;
  return { id, language, commit, outcome, wallSeconds, peakRssKiB, cold, warm, failedFiles, failedModules, indexErrors,
    ...(documentationPreview && { documentationPreview }),
    ...(warmToolchainState && { warmToolchainState }),
    install: publicInstall, ...(invalidUtf16Files && { invalidUtf16Files }),
    ...(compilerAssertion && { compilerAssertion: "Debug Failure. False expression." }),
    ...(toolchain && { toolchain: publicToolchain }), ...(failureDetails && { failure: failureDetails }) };
}

function save(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data)}\n`);
  renameSync(tmp, path);
}

/**
 * C-71 review: the attempt directory a results record (receipt) names for
 * export. run.mjs writes each attempt to `work/<owner>/<repo>/<commit>/<uuid>`
 * and checks out the pinned commit, detached, in its `checkout`. The attempt
 * must be the directory for the record's own repository and commit or one
 * attempt directly inside it (an older layout used that directory itself).
 * Every component from the scratch directory down to `checkout/.git` must be
 * a real directory, not a symbolic link, so nothing redirects the read, and
 * everything inside `.git` (every object, pack, ref and HEAD) must be a real
 * directory or regular file. Git must then resolve the checkout's HEAD to
 * that commit in the checkout's own object database (no alternates or shared
 * common directory), and the stored commit object must hash to it. A `.git`
 * with only the expected HEAD text does not pass. Git runs read-only: lazy
 * fetching of promised objects and every transport are off, so a partial
 * clone missing the commit is refused, not completed. Shallow and packed
 * repositories, as run.mjs fetches them, pass. This runs before the export
 * cache is consulted. Without an attempt path the single completed attempt
 * in the directory is used, as before.
 */
export function selectAttempt(scratch, repo) {
  if (typeof repo.id !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo.id) ||
      repo.id.split("/").some((part) => /^\.+$/.test(part)) || !/^[0-9a-f]{40}$/.test(repo.commit ?? ""))
    throw Error(`Invalid repository or commit in record for ${repo.id}`);
  const base = resolve(scratch);
  const directory = join(base, "work", ...repo.id.split("/"), repo.commit);
  const refuse = () => Error(`Attempt path for ${repo.id} is not an attempt of ${repo.id}@${repo.commit}`);
  let path;
  if (repo.attempt !== undefined) {
    if (typeof repo.attempt !== "string") throw refuse();
    path = resolve(base, repo.attempt);
    const inside = relative(directory, path);
    if (inside !== "" && (inside === ".." || inside.startsWith(`..${sep}`) || inside.includes(sep) || isAbsolute(inside)))
      throw refuse();
  } else {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      throw Error(`Expected one completed checkout for ${repo.id}. Use a results file with attempt paths.`);
    }
    const candidates = [directory, ...entries.filter((entry) => entry.isDirectory()).map((entry) => join(directory, entry.name))]
      .filter((candidate) => existsSync(join(candidate, "warm.out")) && existsSync(join(candidate, "query-status.out")));
    if (candidates.length !== 1) throw Error(`Expected one completed checkout for ${repo.id}. Use a results file with attempt paths.`);
    path = candidates[0];
  }
  // No symbolic link from the scratch directory down to the attempt.
  let current = base;
  for (const part of relative(base, path).split(sep)) {
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch {
      throw refuse();
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw refuse();
  }
  const git = join(path, "checkout", ".git");
  for (const part of [join(path, "checkout"), git, join(git, "objects")]) {
    let info;
    try {
      info = lstatSync(part);
    } catch {
      throw Error(`Attempt for ${repo.id} has no Git checkout`);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error(`Attempt for ${repo.id} has no Git checkout`);
  }
  if (existsSync(join(git, "commondir")) || existsSync(join(git, "objects", "info", "alternates")) ||
      existsSync(join(git, "objects", "info", "http-alternates")))
    throw Error(`Attempt checkout for ${repo.id} reads objects from elsewhere`);
  // The whole repository, objects included, is confined to `.git`: only real
  // directories and regular files, so no loose object, pack, ref or HEAD is
  // a link to data elsewhere.
  const confined = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = join(directory, entry.name);
      if (entry.isDirectory()) confined(child);
      else if (!entry.isFile()) throw Error(`Attempt checkout for ${repo.id} reads objects from elsewhere`);
    }
  };
  confined(git);
  let head;
  try {
    head = execFileSync("git", ["--no-lazy-fetch", ...readOnlyGit,
      `--git-dir=${git}`, "rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD^{commit}"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: gitEnvironment(),
    }).trim();
  } catch {
    head = undefined;
  }
  if (head !== repo.commit) throw Error(`Attempt checkout for ${repo.id} is not at ${repo.commit}`);
  // The stored commit object must hash to that commit: its content, not
  // only its name, belongs to the pin.
  let body;
  try {
    body = execFileSync("git", ["--no-lazy-fetch", ...readOnlyGit,
      `--git-dir=${git}`, "cat-file", "commit", repo.commit], { stdio: ["ignore", "pipe", "ignore"], env: gitEnvironment() });
  } catch {
    body = undefined;
  }
  if (!body || hash("sha1", Buffer.concat([Buffer.from(`commit ${body.length}\0`), body])) !== repo.commit)
    throw Error(`Attempt checkout for ${repo.id} is not at ${repo.commit}`);
  return path;
}

const readOnlyGit = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never",
  "-c", "fetch.recurseSubmodules=false", "-c", "core.sshCommand=false", "-c", "credential.helper="];

// Git's view of one repository only: no system, global or inherited settings,
// object directories or repository paths.
function gitEnvironment() {
  // Read-only: no lazy fetch of promised objects (partial clones), and no
  // transport at all, whatever the repository's own configuration says.
  const env = { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: "0", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_PROTOCOL_FROM_USER: "0" };
  if (process.env.HOME) env.HOME = process.env.HOME;
  return env;
}

export function exportRefresh(input, output, selectAttempt) {
  const cache = `${output}.cache`;
  mkdirSync(dirname(output), { recursive: true });
  mkdirSync(cache, { recursive: true });
  const exporter = hash("sha256", Buffer.concat([readFileSync(new URL(import.meta.url)),
    readFileSync(new URL("./coverage-refresh-data.mjs", import.meta.url))]));
  const repos = [];
  for (const repo of input.repos) {
    const entry = publicRun(repo);
    if (repo.outcome === "finished") {
      const attempt = selectAttempt(repo);
      const path = join(cache, `${hash("sha256", `${exporter}\0${attempt}\0${input.release.sha256}\0${input.mode}`)}.json`);
      if (!existsSync(path)) {
        console.error(`Exporting ${repo.id}`);
        save(path, scan(attempt, repo, input.mode));
      }
      Object.assign(entry, JSON.parse(readFileSync(path, "utf8")));
    }
    repos.push(entry);
  }
  save(output, { mode: input.mode, release: input.release, missColumns, repos });
  console.error(`Exported ${repos.length} attempts, ${repos.filter(({ counts }) => counts).length} finished`);
}
