// SPDX-License-Identifier: MIT
// Scanning one repository's graph into its coverage export.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { typescriptShapes } from "./coverage-source.mjs";
import { selectAttempt } from "./coverage-refresh-export.mjs";
import { classify, countLines, externalIdentity, failedFamily, goImports, modules, packageName, storedTotalsAgree, reviewBucket, rustImports, sampleKey, sampleSize, sampleStratum, sourceScope, tsBindings, workspaceEntryMissing } from "./coverage-rules.mjs";
import { addObservation, compare, legacyTypeScriptProof, location, projectEvidence, readJson, remember, sourceClues, tsCallSite } from "./coverage-export-evidence.mjs";

export function scanRepo(scratch, repo, readers, referenceFiles, quotas, goMapKeys, previous) {
  const attempt = selectAttempt(scratch, repo);
  const tree = readFileSync(join(attempt, "tree.out"), "utf8").split("\0");
  const symlinks = new Set(tree.filter((item) => /^120000 blob /.test(item)).map((item) => item.slice(item.indexOf("\t") + 1)));
  const paths = tree
    .filter((item) => /^100(?:644|755) blob /.test(item)).map((item) => item.slice(item.indexOf("\t") + 1));
  const db = new DatabaseSync(join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
  let other;
  try {
    if (previous)
      other = new DatabaseSync(join(selectAttempt(scratch, previous), "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
    const otherLinks = other?.prepare("SELECT body,kind,module,origin,resolution FROM graph_links WHERE file=?");
    const shared = {};
    const legacyComparison = other?.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value === "3";
    const legacyTypeScriptLosses = {};
    const graphSchema = db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value;
    // Schema 6 keeps in a link's body only what its row does not hold; the
    // fields read here (kind, target name, range, data) stay in the body.
    if (!["3", "4", "5", "6"].includes(graphSchema)) throw Error("Coverage export supports graph schemas 3 to 6");
    // Schemas 4 and 5 store library targets (5 has no candidate sets); schema
    // 3 (0.1.0) has none, so its library identities are reconstructed from link facts.
    const storedLibrary = graphSchema !== "3" ? db.prepare(`SELECT ecosystem,unit,symbol,version,evidence
      FROM graph_library_targets WHERE link=? AND role='target'`) : null;
    const files = db.prepare(`SELECT path,status,json_extract(body,'$.module') AS module,
      json_extract(body,'$.version') AS moduleVersion,
      json_extract(body,'$.result.data.go.package') AS package FROM graph_files ORDER BY path`).all();
    const getFile = db.prepare(`SELECT json_extract(body,'$.text') AS text,
      json_extract(body,'$.result.diagnostics[0].message') AS reason,
      json_extract(body,'$.result.diagnostics[0].range.start') AS start FROM graph_files WHERE path=?`);
    const getLinks = db.prepare("SELECT id,body,resolution,kind,module,origin FROM graph_links WHERE file=?");
    const imports = db.prepare("SELECT body,resolution FROM graph_links WHERE file=? AND kind='imports'");
    const declared = db.prepare(`SELECT 1 AS present FROM graph_symbols WHERE name=? AND file=?
      AND json_extract(body,'$.kind') IN ('enum','struct','type','trait','class','interface','function','method') LIMIT 1`);
    const hasName = db.prepare("SELECT 1 FROM graph_symbols WHERE name=? AND json_extract(body,'$.module')='typescript' LIMIT 1");
    const goSignatures = db.prepare(`SELECT file, json_extract(body,'$.data') AS data FROM graph_symbols WHERE name=?
      AND json_extract(body,'$.module')='go' AND json_extract(body,'$.kind')=?`);
    const goDefinitions = db.prepare(`SELECT file, json_extract(body,'$.kind') AS kind,
      json_extract(body,'$.data') AS data FROM graph_symbols WHERE name=? AND json_extract(body,'$.module')='go'`);
    const namesInModule = db.prepare(`SELECT name,file,json_extract(body,'$.kind') AS kind FROM graph_symbols
      WHERE name=? AND json_extract(body,'$.module')=? ORDER BY file,kind LIMIT 16`);
    const candidatesFor = db.prepare(`SELECT s.file,s.name,s.kind,json_extract(s.body,'$.identity') AS identity
      FROM graph_candidates c JOIN graph_symbols s ON s.id=c.symbol WHERE c.link=? ORDER BY s.file,s.name,s.kind,identity`);
    const definitionMemo = new Map();
    const definitions = (name, module) => {
      const key = `${name}\0${module}`;
      if (!definitionMemo.has(key)) definitionMemo.set(key, namesInModule.all(name, module));
      return definitionMemo.get(key);
    };
    const capturedNames = new Map();
    const project = projectEvidence(db, readers, files, paths, symlinks, join(attempt, "checkout"));
    const goPackages = new Map(files.filter(({ module }) => module === "go").map((file) => [file.path, file.package]));
    const goAliasCache = new Map();
    const goAliasesFor = (file, rows) => {
      if (!goAliasCache.has(file)) goAliasCache.set(file, goImports(rows ?? imports.all(file).map(({ body }) => JSON.parse(body))));
      return goAliasCache.get(file);
    };
    const goDeclarations = new Map();
    const goSampleDeclarations = (names, file, aliases) => {
      const directories = new Set([posix.dirname(file)]);
      for (const path of aliases.values()) {
        if (!path) continue;
        for (const directory of project.goDestinations(file, path).directories) directories.add(directory || ".");
      }
      return names.flatMap((name) => {
        if (!goDeclarations.has(name)) goDeclarations.set(name, goDefinitions.all(name).map((row) => ({ ...row, data: JSON.parse(row.data) })));
        return goDeclarations.get(name).filter((row) => directories.has(posix.dirname(row.file))).slice(0, 8).map((row) => {
          const { receiver, owner, results, t, v, underlying } = row.data ?? {};
          const types = new Set([t?.q, underlying?.q, ...(results ?? []).map((result) => result.t?.q)]);
          const bindings = [...goAliasesFor(row.file)].filter(([name]) => types.has(name));
          return { file: row.file, name, kind: row.kind, receiver, owner, results, t, v, underlying, bindings };
        });
      });
    };
    const returnedCache = new Map();
    const goReturned = (file, desc) => {
      if (desc.f?.k !== "name") return null;
      const owner = goPackages.get(file);
      if (!owner) return null;
      const directory = posix.dirname(file);
      const key = JSON.stringify([directory, owner, desc.f.n, desc.i]);
      if (!returnedCache.has(key)) {
        const definitions = goDefinitions.all(desc.f.n).filter((row) => posix.dirname(row.file) === directory && goPackages.get(row.file) === owner);
        const origins = definitions.map((row) => {
          if (row.kind !== "function") return null;
          const result = JSON.parse(row.data)?.results?.[desc.i];
          if (result?.k !== "val" || !result.t?.q) return null;
          const path = goAliasesFor(row.file).get(result.t.q);
          if (!path || classify({ module: "go", kind: "imports", resolution: "unresolved", file: row.file,
            targetName: path }, {}, project) !== "outside") return null;
          return { path, type: result.t.n };
        });
        const first = origins[0];
        returnedCache.set(key, first && origins.every((row) => row?.path === first.path && row?.type === first.type) ? first : null);
      }
      return returnedCache.get(key);
    };
    const goFactory = (file, expr, imports) => {
      const called = expr?.k === "sel" && expr.x?.k === "call" ? expr.x.f : null;
      const specifier = called?.k === "sel" && called.x?.k === "name" ? imports.get(called.x.n) : null;
      if (!specifier) return false;
      const { directories, outside } = project.goDestinations(file, specifier);
      if (outside || directories.length !== 1) return false;
      const fromPackage = (row) => posix.dirname(row.file) === (directories[0] || ".");
      const targets = goSignatures.all(called.n, "function").filter(fromPackage);
      if (!targets.length) return false;
      return targets.every(({ data }) => {
        const returned = JSON.parse(data)?.results?.[expr.x.i];
        if (returned?.k !== "val" || returned.t?.q || !returned.t?.n) return false;
        return goSignatures.all(expr.n, "method").some((method) => fromPackage(method) && JSON.parse(method.data)?.receiver === returned.t.n);
      });
    };
    const counts = new Map();
    const samples = new Map();
    const strata = {};
    const reviewSites = {};
    const reviewOverlap = new Set();
    const workspaceMisses = new Map();
    let unbuiltWorkspaceLinks = 0;
    let unbuiltWorkspaceAssumedLinks = 0;
    const librarySites = new Map();
    const omissions = new Map();
    const failed = new Map();
    const sourceFiles = new Map();
    const checks = {};
    for (const file of files) {
      const previousLinks = otherLinks?.all(file.path).map((row) => ({
        ...JSON.parse(row.body), file: file.path, origin: row.origin, kind: row.kind, module: row.module, resolution: row.resolution,
      }));
      const sharedKeys = previousLinks && new Set(previousLinks.map((link) => sampleKey(repo, link)));
      const compareLegacy = legacyComparison && file.module === "typescript" && Number.parseInt(file.moduleVersion, 10) >= 23;
      const candidateSites = compareLegacy ? new Map() : undefined;
      const snapshot = getFile.get(file.path);
      const source = snapshot.text ?? "";
      const scope = sourceScope(repo.id, file.path, source);
      const lines = countLines(source);
      if (!modules.includes(file.module)) throw Error(`Unexpected graph module on ${file.path}`);
      const countKey = `${file.module}:${scope}`;
      const count = sourceFiles.get(countKey) ?? { module: file.module, scope, files: 0, lines: 0, readableLines: 0 };
      count.files++;
      count.lines += lines;
      if (file.status !== "failed") count.readableLines += lines;
      sourceFiles.set(countKey, count);
      if (file.status === "failed") {
        const family = failedFamily(scope, snapshot.reason ?? "", file.module, source);
        const key = `${file.module}:${family}:${scope}`;
        const entry = failed.get(key) ?? { module: file.module, family, scope, files: 0, lines: 0, examples: [] };
        entry.files++;
        entry.lines += lines;
        if (entry.examples.length < 2) {
          const where = location(source, snapshot.start);
          entry.examples.push({ file: file.path, line: where.line, code: where.code });
        }
        failed.set(key, entry);
      }
      const records = imports.all(file.path).map(({ body, resolution }) => ({ ...JSON.parse(body), resolution }));
      const tsRecordedBindings = new Set(records.filter((link) => !link.data?.specifier)
        .map((link) => `${link.range?.start}:${link.targetName}`));
      const tsRequires = new Set(records.filter((link) => link.data?.require && link.data?.specifier)
        .map((link) => `${link.range?.start}:${link.data.specifier}`));
      let bindings;
      const tsSourceBindings = () => bindings ??= tsBindings(readers.ts, file.path, source);
      const shapes = quotas && file.module === "typescript" && file.status !== "failed" ?
        typescriptShapes(readers.ts, tsSourceBindings().source, tsSourceBindings().names) : undefined;
      const observedSites = new Set();
      const reviewByBucket = new Map();
      const omittedCandidates = shapes?.omittedCandidates ?? [];
      const evidence = {
        goImports: file.module === "go" ? goAliasesFor(file.path, records) : new Map(),
        goExplicitAliases: new Set(records.map((link) => link.data?.alias).filter(Boolean)),
        goReturned: (desc) => goReturned(file.path, desc),
        rustImports: file.module === "rust" ? rustImports(records) : new Map(),
        rustStoredTargets: file.module === "rust" && graphSchema !== "3" && Number.parseInt(file.moduleVersion, 10) >= 29,
        // Go records library targets from module 30 (C-14): no reconstruction.
        goStoredTargets: file.module === "go" && graphSchema !== "3" && Number.parseInt(file.moduleVersion, 10) >= 30,
        tsSpecifiers: new Set(records.map((link) => link.data?.specifier).filter(Boolean)),
        tsImports: () => tsSourceBindings().imports,
        tsImportMember: (name) => {
          const binding = tsSourceBindings().importMembers.get(name);
          if (binding && (tsRecordedBindings.has(`${binding.start}:${binding.member}`) ||
              binding.member === "*" && tsRequires.has(`${binding.start}:${binding.specifier}`))) return binding;
          return undefined;
        },
        tsSpecifierAt: (offset) => tsSourceBindings().specifiers.find(({ start, end }) => start <= offset && offset < end)?.value,
        tsPropertyRoot: (offset) => tsSourceBindings().propertyRoots.get(offset),
        tsLiteral: (offset) => tsSourceBindings().literalProperties.has(offset),
        tsGlobal: (name) => {
          if (!capturedNames.has(name)) capturedNames.set(name, Boolean(hasName.get(name)));
          const local = tsSourceBindings();
          return !local.unsafe && !local.names.has(name) && !capturedNames.get(name);
        },
      };
      for (const row of getLinks.iterate(file.path)) {
        // Schema 6 keeps the row's own fields (id, file, origin …) out of the body.
        const link = { ...JSON.parse(row.body), id: row.id, file: file.path, origin: row.origin, module: row.module, moduleVersion: file.moduleVersion, kind: row.kind, resolution: row.resolution };
        const unbuilt = row.module === "typescript" &&
          link.data?.assumes?.includes("ts-unbuilt-entry-is-compiler-emit");
        if (row.module === "typescript" && row.resolution === "resolved" && !unbuilt &&
            typeof link.data?.unbuiltEntry?.build === "string") unbuiltWorkspaceLinks++;
        if (row.resolution === "library") link.library = storedLibrary?.get(row.id);
        if (quotas && link.range && !["contains", "receiver"].includes(link.kind)) {
          if (link.kind !== "calls" || file.module === "typescript") observedSites.add(link.range.start);
          const base = link.data?.expr?.x;
          if (file.module === "go" && link.kind === "calls" && base?.k === "name" && !evidence.goImports.has(base.n)) {
            const local = goSampleDeclarations([base.n], file.path, new Map()).some((row) =>
              row.kind === "var" && goPackages.get(row.file) === file.package);
            if (local) omittedCandidates.push({ family: "go-package-receiver", name: base.n, start: link.range.start });
          }
        }
        const disposition = classify(link, evidence, project);
        const library = externalIdentity(link, evidence, project, disposition);
        if (unbuilt && (row.resolution === "resolved" || library?.level === 2))
          unbuiltWorkspaceAssumedLinks++;
        const tsReason = link.data?.reasonWithoutConfig ?? link.data?.reason;
        const tsExternal = link.module === "typescript" && link.resolution === "unresolved" &&
          (link.data?.reason === "external-package" || workspaceEntryMissing(tsReason));
        const tsRoot = tsExternal ? /^(?:new\s+)?([\w$]+)(?:\??\.[\w$]+)?$/.exec(link.targetName)?.[1] : undefined;
        const specifier = tsExternal ? link.data?.specifier ?? (["imports", "exports"].includes(link.kind) ?
          evidence.tsSpecifierAt(link.range?.start) : evidence.tsImports().get(tsRoot)) : undefined;
        const workspaceName = specifier ? packageName(specifier) : undefined;
        const sibling = workspaceName && project.workspace.has(workspaceName) &&
          !["outside", "unclassified"].includes(project.tsLocation(file.path, workspaceName)) ? workspaceName : undefined;
        if (sibling) {
          if (disposition === "outside" || library) throw Error(`Workspace package classified outside at ${repo.id}/${file.path}`);
          const row = workspaceMisses.get(sibling) ?? { name: sibling, links: 0, files: new Set(), examples: [] };
          row.links++;
          row.files.add(file.path);
          if (row.examples.length < 2) {
            const { line } = location(source, link.range?.start);
            row.examples.push({ file: file.path, line });
          }
          workspaceMisses.set(sibling, row);
        }
        const tuple = [link.module, link.kind, link.resolution, link.data?.reason ?? null, link.data?.uncertainty ?? null, scope, disposition];
        const assumed = Array.isArray(link.data?.assumes) && link.data.assumes.length > 0;
        const identity = [library?.level ?? null, library?.evidence ?? null, library?.gap ?? null, assumed];
        const key = JSON.stringify([...tuple, ...identity]);
        const aggregate = counts.get(key);
        const blocked = Number(link.data?.blocked === true);
        if (aggregate) { aggregate[7]++; aggregate[8] += blocked; }
        else counts.set(key, [...tuple, 1, blocked, ...identity]);
        if (library) {
          const group = JSON.stringify([link.module, link.kind, library.level, library.evidence, library.gap]);
          if (!librarySites.has(group)) {
            librarySites.set(group, { module: link.module, kind: link.kind, file: file.path,
              line: location(source, link.range?.start).line, ...library });
          }
        }
        const stratum = sampleStratum(link, disposition);
        const bucket = stratum ? reviewBucket(stratum, scope, disposition) : null;
        const references = referenceFiles?.get(file.path);
        const rank = stratum || references || sharedKeys ? sampleKey(repo, link) : null;
        if (candidateSites && rank) {
          const previous = candidateSites.get(rank);
          const score = link.resolution === "resolved" ? 2 : library?.level ?? 0;
          if (!previous || score > previous.score) candidateSites.set(rank, { score, link });
        }
        if (sharedKeys?.has(rank)) {
          const score = shared[link.module] ??= { links: 0, level2: 0, assumedLevel2: 0 };
          score.links++;
          if (link.resolution === "resolved" || library?.level === 2) {
            score.level2++;
            if (assumed && (link.resolution === "resolved" || link.resolution === "library")) score.assumedLevel2++;
          }
        }
        const state = library ? "outside" : link.resolution;
        const matched = rank && references?.has(rank);
        const verifiedCandidates = matched && state === "ambiguous" ? candidatesFor.all(row.id) : [];
        const candidateKey = verifiedCandidates.length ? createHash("sha256").update(JSON.stringify(verifiedCandidates)).digest("hex") : null;
        let site;
        if (bucket) {
          const ranks = reviewByBucket.get(bucket) ?? new Map();
          if (!reviewByBucket.has(bucket)) reviewByBucket.set(bucket, ranks);
          site = ranks.get(rank) ?? new Map();
          if (!ranks.has(rank)) ranks.set(rank, site);
          addObservation(site, JSON.stringify(library ?? state), () => ({ state, bucket, ...(library && { library }) }));
        }
        if (matched) {
          const observations = checks[rank] ?? new Map();
          if (!checks[rank]) checks[rank] = observations;
          addObservation(observations, JSON.stringify([state, bucket, library, candidateKey]),
            () => ({ state, bucket, ...(library && { library }), ...(candidateKey && { candidateKey }) }));
        }
        if (!stratum) continue;
        const population = `${stratum}:${scope}`;
        strata[population] = (strata[population] ?? 0) + 1;
        const sampleBucket = quotas ? bucket : stratum;
        remember(samples, sampleBucket, rank, () => {
          const p = location(source, link.range?.start);
          const data = link.data ?? {};
          const propertyRoot = quotas && link.module === "typescript" ? evidence.tsPropertyRoot(link.range?.start) : undefined;
          const targetRoot = propertyRoot ?? /^[\w$]+/.exec(link.targetName)?.[0];
          const expr = data.expr;
          const type = data.receiverType?.split("::").at(-1) ?? targetRoot;
          const binding = link.module === "rust" ? evidence.rustImports.get(targetRoot) :
            link.module === "typescript" ? evidence.tsImports().get(targetRoot) : evidence.goImports.get(targetRoot);
          const used = new Set([...(link.targetName ?? "").matchAll(/\b\w+\b/g)].map(([name]) => name));
          if (quotas) for (const [name] of JSON.stringify(expr ?? {}).matchAll(/\b\w+\b/g)) used.add(name);
          const aliases = link.module === "rust" ? evidence.rustImports : link.module === "go" ? evidence.goImports :
            quotas ? evidence.tsImports() : [];
          const origin = (path) => path && classify({ module: link.module, kind: "imports", file: file.path,
            resolution: "unresolved", targetName: path, data: { path, specifier: path } }, evidence, project);
          if (targetRoot) used.add(targetRoot);
          const relevantNames = [...new Set([targetRoot, type, expr?.x?.t?.n, data.method,
            /(?:\.|::)(\w+)$/.exec(link.targetName)?.[1]])].filter((name) => /^\w{2,65}$/.test(name ?? ""));
          const clues = quotas ? sourceClues(source, link.range?.start ?? 0, relevantNames) : [];
          for (const clue of clues) for (const [name] of clue.matchAll(/\b\w+\b/g)) used.add(name);
          const tsSite = quotas && link.module === "typescript" && link.kind === "calls" ?
            tsCallSite(readers.ts, tsSourceBindings().source, link.range) : undefined;
          const candidates = quotas && state === "ambiguous" ? verifiedCandidates.length ?
            verifiedCandidates : candidatesFor.all(row.id) : undefined;
          return { repo: repo.id, file: file.path, line: p.line, code: p.code, before: p.before,
            scope, kind: link.kind, disposition, target: link.targetName, reason: link.data?.reason ?? link.data?.uncertainty ?? null,
            ...(quotas ? { stratum, binding, sibling, propertyRoot, offset: link.range?.start, observations: site,
              after: source.slice(link.range?.start ?? 0, (link.range?.start ?? 0) + 460),
              aliases: [...aliases].filter(([name]) => used.has(name)).map(([name, path]) => [name, path, origin(path)]),
              clues, tsSite,
              tsNestedFunction: shapes?.nested.has(targetRoot) || undefined,
              tsObjectMember: shapes?.objectMembers.has(link.range?.start) || undefined,
              rustGlob: link.module === "rust" ? records.filter((record) => record.data?.glob).map((record) => record.targetName) : undefined,
              tsConfig: link.module === "typescript" ? [...project.tsConfigs].filter(([path]) => {
                const dir = posix.dirname(path);
                return dir === "." || file.path.startsWith(`${dir}/`);
              }).sort(([a], [b]) => b.length - a.length).slice(0, 3) : undefined,
              definitions: relevantNames.flatMap((name) => definitions(name, link.module)),
              goDefinitions: link.module === "go" ? goSampleDeclarations([...used].filter((name) => /^\w{2,65}$/.test(name)),
                file.path, evidence.goImports) : undefined,
              candidates: candidates?.slice(0, 20), candidateCount: candidates?.length,
              candidateKey: candidates?.length ? createHash("sha256").update(JSON.stringify(candidates)).digest("hex") : undefined,
              tsLocalBindings: link.module === "typescript" ? tsSourceBindings().names.get(targetRoot) : undefined,
              tsLiteralReceiver: link.module === "typescript" && evidence.tsLiteral(link.range?.start) || undefined } : {}),
            ...(type && declared.get(type, file.path) ? { declaredHere: true } : {}),
            ...(link.module === "go" ? { expr, open: data.open,
              ...(link.kind === "calls" && goFactory(file.path, expr, evidence.goImports) ? { factory: "inside" } : {}) } : {}),
            ...(link.module === "rust" ? { receiver: data.receiverType, method: data.method, impl: data.implType,
              ...(quotas && { receiverBindings: data.genericBindings }) } : {}),
            ...(link.module === "typescript" ? { jsx: data.jsx, specifier: data.specifier ?? evidence.tsImports().get(targetRoot) } : {}) };
        }, quotas?.get(sampleBucket) ?? (quotas ? 6 : sampleSize(sampleBucket)));
      }
      if (candidateSites) for (const previous of previousLinks) {
        if (previous.module !== "typescript" || previous.resolution !== "unresolved") continue;
        const old = externalIdentity(previous, evidence, project, classify(previous, evidence, project));
        if (old?.level !== 2) continue;
        const current = candidateSites.get(sampleKey(repo, previous));
        if (current?.score === 2) continue;
        const data = current?.link.data;
        const reason = current?.score === 1 ? "unit-only" :
          data?.reason === "workspace-manifest-unreadable" ? data.reason :
            data?.assumes?.join("+") || data?.reason || current?.link.resolution || "site-absent";
        const reasonKey = `${legacyTypeScriptProof(previous, evidence)}:${previous.kind}:${reason}`;
        const loss = legacyTypeScriptLosses[reasonKey] ??= { count: 0, examples: [] };
        loss.count++;
        if (loss.examples.length < 3) loss.examples.push({ file: file.path,
          line: location(source, previous.range?.start).line, name: previous.targetName, old });
      }
      const strataBySite = new Map();
      for (const [bucket, ranks] of reviewByBucket) {
        const eligible = [...ranks.values()].filter((observations) =>
          [...observations.values()].some(({ state }) => state !== "outside"));
        reviewSites[bucket] = (reviewSites[bucket] ?? 0) + eligible.length;
        for (const rank of ranks.keys()) {
          const others = strataBySite.get(rank) ?? [];
          for (const other of others) reviewOverlap.add(JSON.stringify([bucket, other].sort(compare)));
          others.push(bucket);
          strataBySite.set(rank, others);
        }
      }
      if (goMapKeys && file.module === "go" && file.status !== "failed" && /\bmap\s*\[/.test(source)) {
        for (const site of goMapKeys(source)) {
          if (goSampleDeclarations([site.name], file.path, new Map()).some((row) =>
            ["const", "var"].includes(row.kind) && goPackages.get(row.file) === file.package)) {
            omittedCandidates.push({ ...site, family: "go-map-key" });
          }
        }
      }
      const visited = new Set();
      for (const { family, name, start } of omittedCandidates) {
        if (observedSites.has(start)) continue;
        const key = `${family}:${start}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const row = omissions.get(family) ?? { family, sites: 0, examples: [] };
        row.sites++;
        if (row.examples.length < 2) {
          row.examples.push({ file: file.path, line: location(source, start).line, name });
        }
        omissions.set(family, row);
      }
    }
    const rows = [...counts].sort(([a], [b]) => compare(a, b)).map(([, value]) => value);
    const warm = readJson(join(attempt, "warm.out")).counts;
    if (!storedTotalsAgree(rows, warm)) throw Error(`Stored link totals disagree with released CLI for ${repo.id}`);
    return { audit: { id: repo.id, language: repo.language, commit: repo.commit, outcome: repo.outcome,
      ...(repo.install && { install: repo.install }),
      ...(repo.language === "typescript" && { unbuiltWorkspaceLinks, unbuiltWorkspaceAssumedLinks }),
      trackedSource: repo.trackedSource, breakdown: rows, sourceFiles: [...sourceFiles.values()],
      failedSources: [...failed.values()].map(({ ...record }) => {
        delete record.examples;
        return record;
      }), strata, reviewSites,
      ...(other ? { shared } : {}),
      ...(Object.keys(legacyTypeScriptLosses).length ? { legacyTypeScriptLosses } : {}),
      ...(reviewOverlap.size ? { reviewOverlap: [...reviewOverlap].sort(compare).map((key) => JSON.parse(key)) } : {}),
      ...(librarySites.size ? { libraryExamples: [...librarySites.values()] } : {}),
      ...(omissions.size ? { sourceOmissions: [...omissions.values()] } : {}),
      ...(workspaceMisses.size ? { workspaceMisses: [...workspaceMisses.values()].map((row) => ({ ...row, files: row.files.size })) } : {}),
      ...(referenceFiles ? { checks: Object.fromEntries(Object.entries(checks).map(([key, facts]) => [key, [...facts.values()]])) } : {}) },
      failedExamples: [...failed.values()],
      samples: Object.fromEntries([...samples].map(([bucket, rows]) => [bucket, rows.map(({ observations, ...row }) =>
        observations ? { ...row, observations: [...observations.values()] } : row)])) };
  } finally { other?.close(); db.close(); }
}
