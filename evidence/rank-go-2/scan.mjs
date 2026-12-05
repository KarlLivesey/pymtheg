// SPDX-License-Identifier: MIT
// Usage: node evidence/rank-go-2/scan.mjs SOURCE_SCRATCH SOURCE_RESULTS TOOLCHAIN_SCRATCH TOOLCHAIN_RESULTS > scan.json
// For each finished Go pin in both sweep modes, reads the stored graph and
// counts the Go module's links at Level 2 as the sweep export does (resolved,
// library with a named symbol; library module links separately). Every other
// link is bucketed by classify.mjs. Source-only links borrow go/types' fact
// for the same site from the toolchain-mode store when it has one.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";
import { classify } from "./classify.mjs";

const [sourceScratch, sourceResults, toolchainScratch, toolchainResults] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const modes = { source: [sourceScratch, read(sourceResults)], toolchain: [toolchainScratch, read(toolchainResults)] };
const rank = (text) => createHash("sha256").update(`rank-go\0${text}`).digest("hex");
const open = (scratch, repo) => new DatabaseSync(join(scratch, repo.attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
const siteKey = (file, kind, range) => `${file}\0${kind}\0${range?.start}\0${range?.end}`;

function shape(e, depth = 0) {
  if (!e || typeof e !== "object") return "?";
  if (depth > 3) return "…";
  return `${e.k}${e.x ? `(${shape(e.x, depth + 1)})` : ""}`;
}

/** The immediate receiver of a selection: a value of a checkout-package type, a qualified type, a name or a call. */
function receiverOf(e) {
  if (e?.k !== "sel" || !e.x) return undefined;
  const x = e.x;
  if (x.k === "val" || x.k === "var") return x.t?.q === undefined ? "local-type" : x.t.q === "" ? "predeclared" : "qualified-type";
  return x.k;
}

/** A qualifier's import in this file: std, dependency, checkout (module path or vendor), or none. */
function qualifierOrigin(name, imports, modulePaths) {
  if (!name) return undefined;
  const item = imports.find(({ path, alias }) => (alias ?? path.split("/").filter((part) => !/^v\d+$/.test(part)).at(-1)
    .replace(/^go-|\.go$|-go$/g, "").replace(/[.-]/g, "")) === name || alias === name);
  if (!item) return undefined;
  if (!item.path.split("/")[0].includes(".")) return { origin: "std", path: item.path };
  return { origin: modulePaths.some((module) => item.path === module || item.path.startsWith(`${module}/`)) ? "checkout" : "dependency", path: item.path };
}

function excerpt(text) {
  return text.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(\b(?:https?|wss?|ssh):\/\/)[^/\s`"'?]+/gi, "$1[host]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]").replace(/\s+/g, " ").trim().slice(0, 160);
}

/** go/types facts by site, from a pin's toolchain-mode store. */
function toolchainFacts(repo) {
  const facts = new Map();
  const record = modes.toolchain[1].repos.find(({ id }) => id === repo.id);
  if (record?.outcome !== "finished") return facts;
  const db = open(modes.toolchain[0], record);
  for (const row of db.prepare("SELECT file, kind, json_extract(body,'$.range') AS range, json_extract(body,'$.data.tc') AS tc FROM graph_links WHERE module='go' AND json_extract(body,'$.data.tc') IS NOT NULL").iterate())
    facts.set(siteKey(row.file, row.kind, JSON.parse(row.range)), JSON.parse(row.tc));
  db.close();
  return facts;
}

function scanMode(mode) {
  const [scratch, results] = modes[mode];
  const pins = [];
  const buckets = new Map();
  for (const repo of results.repos) {
    if (repo.outcome !== "finished") { pins.push({ id: repo.id, outcome: repo.outcome }); continue; }
    const borrowed = mode === "source" ? toolchainFacts(repo) : null;
    const db = open(scratch, repo);
    const importsFor = db.prepare("SELECT json_extract(body,'$.result.data.go.imports') AS imports FROM graph_files WHERE path=?");
    // Module paths declared in the checkout's go.mod files (checkout imports).
    const modulePaths = db.prepare("SELECT body FROM graph_contexts").all().flatMap(({ body }) =>
      [...String(JSON.parse(body).text ?? "").matchAll(/^module\s+(\S+)/gm)].map((match) => match[1].replace(/"/g, "")));
    // Structs that embed a qualified type the graph links to a library or not at all, by directory and name.
    const embedsLibrary = new Set(db.prepare(`SELECT s.file, s.name FROM graph_links l JOIN graph_symbols s ON s.id=l.source
      WHERE l.module='go' AND l.kind='embeds' AND l.resolution IN ('library','unresolved')`).all()
      .map(({ file, name }) => `${file.replace(/[^/]*$/, "")}\0${name}`));
    // Import links left unresolved, by importing file and path.
    const unresolvedImports = new Set(db.prepare(`SELECT file, json_extract(body,'$.data.path') AS path FROM graph_links
      WHERE module='go' AND kind='imports' AND resolution='unresolved'`).all().map(({ file, path }) => `${file}\0${path}`));
    let importsFile, imports = [];
    const source = db.prepare("SELECT json_extract(body,'$.text') AS text FROM graph_files WHERE path=?");
    const candidateRows = db.prepare(`SELECT s.file, json_extract(s.body,'$.identity') AS identity,
      json_extract(s.body,'$.data.interface') AS iface FROM graph_candidates c JOIN graph_symbols s ON s.id=c.symbol WHERE c.link=?`);
    const totals = { links: 0, level2: 0, moduleLinks: 0, byOutcome: {}, toolchain: repo.warmToolchainState ?? repo.toolchain?.state };
    let file, text = "";
    for (const row of db.prepare(`SELECT l.id, l.file, l.kind, l.resolution, l.body, t.unit, t.symbol, t.evidence
      FROM graph_links l LEFT JOIN graph_library_targets t ON l.resolution='library' AND t.link=l.id AND t.role='target'
      WHERE l.module='go' ORDER BY l.file`).iterate()) {
      totals.links++;
      totals.byOutcome[row.resolution] = (totals.byOutcome[row.resolution] ?? 0) + 1;
      if (row.resolution === "resolved") { totals.level2++; continue; }
      const body = JSON.parse(row.body);
      const data = body.data ?? {};
      const reasons = storedReasons(data);
      if (row.resolution === "library") {
        if (storedLibraryIdentity({ file: row.file, resolution: "library", library: row }).level === 2) { totals.level2++; continue; }
        if (row.kind === "imports" && reasons.length === 0) { totals.moduleLinks++; continue; }
      }
      const candidates = candidateRows.all(row.id);
      const interfaceCandidates = candidates.filter(({ iface }) => iface).length;
      const candidateShape = !candidates.length ? "-"
        : candidates.length && new Set(candidates.map(({ identity }) => identity)).size === 1 &&
          new Set(candidates.map((c) => c.file)).size === candidates.length ? "same-declaration-in-several-files"
        : interfaceCandidates ? "includes-interface-method" : candidates.length ? "checkout" : "library-or-empty";
      const flags = ["builtin", "overflow"].filter((key) => data[key] !== undefined);
      if (row.file !== importsFile) { importsFile = row.file; imports = JSON.parse(importsFor.get(row.file)?.imports ?? "[]"); }
      const qualifierName = data.expr?.k === "sel" && data.expr.x?.k === "name" ? data.expr.x.n : data.t?.q;
      const receiverType = data.expr?.k === "sel" && data.expr.x?.t?.q === undefined ? data.expr.x?.t?.n : undefined;
      let call = data.expr;
      while (call?.k === "sel") call = call.x;
      const tc = data.tc ?? borrowed?.get(siteKey(row.file, row.kind, body.range));
      const [id, feature] = classify({ kind: row.kind, outcome: row.resolution, reasons, flags, shape: shape(data.expr),
        candidates: candidateShape, interfaceCandidates, tc, target: body.targetName, receiver: receiverOf(data.expr),
        ...(() => {
          const found = qualifierOrigin(qualifierName, imports, modulePaths);
          return { qualifier: found?.origin, importUnresolved: found ? unresolvedImports.has(`${row.file}\0${found.path}`) : false,
            vendored: /(^|\/)vendor\//.test(row.file) };
        })(),
        embedsLibrary: receiverType !== undefined && embedsLibrary.has(`${row.file.replace(/[^/]*$/, "")}\0${receiverType}`),
        resultIndex: call?.k === "call" ? call.i ?? 0 : 0 });
      // Model check: a candidate set whose full target set is already known
      // (build alternatives with no open reason; an interface call whose
      // interface method is the one interface candidate).
      const known = candidates.length > 0 && !data.overflow &&
        ((candidateShape === "same-declaration-in-several-files" && !data.open) || interfaceCandidates === 1);
      let bucket = buckets.get(id);
      if (!bucket) buckets.set(id, bucket = { id, feature, links: 0, candidateSets: 0, knownCandidateSets: 0, pins: {}, outcomes: {}, samples: [] });
      bucket.links++;
      if (/(^|\/)vendor\//.test(row.file)) bucket.vendored = (bucket.vendored ?? 0) + 1;
      bucket.candidateSets += Number(candidates.length > 0);
      bucket.knownCandidateSets += Number(known);
      bucket.pins[repo.id] = (bucket.pins[repo.id] ?? 0) + 1;
      const outcomeKey = `${row.kind}/${row.resolution}${reasons.length ? `/${reasons.join(",")}` : ""}`;
      bucket.outcomes[outcomeKey] = (bucket.outcomes[outcomeKey] ?? 0) + 1;
      const key = rank(`${repo.id}\0${row.id}`);
      // Three samples, from three different pins where possible.
      if (bucket.samples.length < 12 || key < bucket.samples.at(-1).key) {
        if (row.file !== file) { file = row.file; text = source.get(file)?.text ?? ""; }
        const start = body.range?.start ?? 0;
        const lineStart = text.lastIndexOf("\n", start - 1) + 1;
        const lineEnd = text.indexOf("\n", start);
        bucket.samples = [...bucket.samples, { key, repo: repo.id, site: `${row.file}:${text.slice(0, start).split("\n").length}`,
          code: excerpt(text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)), target: excerpt(body.targetName ?? ""),
          outcome: outcomeKey, ...(tc && { goTypes: [tc.c, tc.at?.[0] ?? tc.ext ?? (tc.b ? "builtin" : undefined)].filter(Boolean).join(" ") }) }]
          .sort((a, b) => a.key < b.key ? -1 : 1).slice(0, 12);
      }
    }
    db.close();
    pins.push({ id: repo.id, outcome: "finished", ...totals });
  }
  const spread = (samples) => {
    const chosen = [];
    for (const sample of samples) if (!chosen.some(({ repo }) => repo === sample.repo) && chosen.length < 3) chosen.push(sample);
    for (const sample of samples) if (chosen.length < 3 && !chosen.includes(sample)) chosen.push(sample);
    return chosen.map(({ key, ...rest }) => rest);
  };
  return { pins, buckets: [...buckets.values()].sort((a, b) => b.links - a.links).map((b) => ({ ...b, samples: spread(b.samples) })) };
}

// SCAN_MODES=source skips the toolchain stores (a rule PR's Level 2 only).
const only = process.env.SCAN_MODES === "source";
process.stdout.write(`${JSON.stringify({ build: modes.source[1].release, source: scanMode("source"), ...(only ? {} : { toolchain: scanMode("toolchain") }) })}\n`);
