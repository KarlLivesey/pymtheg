// SPDX-License-Identifier: MIT
/** Scoped name lookup: dependency crates and the memoised `find`. */
import { MAY_BE_ABSENT } from "../../target-lists.js";
import { dependencyUnit, sysroot } from "./library.js";
import { preludePath } from "./library-std.js";
import {
  absorbTrace,
  createLookupTrace,
  lookupDepth,
  memoGet,
  memoSet,
  traceFits,
} from "./lookup-memo.js";
import { implies, parentIdentity } from "./resolve-attributes.js";
import { conditional } from "./resolve-children.js";
import {
  accepts,
  base,
  data,
  str,
  withoutFailedFiles,
} from "./resolve-common.js";
import { broken } from "./resolve-layout.js";
import { possible } from "./resolve-lazy.js";
import { lookupPath } from "./resolve-lookup-path.js";
import { conditionsFor } from "./resolve-places.js";
import {
  macroIdentityKey,
  macroIdentityPermits,
} from "./resolve-macro-identity.js";
import {
  attachScopeTrace,
  canReuseBaseline,
  capturedScopeTrace,
  clearIncompleteLookups,
  empty,
  lookupText,
  merge,
  recordReads,
  scopeTraceOf,
} from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Namespace, Place } from "./resolve-types.js";

export function corePreludeUnavailable(st: RustResolver, loc: Place): boolean {
  return (
    (data(st.units.get(loc.crate.root) ?? {}).noCoreConditions ??
      []) as string[][]
  ).some((cs) => possible(st, [...(loc.conditions ?? []), ...cs]));
}

export function dependencyLookup(
  st: RustResolver,
  name: string,
  parts: string[],
  loc: Place,
  ns: Namespace,
  seen: Set<string>,
  allowGlobs: boolean,
  accessFrom: Place,
  explicit: boolean,
  absolutePath = false,
): Found {
  const implicitRoot2015 =
    loc.crate.edition === "2015" &&
    !loc.scope &&
    loc.crate.root === accessFrom.crate.root;
  if (
    st.libraryLookup &&
    (explicit ||
      ((!loc.libraryModuleMember || implicitRoot2015) &&
        !loc.noImplicitPrelude &&
        loc.crate.edition))
  ) {
    const conditions = loc.conditions ?? [];
    const noStd = (
      (data(st.units.get(loc.crate.root) ?? {}).noStdConditions ??
        []) as string[][]
    ).some((cs) => possible(st, [...conditions, ...cs]));
    const standard =
      sysroot.has(name) &&
      !loc.crate.deps.has(name) &&
      (explicit ||
        (name === "core" &&
          (!implicitRoot2015 || !loc.libraryModuleMember || noStd)) ||
        (name === "std" && !noStd) ||
        (name === "proc_macro" && loc.crate.procMacro));
    if (
      standard &&
      !explicit &&
      !st.libraryProbe &&
      corePreludeUnavailable(st, loc)
    )
      return {
        ...empty(st, false),
        reason: "core-prelude-availability-unverified",
      };
    const anchor = standard
      ? { unit: { ecosystem: "rust-std", unit: name } }
      : loc.crate.edition === "2015" && !explicit
        ? undefined
        : loc.libraryModuleMember && !explicit
          ? undefined
          : dependencyUnit(
              loc.crate,
              name,
              conditions,
              (conditions) => possible(st, conditions),
              (caller, condition) => implies(st, caller, condition),
              st.libraryProbe,
              st.ctx.dependencyReader,
            );
    if (anchor) {
      // An extern-prelude entry is a crate name in the type namespace.
      if (!parts.length && !["any", "type", "importType"].includes(ns))
        return empty(st);
      const path = { ...anchor, parts };
      if (!macroIdentityPermits(st, path, ns)) return empty(st);
      return { ...empty(st), bound: true, library: path };
    }
  }
  if (loc.crate.edition === "2015" && !explicit) return empty(st);
  const edges = (loc.crate.dependencies ?? []).filter((e) => e.name === name);
  const found = merge(
    st,
    edges.map((edge) => {
      const targets = st.packagesByManifest.get(edge.manifest) ?? [];
      let found = merge(
        st,
        targets.map((c) => {
          const branch: Found = parts.length
            ? find(
                st,
                parts.join("::"),
                st.roots.get(c.root)!,
                "",
                ns,
                seen,
                allowGlobs,
                accessFrom,
              )
            : st.failedFiles.has(c.root)
              ? broken(st, [c.root])
              : {
                  symbols: [st.units.get(c.root)!].filter(
                    (s) => s && accepts(s, ns),
                  ),
                  complete: true,
                };
          const unit = st.units.get(c.root);
          return unit
            ? conditional(st, branch, [unit], {
                ...loc,
                conditions:
                  c.root === loc.crate.root ? (loc.conditions ?? []) : [],
              })
            : branch;
        }),
      );
      const collision =
        ["std", "core", "alloc", "proc_macro", "test", "drop"].includes(name) ||
        /^[A-Z]/.test(name);
      const proven = edges.some(
        (candidate) =>
          candidate.manifest === edge.manifest &&
          candidate.conditions.every((c) =>
            implies(st, loc.conditions ?? [], c),
          ),
      );
      const unconditional = edges.some(
        (candidate) =>
          candidate.manifest === edge.manifest && !candidate.conditions.length,
      );
      if (
        !proven ||
        (!explicit && !absolutePath && loc.noImplicitPrelude) ||
        (collision &&
          !(
            explicit &&
            unconditional &&
            !["std", "core", "alloc", "proc_macro", "test"].includes(name)
          )) ||
        (!explicit && !loc.crate.edition)
      ) {
        const rest = withoutFailedFiles(found);
        found = {
          ...rest,
          complete: false,
          reason:
            !explicit && !absolutePath && loc.noImplicitPrelude
              ? "no-implicit-prelude-binding-unverified"
              : !loc.crate.edition && !explicit
                ? "edition-unverified"
                : collision
                  ? "dependency-namespace-collision-unverified"
                  : "dependency-presence-unverified",
        };
      }
      return found;
    }),
  );
  return st.libraryAudit &&
    st.libraryLookup &&
    edges.some((edge) => !edge.manifest)
    ? {
        ...found,
        reason: `Cargo dependency-edge-unverified; ${found.reason ?? ""}`,
      }
    : found;
}

/**
 * The innermost import whose own path is being expanded, when this lookup
 * resolves a written segment of it: one whose remaining path is at least the
 * caller's appended part. There the import is no candidate (inScope,
 * excludedHere), so the import and that length are part of the lookup's keys,
 * and its answer counts as depending on that expansion (exclusionFloor).
 */
const ownPathHere = (st: RustResolver, name: string) => {
  const own = st.ownPaths.at(-1);
  return own &&
    own.link === st.activeMacroImports.at(-1) &&
    name.replace(/^::/, "").split("::").length - 1 >= own.suffix
    ? own
    : undefined;
};

// A lookup often sees one condition twice, from the site and its module.
// Keep the same sorted, distinct strings for lookup and both memo keys.
function lookupConditions(conditions: string[]): string[] {
  if (conditions.length < 2) return conditions;
  if (conditions.length > 2) return [...new Set(conditions)].sort();
  const first = conditions[0]!;
  const second = conditions[1]!;
  if (first === second) return [first];
  return first < second ? conditions : [second, first];
}

export function find(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  ns: Namespace = "any",
  seen = new Set<string>(),
  allowGlobs = true,
  accessFrom: Place = loc,
  // A lexical `use` path head that may name an extern-prelude crate: globs
  // do not compete with that crate there (see useHeadHasOuterBinding).
  useHead = false,
): Found {
  if (loc.conditions?.length) {
    const conditions = lookupConditions(loc.conditions);
    if (conditions !== loc.conditions) loc = { ...loc, conditions };
  }
  if (st.failedFiles.has(loc.file)) return broken(st, [loc.file]);
  if (ns === "import")
    return merge(
      st,
      (["importType", "value", "macro"] as Namespace[]).map((n) =>
        find(st, raw, loc, scope, n, seen, allowGlobs, accessFrom, useHead),
      ),
    );
  const name = base(raw);
  if (name.startsWith("::") && loc.crate.edition === "2015")
    return find(
      st,
      "crate::" + name.slice(2),
      loc,
      scope,
      ns,
      seen,
      allowGlobs,
      accessFrom,
    );
  if (name === "_") return empty(st);
  const depth = st.ownPaths.length;
  const own = ownPathHere(st, name);
  const ownKey = own && [lookupText(st, own.link.id), own.suffix];
  if (own) st.exclusionFloor = Math.min(st.exclusionFloor, depth - 1);
  const baselineGuard = JSON.stringify([
    ownKey,
    macroIdentityKey(st),
    st.libraryLookup
      ? [
          st.libraryAttributeStart,
          st.libraryImportScope,
          st.libraryProbe,
          st.protectModuleImports,
          !!loc.libraryModuleMember,
          st.activeMacroImports.at(-1)?.id,
        ]
      : null,
    lookupText(st, loc.crate.root),
    lookupText(st, loc.file),
    lookupText(st, loc.scope),
    lookupText(st, scope),
    lookupText(st, name),
    ns,
    !!loc.noImplicitPrelude,
    allowGlobs,
    lookupText(st, accessFrom?.crate.root),
    lookupText(st, accessFrom?.scope),
    accessFrom?.viaGlobs?.map((via) =>
      lookupText(st, `${via.crate.root}|${via.scope}`),
    ),
    loc.conditions,
    // C-57: a module's files are filtered by their placement guards
    // against the access's own conditions, so they are part of the key
    // where that filter can read them.
    accessFrom?.conditions?.length &&
    st.accessSensitiveCrates.has(accessFrom.crate.root)
      ? lookupConditions(accessFrom.conditions)
      : undefined,
    useHead,
  ]);
  const guard = baselineGuard;
  const cacheKey =
    st.scopeMode === "baseline" ? guard : `${st.scopeMode}:${guard}`;
  const baseline = st.memo.get(baselineGuard);
  const cached =
    st.scopeMode === "baseline" || (baseline && canReuseBaseline(st, baseline))
      ? baseline
      : st.retryMemo.get(cacheKey);
  const cachedHeight = cached ? (st.lookupHeights.get(cached) ?? 0) : 0;
  if (cached && seen.size + cachedHeight <= lookupDepth) {
    st.deepestLookup = Math.max(st.deepestLookup, seen.size + cachedHeight);
    recordReads(st, scopeTraceOf(st, cached));
    return cached;
  }
  const outer = st.activeLookup;
  if (outer && outer.seen !== seen) outer.trace.valid = false;
  const traceLookup = st.lookupFactsFinal || st.earlyLookupEpoch;
  if (seen.has(guard)) {
    if (traceLookup) st.observedIncompleteGuards.add(cacheKey);
    outer?.trace.required.add(guard);
    st.cycleCuts++;
    return empty(st, !accessFrom ? false : true);
  }
  if (seen.size > lookupDepth) {
    st.deepestLookup = Math.max(st.deepestLookup, seen.size);
    if (outer) outer.trace.valid = false;
    st.cycleCuts++;
    return { ...empty(st, false), reason: "import-lookup-depth-unverified" };
  }
  const state = traceLookup
    ? JSON.stringify([
        guard,
        ns === "macro" ? st.activeMacroImports.at(-1)?.id : undefined,
        ownKey,
        parentIdentity(st, loc),
        lookupText(st, loc.local),
        lookupText(st, loc.symbol?.id),
        lookupText(st, loc.crate.manifest),
        loc.crate.edition,
        loc.crate.kind,
        lookupText(st, loc.crate.name),
        !!loc.uncertain,
        !!loc.directoryUnverified,
        accessFrom.conditions?.length
          ? lookupConditions(accessFrom.conditions)
          : undefined,
        st.helperBusy.size ? [...st.helperBusy].sort() : undefined,
      ])
    : undefined;
  const stateKey =
    state === undefined || st.scopeMode === "baseline"
      ? state
      : `${st.scopeMode}:${state}`;
  const baselineIncomplete =
    state === undefined
      ? undefined
      : memoGet(st.incompleteLookups, state, seen, st.importExpansions);
  const reused =
    st.scopeMode === "baseline" ||
    (baselineIncomplete && canReuseBaseline(st, baselineIncomplete.result))
      ? baselineIncomplete
      : stateKey === undefined
        ? undefined
        : memoGet(st.incompleteLookups, stateKey, seen, st.importExpansions);
  if (reused) {
    st.deepestLookup = Math.max(
      st.deepestLookup,
      seen.size + reused.trace.depth,
    );
    if (outer) absorbTrace(outer.trace, reused.trace, outer.expansion);
    if (reused.cut) st.cycleCuts++;
    recordReads(st, scopeTraceOf(st, reused.result));
    return { ...reused.result };
  }
  const revision = st.lookupRevision;
  const cutsBefore = st.cycleCuts;
  const next = new Set(seen).add(guard);
  const trace = state === undefined ? undefined : createLookupTrace();
  if (!trace && outer) outer.trace.valid = false;
  st.activeLookup = trace
    ? { trace, seen: next, expansion: undefined }
    : undefined;
  let result: Found;
  const outerChanges = st.scopeChanges;
  st.scopeChanges = 0;
  const outerReads = st.scopeReads;
  if (st.scopeAudit && st.lookupFactsFinal) st.scopeReads ??= st.rootScopeReads;
  const readStart = st.scopeReads?.length ?? 0;
  const outerDeepest = st.deepestLookup;
  st.deepestLookup = seen.size;
  const outerFloor = st.exclusionFloor;
  st.exclusionFloor = Infinity;
  let contextual: boolean;
  try {
    result = lookupPath(
      st,
      name,
      loc,
      scope,
      ns,
      next,
      allowGlobs,
      accessFrom,
      useHead,
    );
    const scopeTrace = capturedScopeTrace(st, readStart);
    if (scopeTrace) result = attachScopeTrace(st, result, scopeTrace);
  } finally {
    // An import left out for an expansion this lookup did not start makes
    // its answer that expansion's alone, unless its keys name it (ownKey).
    contextual = !own && st.exclusionFloor < depth;
    st.exclusionFloor = Math.min(outerFloor, st.exclusionFloor);
    st.scopeChanges |= outerChanges;
    st.scopeReads = outerReads;
    if (!outerReads) st.rootScopeReads.length = 0;
    st.activeLookup = outer;
  }
  const height = st.deepestLookup - seen.size;
  st.deepestLookup = Math.max(outerDeepest, st.deepestLookup);
  // Complete children and complete memo hits contribute to height without
  // adding a contextual trace. Carry that depth through contextual reuse.
  if (trace) trace.depth = Math.max(trace.depth, height);
  if (contextual) {
    if (outer) outer.trace.valid = false;
    return result;
  }
  // C-24: a cycle cut answers "nothing more here" for a lookup already on
  // the stack. A result that met such a cut at an ancestor is the answer
  // for this entry point only: memoised as context-free, whichever lookup
  // ran first would decide every later one (cfg-alternative sibling files
  // importing from a parent that globs them back). Such a result is reused
  // only under the same ancestor tests, like an incomplete one.
  const stackFree =
    st.cycleCuts === cutsBefore ||
    (st.lookupFactsFinal &&
      !!trace &&
      trace.valid &&
      [...trace.required].every((g) => g === guard));
  if (result.complete && !stackFree) {
    if (trace && stateKey !== undefined) {
      st.observedIncompleteGuards.add(cacheKey);
      trace.required.delete(guard);
      trace.excluded.add(guard);
      if (outer) absorbTrace(outer.trace, trace, outer.expansion);
      if (traceFits(trace) && revision === st.lookupRevision)
        memoSet(st.incompleteLookups, stateKey, { result, cut: true, trace });
    } else if (outer) outer.trace.valid = false;
  } else if (result.complete) {
    // A complete entry preempts a previous incomplete result or cycle cut,
    // including when another saved lookup depended on that answer.
    if (st.observedIncompleteGuards.has(cacheKey)) clearIncompleteLookups(st);
    st.lookupHeights.set(result, height);
    if (st.scopeMode === "baseline") st.memo.set(guard, result);
    else st.retryMemo.set(cacheKey, result);
  } else if (trace && stateKey !== undefined) {
    st.observedIncompleteGuards.add(cacheKey);
    // This guard is supplied by the lookup itself, and must be absent on
    // entry. Other observed guards still depend on the caller's stack.
    trace.required.delete(guard);
    trace.excluded.add(guard);
    if (outer) absorbTrace(outer.trace, trace, outer.expansion);
    if (traceFits(trace) && revision === st.lookupRevision)
      memoSet(st.incompleteLookups, stateKey, {
        result,
        cut: st.cycleCuts !== cutsBefore,
        trace,
      });
  }
  return result;
}

/**
 * Module-scope checkout declarations whose only doubt is that their cfg may
 * leave them out, when nothing else could bind the name there: no import or
 * glob in the scope (an import's library target is not visible in this
 * pass), no extern-prelude crate, std prelude entry or primitive type. Where the binding is absent
 * the name does not resolve (E0412, E0425, E0433), so wherever the code
 * builds the binding is there: every captured alternative is a target.
 */
export function absenceBreaksBuild(
  st: RustResolver,
  found: Found,
  dependency: Found,
  name: string,
  loc: Place,
  ns: Namespace,
): boolean {
  return (
    ns !== "macro" &&
    found.onlyDeclarations === `${loc.file}|${loc.local}` &&
    found.symbols.length > 0 &&
    !found.library &&
    !found.failedFiles?.length &&
    !found.opaqueAttributes?.length &&
    found.symbols.every((s) =>
      conditionsFor(st, s, loc.crate.root).every(wellFormedCfg),
    ) &&
    (found.reason ?? "")
      .split(/;\s*/)
      .every((r) => r === MAY_BE_ABSENT) &&
    dependency.complete &&
    !dependency.symbols.length &&
    !dependency.library &&
    !dependency.failedFiles?.length &&
    loc.crate.dependencyGraphKnown === true &&
    !loc.crate.deps.has(name) &&
    !sysroot.has(name) &&
    !primitiveTypes.has(name) &&
    !(["type", "value", "macro", "derive"] as const).some((n) =>
      (["2015", "2018", "2021", "2024"] as const).some(
        (edition) => !!preludePath(name, edition, n),
      ),
    ) &&
    ![...st.externCratesByFile.values()].some((links) =>
      links.some(
        (l) => str(data(l).alias) === name || base(l.targetName) === name,
      ),
    )
  );
}

/** Only `all`, `any`, `not`, names and `name = "value"`: rustc rejects other predicates (E0537). */
const wellFormedCfg = (c: string) => {
  const bare = c.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return (
    !bare.includes("?") &&
    /^[\w\s(),="]*$/.test(bare) &&
    [...bare.matchAll(/(\w+)\s*\(/g)].every((m) =>
      ["all", "any", "not"].includes(m[1]!),
    )
  );
};

const primitiveTypes = new Set(
  "bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f16 f32 f64 f128".split(
    " ",
  ),
);
