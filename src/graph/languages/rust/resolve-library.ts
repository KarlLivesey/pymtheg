// SPDX-License-Identifier: MIT
/** Library targets for names that resolve outside the checkout. */
import type { GraphLink, LibraryEvidence, LibraryTarget } from "../../types.js";
import { crateSource } from "./dependency-source.js";
import {
  cargoCrateReplaced,
  exportNamespace,
  importExportNamespace,
  type LibraryPath,
  librarySymbol,
  preludePath,
  sharedCorePrelude,
  valuePathKind,
} from "./library.js";
import { compilerFloor } from "./core-methods.js";
import {
  preludeTraitKeys,
  standardHome,
  standardOwnerTraits,
  standardTraitsNamed,
} from "./library-std.js";
import { FIRST_PIECE_ONLY, standardFormatName } from "./macro-rules-tokens.js";
import { compact, data, str } from "./resolve-common.js";
import { corePreludeUnavailable, find } from "./resolve-find.js";
import { libraryOpaque, qualified, sitePlaces } from "./resolve-layout.js";
import { possible } from "./resolve-lazy.js";
import { findUsePath } from "./resolve-lookup-path.js";
import { forwardShadow, rebound, siteLoc } from "./resolve-macro-safety.js";
import {
  macroUseDerive,
  macroUseProcMacro,
  standardUnsafe,
} from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import { traitRisk } from "./resolve-trait-risk.js";
import { stdTraitItems } from "./std-table.js";
import { textualMacro } from "./resolve-text-macros.js";
import type { Data, Found, Place } from "./resolve-types.js";

/**
 * Calls read from a macro invocation's argument tokens count only when the
 * invocation provably evaluates them as expressions at the call site: a
 * standard format macro, or a workspace macro that forwards its whole input
 * into one. Names its expansion binds around them must not be the head.
 */
export function argumentsProven(
  st: RustResolver,
  l: GraphLink,
  d: Data,
  loc: Place,
): boolean {
  const starts = (d.macroArguments ?? []) as number[],
    names = (d.macroArgumentNames ?? []) as string[];
  const site = st.macroSites.get(`${l.file}|${starts[0]}`);
  if (!site || !names.length || names.length !== starts.length) return false;
  const scope = str(d.scope),
    at = siteLoc(st, site, loc),
    shadow = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    const here =
      i === 0
        ? site
        : { ...site, range: { start: starts[i]!, end: starts[i]! } };
    if (FIRST_PIECE_ONLY.has(standardFormatName(name) ?? "")) {
      if (standardUnsafe(st, { name, scope, start: starts[i]! }, l.file, at))
        return false;
      continue;
    }
    if (i > 0 && !standardFormatName(name)) return false;
    const inner = forwardShadow(st, name, here, at, scope);
    if (!inner) return false;
    for (const x of inner) shadow.add(x);
  }
  // A standard macro nested in the arguments is looked up inside the
  // expansion too: a `use` there may rebind it.
  if (names.slice(1).some((n) => rebound(st, n, shadow))) return false;
  const head = compact(l.targetName)
    .replace(/^::/, "")
    .split(d.method ? /[.([?]/ : /::/)[0]!;
  return !shadow.has("*") && !shadow.has(head);
}

export function libraryAt(
  st: RustResolver,
  l: GraphLink,
  d: Data,
  loc: Place,
  scope: string,
): LibraryTarget | undefined {
  const flavor = str(d.libraryMacroFlavor);
  const explicitTrait = str(d.libraryTrait);
  const member = str(d.libraryTraitMember);
  const written =
    explicitTrait ||
    str(d.libraryPath) ||
    (l.kind === "calls"
      ? withoutTurbofish(compact(l.targetName))
      : compact(l.targetName));
  const parts = written.replace(/^::/, "").split("::");
  const bare = parts.length === 1 && !written.startsWith("::");
  const head = parts[0]!;
  if (
    !loc.crate.edition ||
    (!st.libraryProbe && (loc.uncertain || loc.directoryUnverified)) ||
    !parts.every((p) => /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(p)) ||
    head === "Self" ||
    (!st.libraryProbe && d.macroArguments && !argumentsProven(st, l, d, loc))
  )
    return refuseLibrary(st, "site or placement unverified");
  const namespace =
    l.kind === "macros"
      ? "macro"
      : explicitTrait ||
          l.kind === "implements" ||
          l.kind === "types" ||
          d.structPattern
        ? "type"
        : "value";
  const preludeNamespace = flavor === "derive" ? "derive" : namespace;
  const headNamespace = parts.length > 1 ? "type" : preludeNamespace;
  const builtin = preludePath(head, loc.crate.edition, headNamespace);
  // A bang macro can be supplied by textual scope. A derive or attribute
  // has no such binding on stable Rust. The outer `derive` must itself be
  // the built-in attribute rather than an imported proc macro.
  if (!st.libraryProbe && namespace === "macro" && bare) {
    if (
      flavor === "derive" || flavor === "attribute"
        ? macroUseProcMacro(st, loc.crate.root, head)
        : macroUseDerive(st, loc.crate.root, head)
    )
      return refuseLibrary(st, "macro-use-exports-unverified");
    if (!flavor && textualMacro(st, head, l, loc, scope))
      return refuseLibrary(st, "competing macro import");
  }
  if (
    !st.libraryProbe &&
    flavor === "derive" &&
    macroUseProcMacro(st, loc.crate.root, "derive")
  )
    return refuseLibrary(st, "macro-use-exports-unverified");

  st.libraryLookup = true;
  st.libraryAttributeStart =
    typeof d.libraryAttributeStart === "number"
      ? d.libraryAttributeStart
      : undefined;
  // A macro path resolves at expansion time (see inScope). The prelude
  // binds `derive` and any bare name `builtin` names.
  const expansion = (prelude: string | undefined, lookup: () => Found) => {
    st.expansionLookup = true;
    st.expansionPrelude = prelude;
    try {
      return lookup();
    } finally {
      st.expansionLookup = false;
      st.expansionPrelude = undefined;
    }
  };
  try {
    if (!st.libraryProbe && flavor === "derive") {
      const derive = expansion("derive", () =>
        find(st, "derive", loc, scope, "macro"),
      );
      if (!derive.complete || derive.library || derive.symbols.length)
        return refuseLibrary(
          st,
          derive.reason || "competing derive import",
          derive.libraryScopes,
        );
    }
    let result: Found;
    if (l.kind === "imports") {
      st.activeMacroImports.push(l);
      try {
        result = findUsePath(
          st,
          written,
          loc,
          scope,
          "import",
          new Set(),
          true,
          !!d.externCrate,
          bare && d.alias === written,
        );
      } finally {
        st.activeMacroImports.pop();
      }
    } else if (namespace === "macro") {
      result = expansion(bare && builtin ? head : undefined, () =>
        find(st, written, loc, scope, namespace),
      );
    } else {
      result = find(st, written, loc, scope, namespace);
    }
    if (!result.complete || result.symbols.length || result.failedFiles?.length)
      return refuseLibrary(
        st,
        result.reason || "unverified path",
        result.libraryScopes,
      );
    let path = result.library;
    let prelude = false;
    if (
      !path &&
      l.kind !== "imports" &&
      flavor !== "attribute" &&
      builtin &&
      !written.startsWith("::")
    ) {
      if (!st.libraryProbe && loc.noImplicitPrelude)
        return refuseLibrary(st, "no-implicit-prelude-binding-unverified");
      if (!st.libraryProbe && corePreludeUnavailable(st, loc))
        return refuseLibrary(st, "core-prelude-availability-unverified");
      const root = data(st.units.get(loc.crate.root) ?? {});
      const mayApply = (cs: string[]) =>
        possible(st, [...(loc.conditions ?? []), ...cs]);
      const mayUseCore =
        !st.libraryProbe &&
        ((root.noStdConditions ?? []) as string[][]).some(mayApply);
      const implicit: LibraryPath = {
        unit: { ecosystem: "rust-std", unit: mayUseCore ? "core" : "std" },
        parts: [...builtin, ...parts.slice(1)],
      };
      if (mayUseCore) {
        if (st.scopeMode === "assumed")
          return refuseLibrary(st, "opaque-item-may-shadow-name");
        if (!sharedCorePrelude(head, headNamespace))
          return refuseLibrary(st, "shared-core-prelude-binding-unavailable");
        // For a longer path only the listed enum variants prove a shared
        // declaration. A known prelude head does not prove its members.
        if (
          !bare &&
          (namespace !== "value" || valuePathKind(implicit) !== "variant")
        )
          return refuseLibrary(st, "associated-owner-unverified");
      }
      const binding = !bare ? find(st, head, loc, scope, "type") : result;
      if (
        !binding.complete ||
        binding.bound ||
        binding.symbols.length ||
        binding.library ||
        binding.possibleImportNames?.length
      )
        return refuseLibrary(
          st,
          binding.reason || "competing prelude import",
          binding.libraryScopes,
        );
      path = implicit;
      prelude = true;
    }
    if (!path)
      return refuseLibrary(
        st,
        result.reason || "no proven library binding",
        result.libraryScopes,
      );
    // An explicit import may bind several namespaces. When the chosen
    // namespace has its own implicit name, the import alone cannot prove
    // which spelling a bare use selected (e.g. a function called `vec`).
    if (
      !st.libraryProbe &&
      !prelude &&
      path.imported &&
      builtin &&
      !loc.noImplicitPrelude &&
      (path.unit.ecosystem !== "rust-std" ||
        path.parts.slice(0, builtin.length).join("::") !== builtin.join("::"))
    )
      return refuseLibrary(st, "competing prelude import");
    if (!path.parts.length)
      return l.kind === "imports"
        ? { ...path.unit, evidence: "import-path" }
        : undefined;
    if (
      !st.libraryProbe &&
      namespace === "macro" &&
      path.unit.ecosystem === "cargo" &&
      cargoCrateReplaced(path)
    )
      return refuseLibrary(st, "macro facade source unverified");
    const exported =
      l.kind === "imports" && st.scopeMode !== "assumed"
        ? importExportNamespace(path)
        : exportNamespace(path);
    if (
      !st.libraryProbe &&
      l.kind === "imports" &&
      (!exported || exported === "multiple")
    )
      return (
        undownloadedCrate(st, path, "import-path") ??
        refuseLibrary(st, "import export namespace unavailable")
      );
    if (
      namespace === "macro" &&
      exported &&
      exported !== "multiple" &&
      exported !== (flavor || "bang") &&
      // A trait and a derive of the same name (`pub use derive_crate::*`).
      !(exported === "type-derive" && flavor === "derive")
    )
      return refuseLibrary(st, "different macro namespace");
    if (explicitTrait) {
      if (!member) return;
      return {
        ...path.unit,
        symbol: [...path.parts, member].join("::"),
        evidence: "explicit-trait",
      };
    }
    if (!st.libraryProbe && l.kind !== "imports" && namespace === "value") {
      const floor = compilerFloor(
        loc.crate.edition,
        loc.crate.rustVersionMinor,
      );
      let kind = valuePathKind(path, floor);
      // A std type's function from the one trait that supplies it.
      const traitPath =
        !kind && l.kind === "calls"
          ? stdTraitFunctionPath(st, path, floor, loc, scope)
          : undefined;
      if (traitPath) {
        path = traitPath;
        kind = "owner";
      }
      if (!kind)
        return (
          // A checkout trait declaring this name may supply the item.
          (st.extensionNames.has(path.parts.at(-1)!)
            ? undefined
            : undownloadedCrate(
                st,
                path,
                path.imported ? "import-binding" : "qualified-path",
              )) ?? refuseLibrary(st, "associated-owner-unverified")
        );
      if (kind === "owner") {
        if (
          l.kind !== "calls" ||
          /^\s*</.test(str(d.pathSyntax)) ||
          st.extensionNames.has(path.parts.at(-1)!)
        )
          return refuseLibrary(st, "associated-owner-unverified");
        let local = scope;
        for (;;) {
          if (
            st.importsByScope.get(`${loc.file}|${local}`)?.globs.length ||
            libraryOpaque(st, `${loc.crate.root}|${qualified(st, loc, local)}`)
          )
            return refuseLibrary(
              st,
              st.importsByScope.get(`${loc.file}|${local}`)?.globs.length
                ? "competing-library-glob"
                : "opaque-item-may-shadow-name",
              [`${loc.crate.root}|${qualified(st, loc, local)}`],
            );
          if (!local || local === loc.local) break;
          local = local.includes("::")
            ? local.slice(0, local.lastIndexOf("::"))
            : "";
        }
      }
    }
    return {
      ...path.unit,
      symbol: librarySymbol(
        path,
        l.kind === "imports"
          ? exported
          : namespace === "macro"
            ? flavor || "bang"
            : undefined,
      ),
      evidence: prelude
        ? "declared-builtin"
        : path.imported
          ? "import-binding"
          : "qualified-path",
    };
  } finally {
    st.libraryLookup = false;
    st.libraryAttributeStart = undefined;
  }
}

/**
 * `Type::name` where a std type declares no inherent item `name`: Rust
 * takes the item of a trait in scope the type implements. When exactly one
 * std trait declares a function of the name and the type may implement it,
 * the trait is in the edition's prelude or imported, and no other trait in
 * scope (unknown, third-party or another std one) declares the name, the
 * path names that trait's function (`String::from` -> `convert::From::from`).
 */
function stdTraitFunctionPath(
  st: RustResolver,
  path: LibraryPath,
  floor: number | undefined,
  loc: Place,
  scope: string,
): LibraryPath | undefined {
  const edition = loc.crate.edition;
  if (path.unit.ecosystem !== "rust-std" || floor === undefined || !edition)
    return undefined;
  const name = path.parts.at(-1)!;
  const traits = standardOwnerTraits(path.unit.unit, path.parts, floor);
  const trait = traits.length === 1 ? traits[0]! : undefined;
  if (!trait || st.extensionNames.has(name)) return undefined;
  const risk = traitRisk(st, scope, loc);
  const imported = [...risk.standard].some((n) =>
    standardTraitsNamed(n).includes(trait),
  );
  const competing = [...risk.standard].some((n) =>
    standardTraitsNamed(n).some(
      (t) => t !== trait && stdTraitItems(t, name).length > 0,
    ),
  );
  if (
    risk.other ||
    risk.glob ||
    risk.names.has(name) ||
    competing ||
    !(preludeTraitKeys(edition).has(trait) || imported)
  )
    return undefined;
  const unit = trait.split("::")[0]!;
  const home = standardHome(unit, trait);
  if (!home) return undefined;
  return {
    unit: { ecosystem: "rust-std", unit },
    parts: [...home.split("::"), name],
  };
}

/**
 * A call path without its generic arguments (`Vec::<u8>::new` -> `Vec::new`):
 * explicit arguments fix an instance, not which item the path names.
 */
export function withoutTurbofish(path: string): string {
  let out = "";
  for (let i = 0; i < path.length; i++) {
    if (path.startsWith("::<", i)) {
      let depth = 0,
        j = i + 2;
      for (; j < path.length; j++) {
        if (path[j] === "<") depth++;
        else if (path[j] === ">" && path[j - 1] !== "-" && --depth === 0) break;
      }
      if (depth) return path;
      i = j;
      continue;
    }
    out += path[i];
  }
  return out;
}

/**
 * A path whose crate is proven (a registry dependency, by its Cargo name or
 * an import of it) while the item it names cannot be read because the
 * crate's source is not downloaded: the crate alone, never a guessed item.
 */
function undownloadedCrate(
  st: RustResolver,
  path: LibraryPath,
  evidence: LibraryEvidence,
): LibraryTarget | undefined {
  if (
    path.unit.ecosystem !== "cargo" ||
    !path.registry?.some(
      ({ version, requirement }) =>
        version !== undefined || requirement !== undefined,
    ) ||
    (path.source && crateSource(path.source.reader, path.source.key))
  )
    return undefined;
  st.libraryUndownloaded = true;
  return { ...path.unit, evidence };
}

export function refuseLibrary(
  st: RustResolver,
  detail: string,
  scopes: string[] = [],
): undefined {
  if (st.libraryAudit && !st.libraryProbe)
    st.libraryRefusals.push({ detail, scopes });
  if (st.auditingMacroIdentity) st.auditedMacroRefusal = detail;
  if (st.diagnosingLibrary) st.libraryDiagnostic ??= detail;
  return undefined;
}

export function libraryFor(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | undefined {
  if (
    d.blocked ||
    d.conditionalBinding ||
    d.method ||
    d.glob ||
    d.namespaceUnknown ||
    ![
      "calls",
      "values",
      "types",
      "patterns",
      "implements",
      "imports",
      "macros",
    ].includes(l.kind)
  )
    return;
  st.libraryUndownloaded = false;
  const scope = str(d.scope);
  const targets = sitePlaces(
    st,
    l.file,
    scope,
    (d.conditions ?? []) as string[],
  ).map((place) =>
    libraryAt(
      st,
      l,
      d,
      {
        ...place,
        conditions: [
          ...(place.conditions ?? []),
          ...((d.conditions ?? []) as string[]),
        ],
      },
      scope,
    ),
  );
  const target = targets[0];
  return target &&
    targets.every((t) => JSON.stringify(t) === JSON.stringify(target))
    ? target
    : undefined;
}
