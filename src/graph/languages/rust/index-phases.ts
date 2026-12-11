// SPDX-License-Identifier: MIT
// The Rust analysis and resolve phases, run in a worker or inline.
import type {
  AddedLink,
  AnalyzedFile,
  GraphFile,
  GraphLink,
  Json,
  LinkResolution,
  ResolutionResult,
} from "../../types.js";
import { contentHash, fileFacts } from "../../identity.js";
import { guard } from "../../kept-input.js";
import { resolveRust, type RustDecisionScope } from "./resolve.js";
import { resolveRustTwice } from "./resolve-twice.js";
import {
  keptSetupDifferences,
  setupSurface,
  setupSurfaceDifferences,
} from "./setup-surface.js";
import type { RustResolver } from "./resolve-state.js";
import { FILE_LOCAL_LINKS, labelPositions } from "./positions.js";
import { macroScopeAssumption } from "./macro-scope.js";
import { decisionDigest, rustFingerprint } from "./incremental.js";
import { nameDeltaScope, surfaceNameDelta } from "./name-delta.js";
import { fileValueDelta, patchSetup, type ValueDelta } from "./setup-patch.js";
import type { SetupSnapshot } from "./resolve-twice.js";
import { linkOrder, pathOrder, symbolOrder } from "./order.js";
import {
  analysisInput,
  beyondTest,
  crateRoots,
  decodedInput,
  OPEN_DATA,
  type RustAnalysisInput,
  type ScopedRequest,
  type ToolchainDecisions,
} from "./index-input.js";
import { decideToolchain } from "./index-toolchain.js";
import { withToolchainAnswers } from "./index-answers.js";
import {
  absentSources,
  openDependencySources,
  type DependencyReader,
  type DependencySources,
} from "./dependency-source.js";

const TARGET_HINT_LIMIT = 16;

/**
 * C-36: why the edited files' links cannot be re-decided alone, or undefined
 * with their analyzed results when they can. Every other file keeps its
 * stored annotations and decisions only when (1) each edited file is clean
 * before and after, (2) its surface is unchanged, before and after analysis,
 * except for by-name items (name-delta.ts), whose names put every file that
 * spells one in the scope, and (3) no lookup cut was met while deciding the
 * scope's links, with its new facts
 * and with its old ones, in the analysis and the resolution pass. Answers
 * met without a cut do not depend on which lookups ran before them, so the
 * edited file's decisions equal a cold index's, and adding or removing its
 * lookups cannot change another file's. When all of an edited file's facts,
 * before and after analysis, are the same up to offset ranks, its old lookups
 * are its new ones, and the new check stands for both; a cut is then
 * accepted when the scope's decisions equal the stored ones (`cutsStand`).
 */
function scopedAnalysis(request: ScopedRequest):
  | { reason: string }
  | {
      files: Pick<GraphFile, "path" | "result">[];
      scope: readonly string[];
      /** The resolution of the scope over the analyzed records. */
      resolution: ResolutionResult;
      cuts: number;
      isomorphic: boolean;
      /** The kept process's setup stood for its analysis (keptSetup). */
      keptSetupReused?: true;
      /** It stood for the check of the scope's old facts. */
      checkSetupReused?: true;
    } {
  const {
    projectId,
    files,
    contextFiles,
    dependencySources,
    scope: edited,
    previous,
    perFile,
    keptSetup,
  } = request;
  const dependencyReader = request.dependencyReader;
  const sources = dependencySources
    ? { dependencySources, ...(dependencyReader ? { dependencyReader } : {}) }
    : {};
  const before = new Map(previous.map((file) => [file.path, file]));
  const current = new Map(files.map((file) => [file.path, file]));
  const roots = crateRoots(contextFiles, files);
  // Isomorphic: every fact of the file is the same up to offset ranks, so
  // its old and new lookups are the same and one check covers both.
  let isomorphic = true;
  // Names of by-name items the edits added, removed or changed: the files
  // that spell one are decided again with the edited ones.
  const names = new Set<string>();
  for (const path of edited) {
    const old = before.get(path),
      now = current.get(path);
    if (!old || !now) return { reason: "previous-record" };
    if (old.result.status !== "clean" || now.result.status !== "clean")
      return { reason: "status" };
    const oldInput = analysisInput(old, roots).result,
      newInput = analysisInput(now, roots).result;
    if (
      rustFingerprint(oldInput, "surface") !==
      rustFingerprint(newInput, "surface")
    ) {
      const delta = surfaceNameDelta(oldInput, newInput);
      if (!delta) return { reason: "surface" };
      for (const name of delta) names.add(name);
    }
    isomorphic &&=
      rustFingerprint(oldInput, "all") === rustFingerprint(newInput, "all");
  }
  let scope = edited;
  if (names.size) {
    const widened = nameDeltaScope(files, edited, names);
    if (!widened) return { reason: "name-delta" };
    scope = widened;
  }
  const restored = files.map((file) => before.get(file.path) ?? file);
  // One resolver for both passes (resolve-twice.ts): the analysis of the
  // scope and the scope's resolution over the analyzed records, which the
  // resolution phase would read back from the store.
  const cut = (pass: { decisionCuts: number; resolveDecisionCuts?: number }) =>
    pass.decisionCuts > 0 || (pass.resolveDecisionCuts ?? 0) > 0;
  // The scope decided with its old facts: whether those lookups met a cut.
  // Run first, while the kept setup is the one made from these records (the
  // last run's): it stands for this pass's, so an edit that changes a
  // surface makes one setup, not two. It gets a copy of the kept setup's
  // record, so what it keeps is never kept; the snapshot it restores from
  // is refilled from its own copies on each use (resolve-twice.ts), so a
  // pass that throws leaves it as it was.
  let checkSetupReused = false;
  if (!isomorphic) {
    const check = rustPhases.analyze({
      projectId,
      files: restored,
      contextFiles,
      ...sources,
      scope,
      handOverScope: true,
      ...(perFile ? { perFile } : {}),
      ...(keptSetup ? { keptSetup: { ...keptSetup } } : {}),
    });
    checkSetupReused = !!check.keptSetupReused;
    if (cut(check)) return { reason: "lookup-cut" };
  }
  const analysis = rustPhases.analyze({
    projectId,
    files,
    contextFiles,
    ...sources,
    scope,
    handOverScope: true,
    ...(perFile ? { perFile } : {}),
    ...(keptSetup ? { keptSetup } : {}),
  });
  if (!analysis.resolution || (cut(analysis) && !isomorphic))
    return { reason: "lookup-cut" };
  // An answer met through a cut can depend on which lookups ran first.
  // When every fact of the edited files is the same up to offset ranks,
  // before and after analysis, a full analysis meets the same lookups in
  // the same order as the stored one did: its decisions are the stored
  // ones, so other files keep theirs, and the scope's own stand when they
  // equal the stored decisions (their digest, decisionDigest).
  const cutsStand = () =>
    isomorphic &&
    names.size === 0 &&
    edited.every((path) => {
      const stored = (before.get(path)!.result.data as { decisions?: Json })
        ?.decisions;
      const now = analysis.files.find((file) => file.path === path)?.result
        .data as { decisions?: Json } | undefined;
      return typeof stored === "string" && now?.decisions === stored;
    });
  const analyzed = new Map(analysis.files.map((file) => [file.path, file]));
  for (const path of edited) {
    const now = analyzed.get(path)!.result,
      old = before.get(path)!.result;
    if (rustFingerprint(now, "surface") !== rustFingerprint(old, "surface")) {
      const delta = surfaceNameDelta(old, now);
      if (!delta || [...delta].some((name) => !names.has(name)))
        return { reason: "analyzed-surface" };
    }
    isomorphic &&= rustFingerprint(now, "all") === rustFingerprint(old, "all");
  }
  if (cut(analysis) && !cutsStand()) return { reason: "lookup-cut" };
  return {
    files: analysis.files,
    scope,
    resolution: analysis.resolution,
    cuts: analysis.cuts,
    isomorphic,
    ...(analysis.keptSetupReused ? { keptSetupReused: true as const } : {}),
    ...(checkSetupReused ? { checkSetupReused: true as const } : {}),
  };
}

/**
 * A stored link's data as the resolve phase reads it. Publication clears
 * open-link facts after an accepted library offer. An unchanged analysis
 * leaves those settled rows in place. Compare the retained offer against
 * its original source facts again, without changing the published row or
 * requiring an unchanged file write.
 */
function resolvedData(stored: Json | undefined): Json | undefined {
  const data = (stored ?? {}) as Record<string, Json>;
  const offer = data.toolchainLibrary as Record<string, Json> | undefined;
  const routeOff = offer?.routeOff;
  if (
    !offer?.library ||
    "clears" in offer ||
    !routeOff ||
    typeof routeOff !== "object" ||
    Array.isArray(routeOff)
  )
    return stored;
  const missing = OPEN_DATA.filter((key) => !(key in data) && key in routeOff);
  return missing.length
    ? {
        ...data,
        ...Object.fromEntries(missing.map((key) => [key, routeOff[key]!])),
      }
    : stored;
}

/**
 * C-36's scoped analysis alone, for the kept process (resident.ts): its
 * result, or why it cannot stand, without the full pass a fallback needs.
 * The full pass runs where a cold one would, so its whole result never
 * crosses from the kept process and the two never hold memory at once.
 */
export function analyzeScopedOnly(encoded: ScopedRequest) {
  const request = decodedInput(encoded);
  const { dependencySources } = request;
  const scoped = scopedAnalysis({
    ...request,
    ...(dependencySources
      ? {
          dependencySources,
          dependencyReader: openDependencySources(dependencySources),
        }
      : {}),
  });
  return "files" in scoped
    ? { scoped: true as const, ...scoped }
    : { scoped: false as const, reason: scoped.reason };
}

export const rustPhases = {
  analyzeScoped(encoded: ScopedRequest) {
    const request = decodedInput(encoded);
    const { projectId, files, contextFiles, dependencySources, toolchain } =
      request;
    // Every pass below reads the same dependency files: one reader for all.
    const dependency = dependencySources
      ? {
          dependencySources,
          dependencyReader: openDependencySources(dependencySources),
        }
      : {};
    const scoped = scopedAnalysis({ ...request, ...dependency });
    if ("files" in scoped) return { scoped: true as const, ...scoped };
    return {
      scoped: false as const,
      reason: scoped.reason,
      ...rustPhases.analyze({
        projectId,
        files,
        contextFiles,
        ...dependency,
        ...(toolchain ? { toolchain } : {}),
      }),
    };
  },
  analyze(encoded: RustAnalysisInput): {
    files: AnalyzedFile[];
    toolchain?: ToolchainDecisions;
    /** The whole project's resolution, when this pass is the resolve phase's too. */
    resolution?: ResolutionResult;
    cuts: number;
    decisionCuts: number;
    /** With `resolution`: the cuts its decisions met. */
    resolveDecisionCuts?: number;
    /** The kept process's setup stood for this pass's (keptSetup). */
    keptSetupReused?: true;
    /** What its reader read outside the checkout (DependencyReads). */
    dependencyReads?: [string, string][];
  } {
    const {
      projectId,
      files: listed,
      contextFiles: contexts,
      dependencySources,
      dependencyReader,
      toolchain,
      scope,
      handOverScope,
      perFile,
      keptSetup,
    } = decodedInput(encoded);
    const files = pathOrder(listed),
      contextFiles = pathOrder(contexts);
    const inScope = scope ? new Set(scope) : undefined;
    const roots = crateRoots(contextFiles, files);
    // A kept record's input and identities depend only on it, its own crate
    // entry and the project: computed once while the record is kept. The
    // input is handed out as a shallow copy, whose fields this pass replaces.
    const entries = files.map((f) => {
      if (!perFile) return undefined;
      const crate = roots.get(f.path);
      const key = JSON.stringify([
        projectId,
        crate && [
          crate.name,
          crate.kind,
          crate.edition,
          crate.manifest,
          crate.workspace,
        ],
      ]);
      let entry = perFile.get(f.result);
      if (entry?.key !== key) {
        entry = {
          key,
          // Never changed after this (the test suite freezes it).
          input:
            f.result.status === "failed"
              ? undefined
              : guard(analysisInput(f, roots)),
        };
        perFile.set(f.result, entry);
      }
      return entry;
    });
    const analyzed = files
      .map((f, i) =>
        f.result.status === "failed"
          ? undefined
          : entries[i]
            ? { path: f.path, result: { ...entries[i].input!.result } }
            : analysisInput(f, roots),
      )
      .filter((a) => a !== undefined);
    const byPath = new Map(analyzed.map((a) => [a.path, a]));
    const updated = files.map((f) => ({
      ...f,
      result: byPath.get(f.path)?.result ?? f.result,
    }));
    // Without the toolchain route, the resolver sees each file's positions as
    // labels (positions.ts): the same for every edit that leaves its surface
    // unchanged. What it hands back is mapped to raw offsets below. The route
    // joins rust-analyzer's raw offsets, so with it positions stay raw.
    const labels = updated.map((f, i) => {
      if (toolchain) return undefined;
      const entry = entries[i];
      if (!entry) return labelPositions(f.result);
      if (entry.labels === undefined)
        entry.labels = labelPositions(f.result) ?? null;
      return entry.labels ?? undefined;
    });
    /**
     * A file's labelled surface (what setup reads of it), as the digest of
     * its text, and the digest of the same without its symbols (`shell`):
     * kept for every file, so a kept setup costs no copy of it.
     */
    const digestsOf = (i: number) => {
      const entry = entries[i];
      if (entry?.surface !== undefined && entry.shell !== undefined)
        return { surface: entry.surface, shell: entry.shell };
      const result = labels[i]?.result ?? updated[i]!.result;
      const data = { ...((result.data ?? {}) as Record<string, Json>) };
      delete data.decisions;
      const shellText = JSON.stringify([result.status, data]);
      const linksText = JSON.stringify(
        result.links.filter((l) => !FILE_LOCAL_LINKS.has(l.kind)),
      );
      // Symbol data setup never reads (a signature, a token digest) is left
      // out: the guard replays setup without it (setup-surface.ts).
      const digests = {
        surface: contentHash(
          shellText +
            linksText +
            JSON.stringify(result.symbols.map(setupSurface)),
        ),
        shell: contentHash(shellText),
      };
      if (entry) Object.assign(entry, digests);
      return digests;
    };
    const resolverFiles = updated.map((f, i) =>
      labels[i] ? { ...f, result: labels[i].result } : f,
    );
    const facts = resolverFiles.map((f, i) => {
      const entry = entries[i];
      if (!entry) return fileFacts(projectId, f);
      return (entry.facts ??= fileFacts(projectId, f));
    });
    // The kept setup stands for this run's when the project, its contexts and
    // dependency sources and its files are those it was made from, and each
    // file is the one it saw or has the same labelled surface: setup reads
    // nothing else (setup-surface.ts). Such a file's run uses the kept
    // symbols and surface links (the same ids, labels and data, surface links
    // first: parse.ts) with its own file-local links. A file whose surface
    // differs only in free value items it adds, removes or renames, every
    // other fact keeping its label, has the kept setup patched to it
    // (setup-patch.ts), with the kept symbols it still has.
    // Also which locked packages' sources are not in Cargo's cache (a
    // `cargo fetch` elsewhere adds them): setup reads the ones it finds.
    // Taken before this run's setup, so a change during it counts too.
    const setupKey =
      keptSetup && !toolchain
        ? contentHash(
            JSON.stringify([
              projectId,
              contextFiles,
              dependencySources ?? null,
              dependencySources
                ? absentSources(dependencySources, false).absent
                : null,
            ]),
          )
        : undefined;
    // Over the whole project and without the toolchain route, this pass
    // also makes the resolve phase's decisions, from the same setup and
    // decision loop (resolve-twice.ts), and hands them over with the derived
    // links: the resolver runs once.
    const handOver = (!inScope || !!handOverScope) && !toolchain;
    const kept = keptSetup?.files;
    const patched: (ReturnType<typeof fileValueDelta> | undefined)[] = [];
    let delta = undefined as ValueDelta | undefined;
    const reuse =
      setupKey !== undefined &&
      keptSetup!.snapshot !== undefined &&
      keptSetup!.key === setupKey &&
      kept?.size === files.length &&
      files.every((f, i) => {
        const before = kept.get(f.path);
        if (!before || !labels[i]) return false;
        if (before.facts === facts[i]) return true;
        const digests = digestsOf(i);
        if (before.shell !== digests.shell) return false;
        if (before.surface === digests.surface) {
          const local = facts[i]!.links.filter((l) =>
            FILE_LOCAL_LINKS.has(l.kind),
          );
          return before.facts.links
            .slice(0, facts[i]!.links.length - local.length)
            .every((l, j) => l.id === facts[i]!.links[j]!.id);
        }
        const found = fileValueDelta(before.facts, facts[i]!);
        if (!found) return false;
        patched[i] = found;
        delta ??= { added: [], removed: [] };
        delta.added.push(...found.delta.added);
        delta.removed.push(...found.delta.removed);
        return true;
      });
    if (reuse)
      files.forEach((f, i) => {
        const before = kept.get(f.path)!;
        if (before.facts === facts[i]) return;
        const surfaceCount = before.facts.links.filter(
          (l) => !FILE_LOCAL_LINKS.has(l.kind),
        ).length;
        const patch = patched[i];
        facts[i] = patch
          ? { symbols: patch.symbols, links: patch.links }
          : {
              symbols: before.facts.symbols,
              links: [
                ...before.facts.links.slice(0, surfaceCount),
                ...facts[i]!.links.slice(surfaceCount),
              ],
            };
        if (entries[i]) entries[i].facts = facts[i];
      });
    // Each symbol carries this run's data, set in place: a kept symbol stands
    // for every record of its file alike in what setup reads (setupSurface),
    // and the setup containers holding it and this run's passes read its
    // data from it. A reused setup's size changes with its symbols' data,
    // and a patched one's with the symbols it adds and removes. The file
    // symbol's range spans every label: it grows with an item added last.
    const reused = reuse ? keptSetup!.snapshot : undefined;
    const jsonBytes = (value: unknown) =>
      value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value));
    if (reused && delta)
      reused.dataBytes +=
        delta.added.reduce((n, s) => n + jsonBytes(s), 0) -
        delta.removed.reduce((n, s) => n + jsonBytes(s), 0);
    facts.forEach((fact, i) => {
      const drafts = resolverFiles[i]!.result.symbols;
      fact.symbols.forEach((symbol, j) => {
        const range = drafts[j]!.range;
        if (
          symbol.range.start !== range.start ||
          symbol.range.end !== range.end
        )
          symbol.range = range;
        const data = drafts[j]!.data;
        if (symbol.data === data) return;
        if (reused)
          reused.dataBytes += jsonBytes(data) - jsonBytes(symbol.data);
        if (data === undefined) delete symbol.data;
        else symbol.data = data;
      });
    });
    if (keptSetup && setupKey !== undefined) {
      keptSetup.key = setupKey;
      keptSetup.files = new Map(
        files.map((f, i) => [f.path, { ...digestsOf(i), facts: facts[i]! }]),
      );
      // A patch is made in the run that hands its decisions over.
      if (!reuse || (delta && !handOver)) delete keptSetup.snapshot;
    }
    const rawOf = new Map(
      updated.flatMap((f, i) => (labels[i] ? [[f.path, labels[i].raw]] : [])),
    );
    /** A derived link's range at the raw offsets of its file. */
    const rawLink = (link: AddedLink): AddedLink => {
      const raw = rawOf.get(link.file);
      return raw
        ? {
            ...link,
            range: {
              start: raw.get(link.range.start) ?? link.range.start,
              end: raw.get(link.range.end) ?? link.range.end,
            },
          }
        : link;
    };
    const unknown = new Map<
      string,
      {
        targets?: string[];
        targetCount?: number;
        reason: string;
        files?: string[] | undefined;
        attributes?: string[] | undefined;
      }
    >();
    const presence = new Map<string, string[]>();
    const conditions = new Map<string, string[]>();
    const assumedScope = new Set<string>();
    const notes = new Map<string, Record<string, Json>>();
    // C-43 review: symbols declared in a cfg-gated module (or a module no
    // declaration reaches), for the toolchain's cfg-variant guard only.
    const moduleGated = new Set<string>();
    // Of those, the ones whose module path has a twin at some level of the
    // chain, or whose module conditions cannot be seen.
    const moduleTwin = new Set<string>();
    // Design B: every symbol's module-chain conditions (`test` included).
    const moduleChain = new Map<string, string[]>();
    const decide: RustDecisionScope = inScope ? { files: inScope } : {};
    const answered: { id: string; data?: Json | undefined }[] = [];
    // One reader for the analysis and the resolution it hands over: what
    // it read outside the checkout is returned with them.
    const reader =
      dependencyReader ??
      (dependencySources
        ? openDependencySources(dependencySources)
        : undefined);
    const args: Parameters<typeof resolveRust> = [
      {
        projectId,
        files: resolverFiles,
        contextFiles,
        ...(reader ? { dependencyReader: reader } : {}),
        symbols: symbolOrder(facts.flatMap((f) => f.symbols)),
        links: linkOrder(facts.flatMap((f) => f.links)),
      },
      (l, targets, reason, files, attributes) =>
        unknown.set(l.id, {
          ...(reason === "invalid-code"
            ? {}
            : targets.length > TARGET_HINT_LIMIT
              ? { targetCount: targets.length }
              : { targets: targets.map((t) => t.id).sort() }),
          reason:
            reason !== "invalid-code" && targets.length > TARGET_HINT_LIMIT
              ? reason + "; too-many-targets"
              : reason,
          files: files ? [...new Set(files)].sort() : undefined,
          attributes: attributes?.length
            ? [...new Set(attributes)].sort()
            : undefined,
        }),
      (symbol, attributes, gates, modules) => {
        presence.set(symbol.id, attributes);
        conditions.set(symbol.id, gates);
        if (beyondTest(modules)) moduleGated.add(symbol.id);
        if (modules.length) moduleChain.set(symbol.id, modules);
        if (
          modules.includes("?module-twin") ||
          modules.includes("?module-not-declared")
        )
          moduleTwin.add(symbol.id);
      },
      (link, gates) => conditions.set(link.id, gates),
      undefined,
      undefined,
      (link, extra) => notes.set(link.id, extra),
      (link, assumed) => {
        unknown.delete(link.id);
        if (assumed) assumedScope.add(link.id);
      },
      undefined,
      decide,
    ];
    // A scope's resolve tail reads every other file's links as the resolve
    // pass reads them: as stored.
    const outside = new Map<GraphLink, Json | undefined>();
    if (handOver && inScope)
      files.forEach((file, i) => {
        if (inScope.has(file.path)) return;
        // As stored, labelled as the resolver sees this file: made once
        // while the record is kept (its entry), since only the record and
        // its labels decide it.
        const entry = entries[i];
        const made = () =>
          (labels[i]?.apply(file.result) ?? file.result).links.map((link) =>
            resolvedData(link.data),
          );
        let data = entry?.stored;
        if (!data) {
          data = made();
          if (entry) entry.stored = guard(data);
        } else if (
          process.env.PYMTHEG_TEST === "1" &&
          JSON.stringify(data) !== JSON.stringify(made())
        )
          throw Error(`Rust kept stored link data differs at ${file.path}`);
        data.forEach((value, j) => outside.set(facts[i]!.links[j]!, value));
      });
    if (process.env.PYMTHEG_RUST_SETUP_CHECK) {
      // The test suite's and the fuzzer's guard (setup-surface.ts).
      const differing = setupSurfaceDifferences(args);
      if (differing.length)
        throw Error(
          `Rust setup reads more than the surface: ${differing.join(", ")}`,
        );
    }
    const twice = handOver
      ? resolveRustTwice(
          args,
          outside,
          keptSetup && setupKey !== undefined
            ? {
                ...(reuse ? { reuse: keptSetup.snapshot! } : {}),
                ...(reuse && delta
                  ? {
                      patch: (st: RustResolver, snapshot: SetupSnapshot) =>
                        patchSetup(st, snapshot, delta!),
                    }
                  : {}),
                keep: (snapshot) => (keptSetup.snapshot = snapshot),
                ...(process.env.PYMTHEG_TEST === "1" ||
                process.env.PYMTHEG_RUST_SETUP_CHECK
                  ? {
                      check: (st: RustResolver) => {
                        const differing = keptSetupDifferences(st, args);
                        if (differing.length)
                          throw Error(
                            `Rust kept setup differs from a fresh one: ${differing.join(", ")}`,
                          );
                      },
                    }
                  : {}),
              }
            : undefined,
        )
      : undefined;

    const resolutions = twice ? twice.analysis : resolveRust(...args);
    for (let i = 0; i < updated.length; i++) {
      const f = updated[i]!,
        a = inScope && !inScope.has(f.path) ? undefined : byPath.get(f.path);
      if (a)
        a.result.symbols = a.result.symbols.map((symbol, j) => {
          const id = facts[i]!.symbols[j]!.id,
            attributes = presence.get(id);
          symbol = {
            ...symbol,
            data: {
              ...(symbol.data as Record<string, Json>),
              conditions:
                conditions.get(id) ??
                (symbol.data as Record<string, Json>).conditions ??
                [],
            },
          };
          return attributes?.length
            ? {
                ...symbol,
                data: {
                  ...(symbol.data as Record<string, Json>),
                  underOpaqueAttribute: true,
                  opaqueAttributes: attributes,
                },
              }
            : symbol;
        });
      if (a)
        a.result.links = a.result.links.map((l, j) => {
          const id = facts[i]!.links[j]!.id,
            u = unknown.get(id),
            gates = conditions.get(id),
            note = notes.get(id);
          if (gates)
            l = {
              ...l,
              data: { ...(l.data as Record<string, Json>), conditions: gates },
            };
          if (note)
            l = {
              ...l,
              data: { ...(l.data as Record<string, Json>), ...note },
            };
          if (assumedScope.has(id))
            l = {
              ...l,
              data: {
                ...(l.data as Record<string, Json>),
                assumes: [macroScopeAssumption],
              },
            };
          if (twice) answered.push({ id, data: l.data });
          return u
            ? {
                ...l,
                data: {
                  ...(l.data as Record<string, Json>),
                  ...(u.reason === "invalid-code"
                    ? { cause: { files: u.files ?? [] } }
                    : u.targetCount !== undefined
                      ? { targetCount: u.targetCount }
                      : { targets: u.targets ?? [] }),
                  uncertainty: u.reason,
                  ...(u.reason !== "invalid-code" && u.attributes?.length
                    ? { opaqueAttributes: u.attributes }
                    : {}),
                },
              }
            : l;
        });
    }
    const handedOver = twice && {
      resolutions: withToolchainAnswers(answered, twice.resolved),
      links: twice.derived.map(rawLink),
      missingLinkReason: "analysis-resolution-disagreement",
    };
    // Each analysed file records a digest of its decisions, which a later
    // scoped analysis compares with its own (scopedAnalysis).
    if (handedOver) {
      const fileOf = new Map<string, string>();
      updated.forEach((f, i) =>
        facts[i]!.links.forEach((link) => fileOf.set(link.id, f.path)),
      );
      const resolutions = new Map<string, LinkResolution[]>();
      for (const r of handedOver.resolutions) {
        const path = fileOf.get(r.linkId)!;
        resolutions.set(path, [...(resolutions.get(path) ?? []), r]);
      }
      const derived = new Map<string, AddedLink[]>();
      for (const link of handedOver.links)
        derived.set(link.file, [...(derived.get(link.file) ?? []), link]);
      for (const a of analyzed)
        if (!inScope || inScope.has(a.path))
          a.result.data = {
            ...(a.result.data as Record<string, Json>),
            decisions: decisionDigest(
              a.result,
              resolutions.get(a.path) ?? [],
              derived.get(a.path) ?? [],
            ),
          };
    }
    return {
      files: inScope ? analyzed.filter((a) => inScope.has(a.path)) : analyzed,
      ...(handedOver ? { resolution: handedOver } : {}),
      ...(reader ? { dependencyReads: [...reader.reads] } : {}),
      cuts: decide.runCuts ?? 0,
      decisionCuts: decide.decisionCuts ?? 0,
      ...((twice ? twice.setupReused : reuse && !delta)
        ? { keptSetupReused: true as const }
        : {}),
      ...(twice ? { resolveDecisionCuts: twice.resolveDecisionCuts } : {}),
      ...(toolchain
        ? {
            toolchain: decideToolchain(
              updated,
              facts,
              byPath,
              new Map(resolutions.map((r) => [r.linkId, r])),
              toolchain,
              moduleGated,
              moduleTwin,
              moduleChain,
            ),
          }
        : {}),
    };
  },
  resolve(
    input: Parameters<typeof resolveRust>[0] & {
      scope?: readonly string[];
      dependencySources?: DependencySources;
      dependencyReader?: DependencyReader;
    },
  ) {
    const ctx = {
      ...input,
      ...(input.dependencyReader
        ? { dependencyReader: input.dependencyReader }
        : input.dependencySources
          ? { dependencyReader: openDependencySources(input.dependencySources) }
          : {}),
      files: pathOrder(input.files),
      contextFiles: pathOrder(input.contextFiles),
      symbols: symbolOrder(input.symbols),
      // Publication clears open-link facts after an accepted library offer.
      // An unchanged analysis leaves those settled rows in place. Compare
      // the retained offer against its original source facts again, without
      // changing the published row or requiring an unchanged file write.
      links: linkOrder(
        input.links.map((link) => {
          const data = resolvedData(link.data);
          return data === link.data || data === undefined
            ? link
            : { ...link, data };
        }),
      ),
    };
    const links: AddedLink[] = [];
    const decide: RustDecisionScope = ctx.scope
      ? { files: new Set(ctx.scope) }
      : {};
    const decided = resolveRust(
      ctx,
      undefined,
      undefined,
      undefined,
      (l) => links.push(l),
      undefined,
      undefined,
      undefined,
      undefined,
      decide,
    );
    const resolutions = withToolchainAnswers(ctx.links, decided);
    return {
      result: {
        resolutions,
        links,
        missingLinkReason: "analysis-resolution-disagreement",
      },
      cuts: decide.runCuts ?? 0,
      decisionCuts: decide.decisionCuts ?? 0,
    };
  },
};
