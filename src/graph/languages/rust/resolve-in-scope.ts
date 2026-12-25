// SPDX-License-Identifier: MIT
/** The names visible in one scope. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { exportNamespace, permitsNamespace, sysroot } from "./library.js";
import { parentIdentity } from "./resolve-attributes.js";
import { children, conditional, present } from "./resolve-children.js";
import {
  accepts,
  acceptsAt,
  data,
  str,
  withoutFailedFiles,
} from "./resolve-common.js";
import { requireShorterSuffix, requireSuffix } from "./lookup-memo.js";
import {
  key,
  modulePlacesIn,
  placementOf,
  qualified,
} from "./resolve-layout.js";
import { possible } from "./resolve-lazy.js";
import { findUsePath } from "./resolve-lookup-path.js";
import {
  globsMayReachFailedFile,
  lookupExportNamespace,
  macroGlobHasOuterBinding,
  macroIdentityAccepts,
  macroIdentityKey,
  macroIdentityPermits,
  useHeadHasOuterBinding,
} from "./resolve-macro-identity.js";
import { conditionsFor } from "./resolve-places.js";
import { scopeOpaque } from "./resolve-scope-effects.js";
import {
  clearIncompleteLookups,
  empty,
  globAccessors,
  lookupText,
  lookupWithReads,
  merge,
  opaqueLibraryBinding,
  recordReads,
  scopeTraceOf,
  visibleThroughGlobs,
} from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Namespace, Place } from "./resolve-types.js";

/**
 * Whether `l` is left out of a lookup's candidates: an import is never
 * resolved through itself (rustc resolves a use path without its own
 * binding), so while its own path is expanded (the innermost of `ownPaths`
 * and of `activeMacroImports`) it is no candidate for a written segment of
 * that path: one whose remaining path (`rest`) is at least the caller's
 * appended part. The caller's part may follow it again. A lookup that could
 * meet this is keyed by it (resolve-find.ts, `ownPathHere`); an answer
 * that met it for an import its lookup did not start is not kept.
 */
export function excludedHere(
  st: RustResolver,
  l: GraphLink,
  rest: number,
): boolean {
  const own = st.ownPaths.at(-1);
  if (
    !own ||
    own.link !== l ||
    st.activeMacroImports.at(-1) !== l ||
    rest < own.suffix
  )
    return false;
  st.exclusionFloor = Math.min(st.exclusionFloor, st.ownPaths.length - 1);
  return true;
}

export function inScope(
  st: RustResolver,
  name: string,
  rest: string[],
  loc: Place,
  local: string,
  q: string,
  ns: Namespace,
  seen: Set<string>,
  allowGlobs: boolean,
  accessFrom?: Place,
  fallbackOnly = false,
  useHead = false,
): Found | null {
  const headNs: Namespace = rest.length ? "type" : ns;
  const uses = st.importsByScope.get(`${loc.file}|${local}`);
  const scopeKey = `${loc.crate.root}|${q}`;
  // A macro path is resolved during expansion, where rustc rejects a
  // macro-expanded binding that competes with one found otherwise (E0659,
  // E0428, E0255). The scope's macros cannot change what this lexical walk
  // finds, and an absent name is then the prelude's or the extern prelude's.
  const expansionTime =
    st.expansionLookup &&
    !st.macroIdentityFlavor &&
    ns === "macro" &&
    !loc.libraryModuleMember;
  const opaqueLibraryScope =
    st.libraryLookup &&
    !st.libraryProbe &&
    !expansionTime &&
    st.libraryImportScope !== scopeKey &&
    scopeOpaque(st, scopeKey, name, true, !uses?.globs.length);
  if (opaqueLibraryScope && (!st.protectModuleImports || local !== loc.local))
    return opaqueLibraryBinding(st, scopeKey);

  const declared = fallbackOnly
    ? []
    : (
        st.table.get(
          key(st, loc.crate.root, [q, name].filter(Boolean).join("::")),
        ) ?? []
      ).filter(
        (s) =>
          acceptsAt(
            s,
            headNs,
            name,
            loc.crate.root,
            (accessFrom ?? loc).crate.root,
          ) &&
          macroIdentityAccepts(st, s, headNs) &&
          possible(st, [
            ...(loc.conditions ?? []),
            ...conditionsFor(st, s, loc.crate.root),
            ...(s.file === loc.file ? [] : placementOf(st, s.file)),
          ]) &&
          (!accessFrom ||
            visibleThroughGlobs(st, str(data(s).visibility), loc, accessFrom)),
      );
  // First-segment presence is independent of member-lookup completeness.
  // A present local/explicit binding shadows globs even when its member is
  // unresolved (for example, A::default or an unexpanded imported item).
  const importHeads = new Map<string, { found: Found; cycleFree: boolean }>();
  // An external import's namespace is not visible in the snapshot. A path
  // to its export is still usable if lookup has no competing binding in
  // that namespace. A whole-crate alias proves the type namespace itself.
  function libraryNamespaceCompetes(): boolean {
    if (loc.crate.deps.has(name) || sysroot.has(name)) return true;
    let outer = local;
    for (;;) {
      const outerUses = st.importsByScope.get(`${loc.file}|${outer}`);
      const mayApply = (item: GraphLink | GraphSymbol) =>
        possible(st, [
          ...(loc.conditions ?? []),
          ...conditionsFor(st, item, loc.crate.root),
        ]);
      if (outerUses?.globs.some(mayApply)) return true;
      if (outer !== local) {
        const q = qualified(st, loc, outer);
        if (
          scopeOpaque(st, `${loc.crate.root}|${q}`, name, true, true) ||
          outerUses?.explicit.get(name)?.some(mayApply) ||
          st.table
            .get(key(st, loc.crate.root, [q, name].filter(Boolean).join("::")))
            ?.some(
              (symbol) =>
                acceptsAt(
                  symbol,
                  headNs,
                  name,
                  loc.crate.root,
                  (accessFrom ?? loc).crate.root,
                ) && mayApply(symbol),
            )
        )
          return true;
      }
      if (!outer || outer === loc.local) return false;
      outer = outer.includes("::")
        ? outer.slice(0, outer.lastIndexOf("::"))
        : "";
    }
  }
  const withFallback = (
    found: Found,
    bindings: (GraphSymbol | GraphLink)[],
  ): Found => {
    const declarationsOnly =
      bindings.length > 0 &&
      bindings.every((binding) => !("targetName" in binding));
    if (!rest.length && bindings.some((binding) => "targetName" in binding))
      found = {
        ...found,
        possibleImportNames: [
          ...new Set([...(found.possibleImportNames ?? []), name]),
        ],
      };
    if (found.library) {
      const unknownNamespace = bindings.some((binding) => {
        if (!("targetName" in binding)) return false;
        const head = rest.length ? resolveUse(binding, [], headNs) : found;
        return (
          !head.complete ||
          !head.library ||
          (head.library.parts.length > 0 &&
            !lookupExportNamespace(st, head.library))
        );
      });
      if (st.libraryProbe) return { ...found, bound: true };
      if (unknownNamespace && libraryNamespaceCompetes())
        return { ...empty(st, false), reason: "competing-library-import" };
      return {
        ...conditional(st, found, bindings, loc),
        bound: present(st, bindings, loc),
      };
    }
    // Declaration bindings are already namespace-filtered. An explicit use
    // needs independent proof about its first segment, not its members or
    // an unknown external namespace. Unknown is not a binding in every ns.
    bindings = bindings.filter((binding) => {
      if (!("targetName" in binding)) return accepts(binding, headNs);
      const baseProofKey = JSON.stringify([
        st.libraryLookup,
        st.libraryLookup && st.libraryProbe,
        st.libraryLookup && !st.protectModuleImports,
        macroIdentityKey(st),
        parentIdentity(st, loc),
        lookupText(st, loc.symbol?.id),
        lookupText(st, binding.id),
        lookupText(st, loc.crate.root),
        lookupText(st, loc.crate.manifest),
        lookupText(st, loc.crate.name),
        loc.crate.kind,
        lookupText(st, loc.file),
        lookupText(st, loc.local),
        lookupText(st, loc.scope),
        headNs,
        !!loc.noImplicitPrelude,
        allowGlobs,
        [
          ...new Set([
            ...(loc.conditions ?? []),
            ...conditionsFor(st, binding, loc.crate.root),
          ]),
        ].sort(),
      ]);
      const proofKey =
        st.scopeMode === "baseline"
          ? baseProofKey
          : `${st.scopeMode}:${baseProofKey}`;
      const cached = st.unprovedImports.get(proofKey);
      const baseline = st.unprovedImports.get(baseProofKey);
      const shared =
        baseline === null ||
        (st.scopeMode !== "baseline" &&
          typeof baseline === "number" &&
          !(baseline & st.modeBit[st.scopeMode]));
      if (cached !== undefined || shared) {
        recordReads(st, cached ?? baseline ?? undefined);
        return false;
      }
      const reused = importHeads.get(binding.id);
      const before = st.cycleCuts;
      const head =
        reused?.found ??
        lookupWithReads(st, () => resolveUse(binding, [], headNs));
      if (reused) recordReads(st, scopeTraceOf(st, head));
      const proven =
        head.complete &&
        (head.library || head.symbols.some((s) => accepts(s, headNs)));
      if (!proven && (reused ? reused.cycleFree : st.cycleCuts === before)) {
        st.unprovedImports.set(proofKey, scopeTraceOf(st, head) ?? null);
        if (st.observedImportProofs.has(proofKey)) clearIncompleteLookups(st);
      } else if (st.activeLookup) st.observedImportProofs.add(proofKey);
      return proven;
    });
    found = conditional(st, found, bindings, loc);
    const bound = present(st, bindings, loc);
    if (bound || found.complete || found.failedFiles?.length)
      return { ...found, bound };
    const supplier = inScope(
      st,
      name,
      rest,
      loc,
      local,
      q,
      ns,
      seen,
      allowGlobs,
      accessFrom,
      true,
      useHead,
    );
    // Only checkout declarations bind the name here and nothing else in the
    // scope could: where they are absent the lookup leaves the scope.
    if (!supplier && declarationsOnly)
      return {
        ...merge(st, [found, empty(st)]),
        bound: false,
        onlyDeclarations: `${loc.file}|${local}`,
      };
    const fallback = supplier ?? empty(st);
    // This route is only possible while the primary namespace is unproved.
    // Its failed module cannot establish which binding the name actually uses.
    const { failedFiles: possibleFiles, ...possibleFallback } = fallback;
    return {
      ...merge(st, [
        found,
        possibleFiles?.length
          ? {
              ...possibleFallback,
              complete: false,
              reason: "failed-file-unseen-declarations",
            }
          : possibleFallback,
      ]),
      bound: false,
    };
  };
  const explicit = (
    fallbackOnly ? [] : (uses?.explicit.get(name) ?? [])
  ).filter(
    (l) =>
      !excludedHere(st, l, rest.length) &&
      (!st.libraryLookup || !st.activeMacroImports.includes(l)) &&
      possible(st, [
        ...(loc.conditions ?? []),
        ...((data(l).conditions ?? []) as string[]),
      ]) &&
      (!accessFrom ||
        visibleThroughGlobs(st, str(data(l).visibility), loc, accessFrom)),
  );
  if (opaqueLibraryScope) {
    // A generated item in this module cannot replace a present explicit
    // import in the same namespace. A different namespace, a glob, or an
    // expansion one block closer to the reference has no such protection.
    if (
      declared.length ||
      loc.opaqueAttributes?.length ||
      !present(st, explicit, loc)
    )
      return opaqueLibraryBinding(st, scopeKey);
    const heads = explicit.map((link) => resolveUse(link, [], headNs));
    if (
      !heads.every((head) => {
        if (!head.complete || !head.library || head.symbols.length)
          return false;
        if (!head.library.parts.length)
          return headNs === "type" || headNs === "importType";
        const exported = exportNamespace(head.library);
        return (
          exported !== undefined &&
          exported !== "multiple" &&
          permitsNamespace(exported, headNs)
        );
      })
    )
      return opaqueLibraryBinding(st, scopeKey);
    return withFallback(
      merge(
        st,
        rest.length
          ? explicit.map((link) => resolveUse(link, rest, ns))
          : heads,
      ),
      explicit,
    );
  }
  function resolveUse(
    l: GraphLink,
    suffix: string[],
    namespace: Namespace,
  ): Found {
    // A cyclic import can prepend its own path indefinitely, defeating an
    // exact-path guard (quote::quote -> quote::quote::quote -> ...). Only
    // stop expansion: repeated reexports with a shrinking suffix are valid.
    const expansionKey = JSON.stringify([
      lookupText(st, l.id),
      namespace,
      lookupText(st, loc.crate.root),
      lookupText(st, loc.file),
      allowGlobs,
    ]);
    const suffixes = st.importExpansions.get(expansionKey) ?? [];
    if (suffixes.some((length) => suffix.length > length)) {
      if (st.activeLookup)
        requireShorterSuffix(
          st.activeLookup.trace,
          expansionKey,
          suffix.length,
        );
      st.cycleCuts++;
      return { ...empty(st, false), reason: "import-cycle-unverified" };
    }
    const lookup = st.activeLookup;
    const previousExpansion = lookup?.expansion;
    if (lookup) {
      requireSuffix(lookup.trace, expansionKey, suffix.length);
      lookup.expansion = { key: expansionKey, length: suffix.length };
    }
    suffixes.push(suffix.length);
    st.importExpansions.set(expansionKey, suffixes);
    try {
      st.activeMacroImports.push(l);
      st.ownPaths.push({ link: l, suffix: suffix.length });
      const resolved = findUsePath(
        st,
        [l.targetName, ...suffix].join("::"),
        {
          ...loc,
          ...(st.libraryLookup ? { libraryModuleMember: false } : {}),
          conditions: [
            ...(loc.conditions ?? []),
            ...conditionsFor(st, l, loc.crate.root),
          ],
        },
        str(data(l).scope),
        namespace,
        seen,
        allowGlobs,
        !!data(l).externCrate,
        !l.targetName.includes("::") && data(l).alias === l.targetName,
      );
      return resolved.library
        ? {
            ...resolved,
            library: {
              ...resolved.library,
              imported: true,
              ...(!suffix.length ? { namedImport: true } : {}),
            },
          }
        : resolved;
    } finally {
      if (lookup) lookup.expansion = previousExpansion;
      st.ownPaths.pop();
      st.activeMacroImports.pop();
      suffixes.pop();
      if (!suffixes.length) st.importExpansions.delete(expansionKey);
      if (!st.importExpansions.size) st.importExpansions = new Map();
    }
  }

  const imported = (l: GraphLink): Found => {
    const before = st.cycleCuts;
    const found = rest.length
      ? resolveUse(l, rest, ns)
      : lookupWithReads(st, () => resolveUse(l, rest, ns));
    // With no remaining member path this IS the head-namespace lookup.
    // Reuse its exact result, including uncertainty, rather than recursively
    // repeating incomplete reexport chains while proving the same binding.
    if (!rest.length && st.cycleCuts === before)
      importHeads.set(l.id, { found, cycleFree: true });
    return found;
  };
  if (declared.length) {
    const direct = merge(
      st,
      declared.map((s) =>
        children(
          st,
          s,
          rest,
          ns,
          seen,
          allowGlobs,
          modulePlacesIn(st, s, loc.crate.root),
          accessFrom,
        ),
      ),
    );
    if (present(st, declared, loc) || !explicit.length)
      return withFallback(conditional(st, direct, declared, loc), declared);
    // Conditional declarations and explicit imports are one binding family.
    // Do not discard import alternatives merely because a local item exists.
    const alternatives = merge(st, explicit.map(imported));
    return withFallback(
      conditional(
        st,
        merge(st, [direct, alternatives]),
        [...declared, ...explicit],
        loc,
      ),
      [...declared, ...explicit],
    );
  }
  if (explicit.length) {
    const result = merge(st, explicit.map(imported));
    // A type-only import does not mask a value of the same name.
    if (result.symbols.length || result.library || !result.complete)
      return withFallback(conditional(st, result, explicit, loc), explicit);
    // Fall through namespaces only when the import is KNOWN to bind a
    // different namespace. An uncaptured external import could bind this one.
    const all = merge(
      st,
      explicit.map((l) => resolveUse(l, [], "any")),
    );
    // An explicit whole-crate alias proves the first segment of a qualified
    // path even when the suffix was absent from this namespace. A macro
    // import through `extern crate` also tries type and value lookup.
    if (
      st.libraryLookup &&
      rest.length &&
      all.complete &&
      all.library &&
      !all.library.parts.length
    )
      return withFallback(result, explicit);
    const otherLibraryNamespace =
      st.macroIdentityFlavor &&
      all.library &&
      !macroIdentityPermits(st, all.library, headNs);
    if (!all.complete || (!all.symbols.length && !otherLibraryNamespace))
      return withFallback(
        {
          ...empty(st, false),
          reason: "namespace-binding-unverified",
        },
        explicit,
      );
  }
  // Intact local declarations and explicit imports win. A hidden declaration
  // can shadow a glob or an enclosing name, including through a reexport.
  const scopeFailures =
    local === loc.local
      ? (st.failedByScope.get(`${loc.crate.root}|${q}`) ?? [])
      : [];
  // A `use` path head that names a dependency crate is resolved during
  // import resolution, where a macro-expanded binding of the same name in
  // this scope is ambiguous with the crate (E0659).
  const shadowed =
    scopeFailures.length > 0 ||
    (ns !== "macro" &&
      !(useHead && useHeadHasOuterBinding(st, name, headNs, loc, seen)) &&
      (!st.macroIdentityProbe ||
        !st.macroIdentityFlavor ||
        st.hardOpaqueScopes.has(scopeKey)) &&
      (!st.libraryLookup ||
        (!st.libraryProbe && st.libraryImportScope !== scopeKey)) &&
      scopeOpaque(st, scopeKey, name, false, !uses?.globs.length));
  const globs = allowGlobs
    ? (uses?.globs ?? []).filter(
        (l) =>
          !accessFrom ||
          visibleThroughGlobs(st, str(data(l).visibility), loc, accessFrom),
      )
    : [];
  if (
    globs.length &&
    !macroGlobHasOuterBinding(st, name, rest, loc, seen, accessFrom ?? loc) &&
    !(
      useHead &&
      (useHeadHasOuterBinding(st, name, headNs, loc, seen) ||
        blockHeadHasOuterBinding(st, name, headNs, loc, local, seen)) &&
      !globsMayReachFailedFile(st, loc.crate)
    )
  ) {
    // A failed glob has unknown exports. It is never evidence that this
    // particular name traverses the failed file (the prelude may supply it).
    const throughGlob = (found: Found): Found => {
      if (!found.failedFiles?.length) return found;
      const rest = withoutFailedFiles(found);
      return {
        ...rest,
        complete: false,
        reason: "failed-file-unseen-declarations",
      };
    };
    const suppliers: GraphLink[] = [];
    // C-24: a glob imports only what its own module can see (a private
    // `use` in the target module is not glob-imported into the parent), and
    // the name it imports is no more visible than the item, so an item
    // behind it must be visible from here and from every accessor on the
    // way (rustc takes the more restricted of the glob and the item). The
    // accessor's cfg conditions still apply.
    const globAccess: Place = accessFrom
      ? {
          ...loc,
          conditions: accessFrom.conditions ?? [],
          viaGlobs: globAccessors(st, loc, accessFrom),
        }
      : loc;
    const perGlob = globs.map((l) => {
      // An incompatible import cannot supply this name or make it uncertain.
      // Use the same lookup and import conditions that resolveUse combines.
      if (
        !possible(st, [
          ...(loc.conditions ?? []),
          ...conditionsFor(st, l, loc.crate.root),
        ])
      )
        return empty(st);
      const imported = throughGlob(
        resolveUse(
          { ...l, targetName: l.targetName.replace(/::\*$/, "") },
          [],
          "type",
        ),
      );
      if (!imported.symbols.length)
        return imported.reason ? imported : empty(st, false);
      const found = merge(
        st,
        imported.symbols.map((s) =>
          children(
            st,
            s,
            [name, ...rest],
            ns,
            seen,
            true,
            modulePlacesIn(st, s, loc.crate.root, true),
            globAccess,
            true,
          ),
        ),
      );
      if (found.symbols.length) suppliers.push(l);
      // A glob never supplies a definite outside binding. A captured
      // module with no competing export can still clear a prelude name.
      if (found.library) return empty(st, false);
      return {
        ...found,
        complete: imported.complete && found.complete,
      };
    });
    // C-24: two globs that supply different items for one name make every
    // use of it an ambiguity error (E0659). So when one glob supplies a
    // proven binding, another glob's only doubt, an opaque macro that could
    // generate the name, cannot change the answer in compiling code. An
    // unreadable file is never ruled out this way.
    const opaqueOnly = (found: Found) =>
      !found.complete &&
      !found.symbols.length &&
      !found.library &&
      !found.failedFiles?.length &&
      !!found.reason &&
      found.reason
        .split(/;\s*/)
        .every((reason) => reason === "opaque-item-may-shadow-name");
    let result = merge(
      st,
      perGlob.some((found) => found.complete && found.symbols.length)
        ? perGlob.map((found) => (opaqueOnly(found) ? empty(st) : found))
        : perGlob,
    );
    result = conditional(st, result, suppliers, loc);
    if (st.libraryProbe && !result.symbols.length && !scopeFailures.length)
      return null;
    if (st.libraryLookup && !result.complete && !result.reason)
      result = { ...result, reason: "glob-import-unverified" };
    if (result.symbols.length || !result.complete)
      return shadowed && !result.failedFiles?.length
        ? {
            ...result,
            complete: false,
            reason: scopeFailures.length
              ? "failed-file-unseen-declarations"
              : "opaque-item-may-shadow-name",
          }
        : result;
  }
  if (scopeFailures.length)
    return {
      symbols: [],
      complete: false,
      reason: "failed-file-unseen-declarations",
    };
  return shadowed
    ? { symbols: [], complete: false, reason: "opaque-item-may-shadow-name" }
    : null;
}

/**
 * The head of a `use` path in a block, bound in an enclosing scope. A glob
 * in the block cannot supply it there: rustc rejects a glob-imported name
 * that competes with an outer one during import resolution (E0659, glob vs
 * outer), so `use Enum::*;` in a function finds the module's `Enum`.
 */
function blockHeadHasOuterBinding(
  st: RustResolver,
  name: string,
  headNs: Namespace,
  loc: Place,
  local: string,
  seen: Set<string>,
): boolean {
  if (local === loc.local || !local.startsWith(loc.local)) return false;
  const outer = local.includes("::")
    ? local.slice(0, local.lastIndexOf("::"))
    : "";
  if (!outer.startsWith(loc.local)) return false;
  const found = findUsePath(st, name, loc, outer, headNs, new Set(seen));
  return (
    found.complete && !found.failedFiles?.length && found.symbols.length > 0
  );
}
