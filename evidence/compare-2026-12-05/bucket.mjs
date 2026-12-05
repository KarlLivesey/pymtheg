// SPDX-License-Identifier: MIT
// Usage: node evidence/compare-2026-12-05/bucket.mjs COMPARE_OUT REPOS.json [brief] > buckets.json
// `brief` keeps 5 samples per bucket without source excerpts (the committed compare.json).
// Reads a `scripts/compare/run.mjs --keep` run. For every in-project call
// link (a cluster with class `call`), takes what CodeGraph and graphify have
// that Pymtheg does not have as a definite or candidate link, and buckets it
// by Pymtheg's own link at the same site, in the per-language ranking terms
// (feature.mjs). Also counts the reverse: Pymtheg's definite call links that
// each other tool lacks. Samples: the 20 lowest SHA-256 of seed|repo|link per bucket.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { languageOf, readNormalised, repoDir } from "../../scripts/compare/lib/common.mjs";
import { cluster, siteIndex, stateAt } from "../../scripts/compare/lib/match.mjs";
import { goFeature, rustFeature, tsFeature } from "./feature.mjs";

const [out, reposPath, mode] = process.argv.slice(2);
const brief = mode === "brief";
const repos = JSON.parse(readFileSync(reposPath, "utf8"));
const OTHERS = ["codegraph", "graphify"];
const SAMPLE = 20;
const DECLARATION_EDGE = "not a call: edge from a method's own declaration to a same-named method (interface/trait implementation or override)";
const hash = (s) => createHash("sha256").update(`compare-2026-12-05|${s}`).digest("hex");
const scrub = (t) => t.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]").replace(/(\b(?:https?|wss?|ssh):\/\/)[^/\s`"'?]+/gi, "$1[host]")
  .replace(/\s+/g, " ").trim().slice(0, 160);
const inc = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };

const languages = {};
const lang = (l) => (languages[l] ??= { repos: [], theirCalls: {}, missing: { total: 0, byTool: {}, byState: {} }, buckets: {},
  reverse: { pymthegDefiniteCalls: 0, missingIn: {}, missingInBoth: 0, byAbsentState: {}, byTargetKind: {}, samples: [] } });

for (const repo of repos) {
  const base = join(out, "repos", repoDir(repo.id));
  const work = join(out, "work", repoDir(repo.id));
  const outcome = (t) => { const f = join(base, t, "outcome.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
  const usable = ["pymtheg", ...OTHERS].filter((t) => /^(ok|incomplete)\b/.test(outcome(t)?.outcome ?? ""));
  const L = lang(repo.language);
  L.repos.push({ id: repo.id, commit: repo.commit, tools: usable });
  if (!usable.includes("pymtheg") || usable.length < 2) continue;
  const results = usable.map((t) => [t, readNormalised(join(base, t, "normalised.jsonl"))]);
  const sites = Object.fromEntries(results.map(([t, r]) => [t, siteIndex(r)]));
  // Every Pymtheg edge by file, imports and structure included (siteIndex leaves them out).
  const allEdges = new Map();
  for (const e of results[0][1].edges) {
    if (!allEdges.has(e.from.file)) allEdges.set(e.from.file, []);
    allEdges.get(e.from.file).push(e);
  }
  const db = new DatabaseSync(join(work, "pymtheg", "repo", ".pymtheg", "rebuildable", "graph.sqlite"), { readOnly: true });
  const ctx = storeContext(db);
  const linkRow = db.prepare("SELECT id, file, kind, resolution, body FROM graph_links WHERE id=?");
  const texts = new Map();
  const lines = (file) => {
    if (!texts.has(file)) { let t = ""; try { t = readFileSync(join(work, "src", file), "utf8"); } catch {} texts.set(file, t.split("\n")); }
    return texts.get(file);
  };
  const around = (file, line, before, after) => lines(file).slice(Math.max(0, line - 1 - before), line + after)
    .map((text, i) => `${Math.max(1, line - before) + i}: ${scrub(text)}`);

  for (const c of cluster(results)) {
    const call = Object.values(c.members).some((m) => m.classes.has("call"));
    const l = languageOf(c.rep.from.file);
    if (!call || l !== repo.language) continue;
    const present = usable.filter((t) => c.members[t]);
    const theirs = present.filter((t) => t !== "pymtheg");
    for (const t of theirs) inc(L.theirCalls, t);
    const p = c.members.pymtheg;
    if (p) {
      if (theirs.length) inc(L.theirCalls, [...p.certainties].some((x) => x.startsWith("definite")) ? "pymthegDefinite" : "pymthegCandidate");
      if (![...p.certainties].some((x) => x.startsWith("definite"))) continue;
      const R = L.reverse;
      R.pymthegDefiniteCalls++;
      const lacking = OTHERS.filter((t) => usable.includes(t) && !c.members[t]);
      for (const t of lacking) { inc(R.missingIn, t); inc(R.byAbsentState, `${t}: ${coarseState(stateAt(sites[t], site(c)))}`); }
      if (lacking.length === OTHERS.filter((t) => usable.includes(t)).length) {
        R.missingInBoth++;
        inc(R.byTargetKind, [...p.targetKinds].join("+"));
        const key = hash(`${repo.id}|${c.rep.key}`);
        R.samples.push({ key, repo: repo.id, site: `${c.rep.from.file}:${[...p.sites][0] ?? c.rep.from.declLine}`, target: `${c.rep.to.file}:${c.rep.to.line} ${c.rep.to.symbol}` });
        R.samples.sort((a, b) => (a.key < b.key ? -1 : 1)).splice(10);
      }
      continue;
    }
    if (!theirs.length) continue;
    const rec = site(c);
    const state = stateAt(sites.pymtheg, rec);
    if (state === "same-target-other-source") { inc(L.missing, "sameLinkOtherEnclosingSymbol"); continue; }
    L.missing.total++;
    inc(L.missing.byState, coarseState(state));
    const who = theirs.length === 2 ? "both" : theirs[0];
    inc(L.missing.byTool, who);
    // Pymtheg's own link at the site with the same written name, preferring an unresolved one.
    const near = (sites.pymtheg.idx.get(rec.from.file) ?? []).filter((e) => e.to.symbol === rec.to.symbol &&
      [...rec.sites].some((s) => Math.abs((e.from.line ?? -99) - s) <= 1));
    const mine = near.find((e) => e.to.unresolved) ?? near.find((e) => e.to.external) ?? near[0];
    const row = mine?.id ? linkRow.get(mine.id) : undefined;
    const feature = declarationEdge(rec) && (state.startsWith("no-link-at-site") || state === "other-target") ? DECLARATION_EDGE
      : state.startsWith("no-link-at-site") ? noLinkShape(rec, state, repo.language, allEdges, lines)
      : bucketOf(state, row, repo.language, ctx);
    const b = (L.buckets[feature] ??= { feature, state: coarseState(state), links: 0, byTool: {}, byRepo: {}, samples: [] });
    b.links++;
    inc(b.byTool, who);
    inc(b.byRepo, repo.id);
    const key = hash(`${repo.id}|${c.rep.key}`);
    if (b.samples.length < SAMPLE || key < b.samples.at(-1).key) {
      const at = [...rec.sites].sort((x, y) => x - y)[0] ?? c.rep.from.declLine;
      const certainty = Object.fromEntries(theirs.map((t) => [t, [...c.members[t].certainties].join("|")]));
      const kinds = Object.fromEntries(theirs.map((t) => [t, [...c.members[t].kinds].join("|")]));
      b.samples.push({ key, repo: repo.id, site: `${rec.from.file}:${at}`, from: rec.from.symbol, target: `${c.rep.to.file}:${c.rep.to.line}`, kinds,
        symbol: c.rep.to.symbol, container: c.rep.to.container, who, certainty, pymtheg: state,
        reason: row ? JSON.stringify(JSON.parse(row.body).data?.reason ?? JSON.parse(row.body).data?.uncertainty ?? null) : null,
        code: around(rec.from.file, at, 2, 1), decl: around(c.rep.to.file, c.rep.to.line, 0, 1) });
      b.samples.sort((x, y) => (x.key < y.key ? -1 : 1)).splice(SAMPLE);
    }
  }
  db.close();
}

for (const L of Object.values(languages)) {
  L.buckets = Object.values(L.buckets).sort((a, b) => b.links - a.links).map(({ samples, ...b }) => ({ ...b,
    samples: samples.slice(0, brief ? 5 : SAMPLE).map(({ key, code, decl, ...s }) => (brief ? s : { ...s, code, decl })) }));
  L.reverse.samples = L.reverse.samples.map(({ key, ...s }) => s);
}
process.stdout.write(`${JSON.stringify({ seed: "compare-2026-12-05", languages }, null, 1)}\n`);

function site(c) {
  if (c.rep.sites.size) return c.rep;
  const lines = new Set();
  for (const m of Object.values(c.members)) for (const l of m.sites) lines.add(l);
  return { ...c.rep, sites: lines };
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** An edge written at its source method's declaration line to a method of the same name. */
function declarationEdge(rec) {
  return rec.from.symbol === rec.to.symbol && [...rec.sites].every((l) => Math.abs(l - (rec.from.declLine ?? -99)) <= 1);
}

/** What is written where another tool has a call link and Pymtheg has none with that name. */
function noLinkShape(rec, state, language, allEdges, lines) {
  const at = [...rec.sites];
  const name = rec.to.symbol;
  const other = (allEdges.get(rec.from.file) ?? []).find((e) => e.to.symbol === name && at.some((l) => Math.abs((e.from.line ?? -99) - l) <= 1));
  if (other) return `no link compared: Pymtheg has it as ${other.class === "import" ? "an import or export" : `a ${other.class}`} link`;
  const text = lines(rec.from.file);
  const near = at.flatMap((l) => [text[l - 2], text[l - 1], text[l]]).filter((t) => t !== undefined).join("\n");
  const word = new RegExp(`(^|[^\\w$])${escape(name)}(?![\\w$])`);
  if (!word.test(near)) return "no link: the target name is not written at the reported line";
  if (language === "rust" && at.some((l) => text.slice(Math.max(0, l - 4), l).some((t) => /\b\w+!\s*[([{]/.test(t))))
    return "no link: call inside or on a macro invocation (assert_eq!, format!, project macros)";
  if (language === "typescript" && new RegExp(`<${escape(name)}[\\s/>]`).test(near)) return "no link: JSX element";
  if (!new RegExp(`${escape(name)}\\s*(\\(|::<|<[^>()]*>\\s*\\(|!)`).test(near))
    return "no link: function or method named as a value, not called (callback argument, object property, export list)";
  return `no link: call written at the site, Pymtheg records none with this name${state.includes("partial") ? " (partial file)" : ""}`;
}

function coarseState(state) {
  return state.startsWith("unresolved(") ? "unresolved" : state;
}

/** The bucket: Pymtheg's own link at the site in ranking terms, else what Pymtheg has there. */
function bucketOf(state, row, language, ctx) {
  if (state === "same-target-other-source") return "same link, attributed to another enclosing symbol (not a miss)";
  if (state === "file-not-indexed" || state === "file-failed") return `Pymtheg: ${state}`;
  if (state === "external-target") return "Pymtheg links a library target";
  if (state === "other-target") return "Pymtheg links another target";
  if (!row) return state.startsWith("no-link-at-site") ? `Pymtheg records no link with this name at the site${state.includes("partial") ? " (partial file)" : ""}` : `Pymtheg: ${state}`;
  if (language === "go") return goFeature(row, ctx);
  if (language === "rust") return rustFeature(row, ctx);
  return tsFeature(row);
}

function storeContext(db) {
  const cand = db.prepare(`SELECT s.file, s.name, s.kind, json_extract(s.body,'$.identity') AS identity,
    json_extract(s.body,'$.data.interface') AS iface FROM graph_candidates c JOIN graph_symbols s ON s.id=c.symbol WHERE c.link=?`);
  const importsFor = db.prepare("SELECT json_extract(body,'$.result.data.go.imports') AS imports FROM graph_files WHERE path=?");
  const modulePaths = db.prepare("SELECT body FROM graph_contexts").all().flatMap(({ body }) =>
    [...String(JSON.parse(body).text ?? "").matchAll(/^module\s+(\S+)/gm)].map((m) => m[1].replace(/"/g, "")));
  return { candidates: (id) => cand.all(id), imports: (file) => JSON.parse(importsFor.get(file)?.imports ?? "[]"), modulePaths };
}
