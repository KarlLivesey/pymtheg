// SPDX-License-Identifier: MIT
/** Use-path and path lookup, and type expansion. */
import type { GraphSymbol } from "../../types.js";
import { sysroot } from "./library.js";
import { splitArguments } from "./resolve-arguments.js";
import { implies } from "./resolve-attributes.js";
import {
  accepts,
  compact,
  data,
  identifiers,
  str,
  unique,
  withoutFailedFiles,
  withoutLifetimes,
} from "./resolve-common.js";
import { absenceBreaksBuild, dependencyLookup, find } from "./resolve-find.js";
import { inScope } from "./resolve-in-scope.js";
import { broken, ownerPlace, qualified } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { mayNameExternCrate } from "./resolve-macro-identity.js";
import { empty, merge } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import { textualMacro } from "./resolve-text-macros.js";
import type { Expansion, Found, Namespace, Place } from "./resolve-types.js";

export function findUsePath(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  namespace: Namespace,
  seen = new Set<string>(),
  allowGlobs = true,
  externCrate = false,
  selfBinding = false,
): Found {
  const at = st.activeMacroImports.at(-1);
  if (namespace === "import" && at)
    return merge(
      st,
      (["importType", "value", "macro"] as Namespace[]).map((ns) =>
        findUsePath(
          st,
          raw,
          loc,
          scope,
          ns,
          seen,
          allowGlobs,
          externCrate,
          selfBinding,
        ),
      ),
    );
  const lookup = (path: string) => {
    const previous = st.libraryImportScope;
    // During import resolution rustc also rejects a generated module that
    // competes with the extern prelude (E0659). Only this written use's
    // owning module gets the exception, including while following aliases.
    st.libraryImportScope =
      st.libraryLookup &&
      st.protectModuleImports &&
      at &&
      !data(at).glob &&
      !data(at).externCrate &&
      scope === loc.local &&
      !loc.opaqueAttributes?.length &&
      !itemPresence(st, at).length
        ? `${loc.crate.root}|${qualified(st, loc, scope)}`
        : undefined;
    try {
      return find(
        st,
        path,
        loc,
        scope,
        namespace,
        seen,
        allowGlobs,
        undefined,
        mayNameExternCrate(st, path, loc.crate) ||
          // A block's `use` head may be bound outside the block.
          (scope !== loc.local &&
            !/^(?:::|\$extern::|(?:crate|self|super)(?:::|$))/.test(path)),
      );
    } finally {
      st.libraryImportScope = previous;
    }
  };
  if (
    namespace === "macro" &&
    st.macroIdentityFlavor !== "attribute" &&
    !raw.includes("::") &&
    loc.crate.edition !== "2015"
  ) {
    // Modern unqualified macro imports may capture a textual macro already
    // in scope. Qualified imports and edition 2015 use path lookup only.
    const at = st.activeMacroImports.at(-1);
    if (at) {
      const textual = textualMacro(st, raw, at, loc, scope);
      if (textual?.complete && loc.crate.edition) return textual;
      if (textual)
        return {
          ...merge(st, [textual, lookup(raw)]),
          ...(loc.crate.edition
            ? {}
            : { complete: false, reason: "edition-unverified" }),
        };
    }
  }
  if (externCrate) return lookup("$extern::" + raw);
  const rooted = () =>
    lookup(
      /^(?:crate|self|super)(?:::|$)/.test(raw)
        ? raw
        : "crate::" + raw.replace(/^::/, ""),
    );
  if (loc.crate.edition === "2015") return rooted();
  if (loc.crate.edition)
    return lookup(
      selfBinding &&
        (loc.crate.deps.has(raw.split("::")[0]!) ||
          (st.libraryLookup && sysroot.has(raw)))
        ? "::" + raw
        : raw,
    );
  const a = rooted(),
    b = lookup(raw);
  if (
    a.complete &&
    b.complete &&
    a.symbols
      .map((s) => s.id)
      .sort()
      .join() ===
      b.symbols
        .map((s) => s.id)
        .sort()
        .join()
  )
    return a;
  const both = withoutFailedFiles(merge(st, [a, b]));
  return {
    ...both,
    symbols: unique([...a.symbols, ...b.symbols]),
    complete: false,
    reason: "edition-unverified",
  };
}

export function lookupPath(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
  ns: Namespace,
  seen: Set<string>,
  allowGlobs: boolean,
  accessFrom: Place,
  useHead: boolean,
): Found {
  const absolute = name.startsWith("::");
  const parts = name.replace(/^::/, "").split("::");
  let first = parts.shift()!;
  const forcedExtern = first === "$extern";
  if (forcedExtern) first = parts.shift() ?? "";
  let result: Found;
  let fallbackShadow = false;
  const conditionalTargets: GraphSymbol[] = [];
  const fallbackReasons: string[] = [];
  const fallbackAttributes: string[] = [];
  const fallbackImportNames: string[] = [];
  const fallbackLibraryScopes: string[] = [];
  if (forcedExtern)
    result = dependencyLookup(
      st,
      first,
      parts,
      loc,
      ns,
      seen,
      allowGlobs,
      accessFrom,
      true,
    );
  else if (!absolute && ["crate", "self", "super"].includes(first)) {
    let dest = first === "crate" ? st.roots.get(loc.crate.root)! : loc;
    if (first === "super") {
      if (!dest.parent) return empty(st, false);
      dest = dest.parent;
    }
    while (parts[0] === "super") {
      if (!dest.parent) return empty(st, false);
      dest = dest.parent;
      parts.shift();
    }
    if (parts[0] === "self") parts.shift();
    result = parts.length
      ? find(
          st,
          parts.join("::"),
          {
            ...dest,
            ...(st.libraryLookup ? { libraryModuleMember: true } : {}),
            conditions: [...(dest.conditions ?? []), ...(loc.conditions ?? [])],
          },
          dest.local,
          ns,
          seen,
          allowGlobs,
          accessFrom,
        )
      : st.failedFiles.has(dest.file)
        ? broken(st, [dest.file])
        : {
            symbols:
              dest.symbol && accepts(dest.symbol, ns) ? [dest.symbol] : [],
            complete: !!dest.symbol,
          };
  } else {
    let found: Found | null = null;
    if (!absolute) {
      let local = scope;
      while (true) {
        found = inScope(
          st,
          first,
          parts,
          loc,
          local,
          qualified(st, loc, local),
          ns,
          seen,
          allowGlobs,
          accessFrom,
          false,
          useHead,
        );
        if (
          found &&
          !found.complete &&
          !found.bound &&
          !found.failedFiles?.length &&
          local !== loc.local
        ) {
          conditionalTargets.push(...found.symbols);
          fallbackImportNames.push(...(found.possibleImportNames ?? []));
          fallbackAttributes.push(...(found.opaqueAttributes ?? []));
          if (found.libraryScopes)
            fallbackLibraryScopes.push(...found.libraryScopes);
          fallbackReasons.push(found.reason || "namespace-binding-unverified");
          fallbackShadow = true;
          found = null;
        }
        if (found || local === loc.local) break;
        if (!local.startsWith(loc.local) || !local) break;
        local = local.includes("::")
          ? local.slice(0, local.lastIndexOf("::"))
          : "";
      }
    }
    if (
      found?.bound ||
      found?.complete ||
      found?.failedFiles?.length ||
      (st.libraryLookup && found)
    )
      result = found;
    else {
      const dependencyResult = dependencyLookup(
        st,
        first,
        parts,
        loc,
        ns,
        seen,
        allowGlobs,
        accessFrom,
        false,
        absolute,
      );
      // An unproven lexical binding does not erase a captured dependency
      // alternative. Keep its bodies as hints, never upgrade the proof. A
      // failed dependency route is only possible here, not a proved cause.
      const { failedFiles: possibleFailures, ...possibleDependency } =
        dependencyResult;
      result = found
        ? merge(st, [
            found,
            {
              ...possibleDependency,
              ...(possibleFailures?.length
                ? {
                    complete: false,
                    reason: "failed-file-unseen-declarations",
                  }
                : {}),
            },
          ])
        : dependencyResult;
      if (
        found &&
        // A bare value name may be a local binding this lookup did not see.
        (parts.length > 0 || (ns !== "value" && ns !== "any")) &&
        absenceBreaksBuild(st, found, dependencyResult, first, loc, ns)
      ) {
        result = { ...found, complete: true };
        delete result.reason;
      }
    }
  }
  if (absolute && !loc.crate.edition) {
    const rooted = find(
      st,
      "crate::" + name.slice(2),
      loc,
      scope,
      ns,
      seen,
      allowGlobs,
      accessFrom,
    );
    const both = withoutFailedFiles(merge(st, [result, rooted]));
    result = {
      ...both,
      symbols: unique([...result.symbols, ...rooted.symbols]),
      complete: false,
      reason: "edition-unverified",
    };
  }
  if (fallbackShadow) {
    // A possible inner binding defeats an outer failure as a CAUSE too.
    // Retain every captured alternative, but the failed route is unproved.
    const { failedFiles: possibleOuterFailure, ...outer } = result;
    result = {
      ...outer,
      ...(fallbackLibraryScopes.length
        ? {
            libraryScopes: [
              ...new Set([
                ...fallbackLibraryScopes,
                ...(outer.libraryScopes ?? []),
              ]),
            ],
          }
        : {}),
      symbols: unique([...conditionalTargets, ...result.symbols]),
      possibleImportNames: [
        ...new Set([
          ...fallbackImportNames,
          ...(result.possibleImportNames ?? []),
        ]),
      ],
      opaqueAttributes: [
        ...new Set([...fallbackAttributes, ...(result.opaqueAttributes ?? [])]),
      ].sort(),
      complete: false,
      reason: [
        ...new Set(
          [
            ...fallbackReasons,
            possibleOuterFailure?.length
              ? "failed-file-unseen-declarations"
              : result.reason,
          ].filter(Boolean),
        ),
      ].join("; "),
    };
  }
  return result;
}

export function collectOpaqueCrateAliases(st: RustResolver) {
  for (const file of st.ctx.files) {
    const aliases = (data(file.result).opaqueCrateAliases ?? []) as string[];
    if (!aliases.length) continue;
    for (const loc of ownerPlace(st, file.path, "")) {
      const names =
        st.opaqueStandardRoots.get(loc.crate.root) ?? new Set<string>();
      for (const name of aliases) names.add(name);
      st.opaqueStandardRoots.set(loc.crate.root, names);
    }
  }
}

export function reachable(
  st: RustResolver,
  root: string,
  definite = false,
): Set<string> {
  const cacheKey = root + "|" + definite;
  const cached = st.reachableCache.get(cacheKey);
  if (cached) return cached;
  const result = new Set<string>(),
    pending = [root];
  while (pending.length) {
    const next = pending.pop()!;
    if (result.has(next)) continue;
    result.add(next);
    for (const edge of st.roots.get(next)?.crate.dependencies ?? [])
      if (!definite || edge.conditions.every((c) => implies(st, [], c)))
        for (const dep of st.packagesByManifest.get(edge.manifest) ?? [])
          pending.push(dep.root);
  }
  st.reachableCache.set(cacheKey, result);
  return result;
}

export function expandType(
  st: RustResolver,
  text: string,
  loc: Place,
  scope: string,
  seen = new Set<string>(),
  variables = new Set<string>(),
): Expansion {
  text = text.trim();
  if (variables.has(compact(text))) return { text, loc, scope, unknown: true };
  const ref = text.match(
    /^&\s*(?:'[_\p{ID_Start}][_\p{ID_Continue}]*\s*)?(mut\s+)?/u,
  );
  if (ref) {
    const inner = expandType(
      st,
      text.slice(ref[0].length),
      loc,
      scope,
      seen,
      variables,
    );
    return { ...inner, text: ref[0] + inner.text };
  }
  const target = find(st, text, loc, scope, "type");
  const aliases = target.symbols.filter((s) => s.kind === "type");
  // Unshadowed prelude Box is a known outer constructor. Expanding an alias
  // to Box<...> does not make its impl applicable to unrelated nominal types.
  if (
    !target.symbols.length &&
    target.complete &&
    (/^Box\s*</.test(text) ||
      (/^(?:::)?std::boxed::Box\s*</.test(text) &&
        !find(st, "std", loc, scope, "type").symbols.length &&
        !st.opaqueStandardRoots.get(loc.crate.root)?.has("std")))
  )
    return { text, loc, scope, unknown: false, externalShape: "Box" };
  if (!aliases.length)
    return {
      text,
      loc,
      scope,
      unknown:
        seen.size > 0 &&
        (!target.complete ||
          (!target.symbols.length &&
            !variables.has(text) &&
            !/^([ui](8|16|32|64|128|size)|f(32|64)|bool|char|str)$/.test(
              text,
            ))),
    };
  if (aliases.length !== 1 || target.symbols.length !== 1 || !target.complete)
    return { text, loc, scope, unknown: true };
  const a = aliases[0]!,
    rhs = str(data(a).aliasType),
    key = a.id;
  if (!rhs || seen.has(key) || seen.size > 32)
    return { text, loc, scope, unknown: true };
  const owners = ownerPlace(st, a.file, str(data(a).scope));
  if (owners.length !== 1) return { text, loc, scope, unknown: true };
  const params = ((data(a).generics ?? []) as string[]).filter(
    (g) => !g.startsWith("'"),
  );
  const noLife = withoutLifetimes(text),
    raw = noLife.includes("<") ? noLife.slice(noLife.indexOf("<")) : "";
  const args = raw ? splitArguments(st, raw) : [];
  if (!args || args.length !== params.length)
    return { text, loc, scope, unknown: true };
  const substitutions = new Map(params.map((p, i) => [p, args[i]!]));
  // Substituted nonprimitive names must not silently change namespace at the
  // alias declaration. Keep uncertainty when those scopes differ.
  const shifted =
    (loc.file !== a.file || scope !== str(data(a).scope)) &&
    args.some((x) =>
      identifiers(x).some(
        (t) => !/^([ui](8|16|32|64|128|size)|f(32|64)|bool|char|str)$/.test(t),
      ),
    );
  const expanded = rhs.replace(
    /[_\p{ID_Start}][_\p{ID_Continue}]*/gu,
    (t) => substitutions.get(t) ?? t,
  );
  if (
    data(a).aliasShape === "tuple_type" ||
    data(a).aliasShape === "array_type"
  )
    return {
      text: expanded,
      loc: owners[0]!,
      scope: str(data(a).scope),
      unknown: false,
      externalShape: str(data(a).aliasShape),
    };
  const next = expandType(
    st,
    expanded,
    owners[0]!,
    str(data(a).scope),
    new Set([...seen, key]),
    variables,
  );
  return { ...next, unknown: next.unknown || shifted };
}
