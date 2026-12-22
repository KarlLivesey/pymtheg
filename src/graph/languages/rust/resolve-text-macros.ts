// SPDX-License-Identifier: MIT
/** Textual `macro_rules!` scoping, extern crates and imports by scope. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { conditional, present } from "./resolve-children.js";
import { compact, data, str, unique } from "./resolve-common.js";
import { dependencyLookup, find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { possible, writtenOpacity } from "./resolve-lazy.js";
import { conditionsFor } from "./resolve-places.js";
import { clearIncompleteLookups, merge } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Place, TextMacro } from "./resolve-types.js";
import { macroCallOf } from "./toolchain-macro-items.js";

export function indexMacrosAndImports(st: RustResolver) {
  st.directText = st.symbols
    .filter((s) => data(s).macroRules)
    .map((symbol) => ({
      symbol,
      file: symbol.file,
      scope: str(data(symbol).scope),
      start: symbol.range.end,
      order: [symbol.range.end],
    }));
  st.modules = st.symbols.filter((s) => s.kind === "module" && !data(s).unit);

  {
    const unseen = new Set<string>();
    const indexTextMacro = (entry: TextMacro): void => {
      let file = st.textMacrosByFile.get(entry.file);
      if (!file) {
        file = { named: new Map(), unseen: [] };
        st.textMacrosByFile.set(entry.file, file);
      }
      if (!entry.symbol) {
        // Identical unseen imports contribute the same reason in the same
        // textual position. Keep the first occurrence and all distinct facts.
        const key = JSON.stringify(entry);
        if (unseen.has(key)) return;
        unseen.add(key);
        file.unseen.push(entry);
      } else {
        const name = entry.symbol.name;
        const named = file.named.get(name) ?? [];
        named.push(entry);
        file.named.set(name, named);
      }
    };
    for (const entry of st.directText) indexTextMacro(entry);
    for (const module of st.modules)
      for (const entry of importedText(st, module)) indexTextMacro(entry);
  }

  for (const l of st.ctx.links)
    if (data(l).externCrate && str(data(l).scope) === "")
      st.externCratesByFile.set(l.file, [
        ...(st.externCratesByFile.get(l.file) ?? []),
        l,
      ]);

  for (const links of st.externCratesByFile.values())
    links.sort((a, b) => b.range.start - a.range.start);

  for (const l of st.ctx.links)
    if (l.kind === "imports") {
      const k = `${l.file}|${str(data(l).scope)}`;
      const entry = st.importsByScope.get(k) ?? {
        explicit: new Map<string, GraphLink[]>(),
        globs: [],
      };
      if (data(l).glob) entry.globs.push(l);
      else {
        const alias = compact(str(data(l).alias));
        if (alias === "_") continue;
        const list = entry.explicit.get(alias) ?? [];
        list.push(l);
        entry.explicit.set(alias, list);
      }
      st.importsByScope.set(k, entry);
    }

  // Only a verified edition-2024 crate root can use the paired registration
  // rule. A file also reached as a module still has its ordinary opacity.
  const registrationNames = ["cfg_attr", "feature", "register_tool"];

  const recursiveFiles = new Set(st.recursivePlaces.map((place) => place.file));

  for (const f of st.ctx.files) {
    const metadata = data(f.result);
    const index = metadata.pairedToolRegistration;
    if (typeof index !== "number" || f.result.status !== "clean") continue;
    const root = st.roots.get(f.path);
    if (
      !root?.symbol ||
      root.crate.rootUnverified ||
      recursiveFiles.has(f.path) ||
      root.crate.edition !== "2024" ||
      (root.crate.kind !== "lib" && root.crate.kind !== "bin") ||
      st.placesByScope.get(f.path + "|")?.length !== 1
    )
      continue;
    const bindings = st.attributeBindings.get(f.path + "|");
    const explicit = st.importsByScope.get(f.path + "|")?.explicit;
    if (
      bindings?.macroUse ||
      bindings?.macroUseImports?.some(
        (request) =>
          !request.names ||
          registrationNames.some((name) => request.names!.includes(name)),
      ) ||
      registrationNames.some((name) => explicit?.has(name))
    )
      continue;
    const origin = (
      metadata.opaqueAttributes as { start: number; name: string }[] | undefined
    )?.[index];
    if (origin?.name === "register_tool")
      st.toolRegistrations.set(f.path, origin.start);
  }

  // Walk records parents before children. Materialize inherited opacity only
  // after admitting crate-root registrations. Recursive destinations still
  // need their recorded place, even when walk did not enter them again.
  for (const place of [...st.places, ...st.recursivePlaces]) {
    const { parent, symbol, file } = place;
    place.opaqueAttributes = [
      ...(parent?.opaqueAttributes ?? []),
      ...writtenOpacity(st, symbol),
      ...(parent && !data(symbol ?? {}).inline
        ? writtenOpacity(st, st.units.get(file))
        : []),
    ];
  }

  for (const c of st.packages)
    if (c.kind === "lib") {
      const list = st.packagesByManifest.get(c.manifest) ?? [];
      list.push(c);
      st.packagesByManifest.set(c.manifest, list);
    }

  for (const l of st.ctx.links) {
    if (l.kind !== "contains" || !l.sourceId) continue;
    const member = st.byLocalKey.get(`${l.file}|${str(data(l).key)}`);
    if (member?.kind !== "method" || macroCallOf(member)) continue;
    const list = st.membersByOwner.get(l.sourceId) ?? [];
    list.push(member);
    st.membersByOwner.set(l.sourceId, list);
  }
}

export function importedText(
  st: RustResolver,
  m: GraphSymbol,
  seen = new Set<string>(),
): TextMacro[] {
  if (seen.has(m.id)) return [];
  seen = new Set([...seen, m.id]);
  const result: TextMacro[] = [];
  for (const body of st.modulePlaces.get(m.id) ?? []) {
    const failed = st.failedFiles.has(body.file);
    const guards = [
      ...((data(m).macroUseConditions ?? []) as string[][]),
      ...(data(m).inline
        ? []
        : ((data(st.units.get(body.file) ?? {}).macroUseConditions ??
            []) as string[][])),
      ...(failed || body.directoryUnverified ? [[]] : []),
    ];
    // A failed file's leading inner attributes cannot prove absence of macro_use.
    if (!guards.length) continue;
    const inBody = (e: { file: string; scope: string }) =>
      data(m).inline
        ? e.file === m.file && e.scope === m.identity
        : e.file === body.file && e.scope === "";
    const entries = [
      ...st.directText.filter(inBody),
      ...st.modules
        .filter((child) =>
          inBody({ file: child.file, scope: str(data(child).scope) }),
        )
        .flatMap((child) => importedText(st, child, seen)),
    ];
    if (failed || body.directoryUnverified)
      entries.push({
        file: m.file,
        scope: str(data(m).scope),
        start: m.range.end,
        order: [Number.MAX_SAFE_INTEGER],
        conditions: [],
        unseenReason: body.directoryUnverified
          ? "module-layout-unverified"
          : st.internalFailures.has(body.file)
            ? "parser-internal-error"
            : "failed-file-unseen-declarations",
      });
    for (const entry of entries) {
      const condition = `all(${[...conditionsFor(st, m), ...(body.pathPredicate ?? []), ...(entry.conditions ?? []), entry.symbol ? str(data(entry.symbol).macroPathCondition) || "all()" : "all()", `any(${guards.map((cs) => `all(${cs.join(",")})`).join(",")})`].join(",")})`;
      result.push({
        ...(entry.symbol
          ? {
              symbol: {
                ...entry.symbol,
                data: {
                  ...data(entry.symbol),
                  macroPathCondition: condition,
                },
              },
            }
          : {
              conditions: [condition],
              unseenReason:
                entry.unseenReason ?? "failed-file-unseen-declarations",
            }),
        file: m.file,
        scope: str(data(m).scope),
        start: m.range.end,
        // C-57: the module files `cfg_attr(path)` alternatives choose are
        // mutually exclusive (the first active `path` wins, and each
        // entry carries its file's placement guard), so no offset in one
        // decides against another. No body index is added: it decided no
        // result, and it kept identical unseen entries reached through
        // different bodies from collapsing (rustls indexed 30 times
        // slower).
        order: [m.range.end, ...entry.order],
      });
    }
  }
  return result;
}

export function textualMacro(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
  seen = new Set<string>(),
): Found | null {
  const guard = `${site.file}|${scope}|${site.range.start}`;
  if (seen.has(guard)) return null;
  seen = new Set([...seen, guard]);
  const file = st.textMacrosByFile.get(site.file);
  const entries = [...(file?.named.get(name) ?? []), ...(file?.unseen ?? [])]
    .filter(
      (e) =>
        e.start <= site.range.start &&
        (!e.scope || e.scope === scope || scope.startsWith(e.scope + "::")) &&
        possible(st, [
          ...(loc.conditions ?? []),
          ...(e.symbol ? conditionsFor(st, e.symbol) : (e.conditions ?? [])),
        ]),
    )
    .sort(
      (a, b) =>
        b.scope.length - a.scope.length ||
        b.start - a.start ||
        a.order.reduce((diff, v, i) => diff || (b.order[i] ?? 0) - v, 0),
    );
  const targets: GraphSymbol[] = [];
  const unseen = new Set<string>();
  for (const entry of entries) {
    if (!entry.symbol) {
      unseen.add(entry.unseenReason ?? "failed-file-unseen-declarations");
      continue;
    }
    targets.push(entry.symbol);
    if (present(st, targets, loc)) break;
  }
  // A child inherits the parent's textual environment at its declaration,
  // not at the end of the parent file. Local unconditional definitions win.
  let boundary: Place | null = loc;
  while (boundary?.parent && boundary.parent.file === site.file)
    boundary = boundary.parent;
  let inherited =
    boundary?.parent && boundary.symbol
      ? textualMacro(
          st,
          name,
          {
            ...site,
            file: boundary.parent.file,
            range: boundary.symbol.range,
          },
          {
            ...boundary.parent,
            conditions: [
              ...(boundary.parent.conditions ?? []),
              ...(loc.conditions ?? []),
            ],
          },
          str(data(boundary.symbol).scope),
          seen,
        )
      : null;
  if (inherited && (boundary?.directoryUnverified || boundary?.uncertain))
    inherited = {
      ...inherited,
      complete: false,
      reason: "module-layout-unverified",
    };
  if (!targets.length && !unseen.size) return inherited;
  if (inherited && !present(st, targets, loc)) {
    targets.push(...inherited.symbols);
    if (!inherited.complete)
      unseen.add(inherited.reason ?? "macro-applicability-unverified");
  }
  // A fallback can guarantee coverage without proving each alternative's
  // applicability (for example, a conditional module-file layout).
  if (targets.some((s) => conditionsFor(st, s).some((c) => c.includes("?"))))
    unseen.add("macro-applicability-unverified");
  const found = conditional(
    st,
    { symbols: unique(targets), complete: true },
    targets,
    loc,
  );
  return unseen.size
    ? {
        ...found,
        complete: false,
        reason: [
          ...new Set([...(found.reason ? [found.reason] : []), ...unseen]),
        ].join("; "),
      }
    : found;
}

export function macroLookup(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
): Found {
  const textual = !name.includes("::")
    ? textualMacro(st, name, site, loc, scope)
    : null;
  if (textual?.complete) return textual;
  let path = find(st, name, loc, scope, "macro");
  // Captured macro_export definitions are path-based at the exporting crate
  // root. Proc-macro expansion itself remains outside the fallback.
  const visibleSymbols = path.symbols.filter(
    (s) =>
      (ownerPlace(st, s.file, str(data(s).scope)).some(
        (p) => p.crate.root === loc.crate.root,
      ) &&
        (s.kind === "macro" || s.file === site.file)) ||
      (s.kind === "macro" &&
        data(s).macroRules &&
        ((data(s).macroExportConditions ?? []) as string[][]).length > 0),
  );
  if (visibleSymbols.length !== path.symbols.length) {
    if (path.complete) clearIncompleteLookups(st);
    path.symbols = visibleSymbols;
  }
  if (
    !loc.noImplicitPrelude &&
    !name.includes("::") &&
    !(path.complete && path.symbols.length)
  ) {
    const imports: Found[] = [];
    // macro_use prelude imports are fallback bindings; the most recent
    // matching import wins. A later unknown export set defeats that proof.
    const externs = st.externCratesByFile.get(loc.crate.root) ?? [];
    outer: for (const l of externs) {
      for (const request of (data(l).macroUseRequests ?? []) as {
        names: string[] | null;
        conditions: string[];
      }[]) {
        if (request.names && !request.names.includes(name)) continue;
        const cs = [...conditionsFor(st, l), ...request.conditions];
        if (!possible(st, [...(loc.conditions ?? []), ...cs])) continue;
        let branch = dependencyLookup(
          st,
          l.targetName,
          [name],
          { ...loc, conditions: [...(loc.conditions ?? []), ...cs] },
          "macro",
          new Set(),
          true,
          loc,
          true,
        );
        const { failedFiles: ignored, ...rest } = branch;
        branch = {
          ...rest,
          symbols: branch.symbols.filter(
            (s) =>
              s.kind === "macro" &&
              data(s).macroRules &&
              ((data(s).macroExportConditions ?? []) as string[][]).length > 0,
          ),
        };
        if (!branch.symbols.length || ignored?.length)
          branch = {
            ...branch,
            complete: false,
            reason: "macro-use-exports-unverified",
          };
        const at = { ...l, data: { ...data(l), conditions: cs } };
        branch = conditional(st, branch, [at], loc);
        imports.push(branch);
        if (branch.complete && branch.symbols.length) break outer;
      }
    }
    if (imports.length)
      path =
        path.symbols.length || !path.complete
          ? merge(st, [path, ...imports])
          : merge(st, imports);
  }
  return textual ? merge(st, [textual, path]) : path;
}
