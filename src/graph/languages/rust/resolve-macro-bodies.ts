// SPDX-License-Identifier: MIT
/** Calls written in macro bodies, derived at each invocation. */
import type { AddedLink, GraphLink, GraphSymbol } from "../../types.js";
import type { MacroProfile } from "./macro-rules.js";
import { conditionalAttributes } from "./parse-attribute-rules.js";
import { decided } from "./resolve-attributes.js";
import { compact, data, str, unique } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import {
  definingMacroPlace,
  definiteMacro,
  expansionProved,
  profileOf,
  rebound,
  standardAt,
  standardSafe,
} from "./resolve-macro-safety.js";
import { methods } from "./resolve-methods.js";
import { merge, openReason } from "./resolve-scope-reads.js";
import { opaqueAttribute } from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Place } from "./resolve-types.js";

/** Resolve a path call written in a macro body, as at a call site. */
export function bodyCall(
  st: RustResolver,
  path: string,
  argumentCount: number,
  loc: Place,
  scope: string,
): Found {
  let result = find(st, path, loc, scope, "value");
  const callable = result.symbols.some((s) =>
    ["function", "method", "struct", "variant"].includes(s.kind),
  );
  if (
    (!callable || !result.complete) &&
    !result.failedFiles?.length &&
    path.includes("::")
  ) {
    const split = path.lastIndexOf("::");
    const associated = methods(
      st,
      path.slice(0, split),
      path.slice(split + 2),
      loc,
      scope,
      false,
      "owned",
      true,
      argumentCount,
      "",
      argumentCount,
      "",
      "[]",
    );
    result = callable ? merge(st, [result, associated]) : associated;
  }
  result = {
    ...result,
    symbols: result.symbols.filter(
      (s) =>
        s.kind === "function" ||
        s.kind === "method" ||
        (s.kind === "struct" && data(s).constructorForm !== "named") ||
        (s.kind === "variant" && data(s).constructorForm === "tuple"),
    ),
  };
  if (result.complete && result.symbols.some((s) => itemPresence(st, s).length))
    result = {
      ...result,
      complete: false,
      reason: "item-under-opaque-attribute",
    };
  return result;
}

/**
 * The generated function binds a value in the invoking module. Require
 * a direct declaration in a different module, so even a generated name
 * competing with a glob import cannot change the answer.
 */
function initializerCall(
  st: RustResolver,
  site: GraphLink,
  loc: Place,
  macro: GraphSymbol,
  profile: MacroProfile,
  call: MacroProfile["calls"][number],
): { gate: string; found: Found } | undefined {
  const attribute = call.functionAttribute;
  if (!attribute || call.repeated || call.within.length) return;
  const gate = conditionalAttributes.get(attribute);
  if (
    !gate ||
    site.sourceKey !== "file" ||
    data(site).scope !== "" ||
    (profile.scope.inputCanBind &&
      !st.macroItemNameSites.has(`${site.file}|${site.range.start}`)) ||
    loc.uncertain ||
    loc.directoryUnverified ||
    loc.noImplicitPrelude ||
    data(macro).localInnerMacros ||
    itemPresence(st, site).length ||
    opaqueAttribute(st, attribute, loc, "") ||
    !standardAt(st, attribute, site, loc, "") ||
    !profile.bodyMacros.every(({ name }) =>
      standardSafe(st, name, site, loc, ""),
    )
  )
    return;
  // The call exists only in builds containing the generated function.
  // Its helper may have a different definition in other builds.
  const conditions = [...(loc.conditions ?? []), gate];
  if (!possible(st, conditions)) return;
  const found = bodyCall(
    st,
    call.path,
    call.argumentCount,
    { ...loc, conditions },
    "",
  );
  if (!found.complete || found.failedFiles?.length) return;
  const [target, other] = unique(found.symbols);
  if (target?.kind !== "function" || other) return;
  const owners = ownerPlace(st, target.file, str(data(target).scope));
  const owner = owners[0];
  if (
    owners.length !== 1 ||
    !owner ||
    owner.crate.root !== loc.crate.root ||
    owner.uncertain ||
    owner.directoryUnverified ||
    owner.scope === loc.scope ||
    call.path !== `crate::${owner.scope}::${target.name}`
  )
    return;
  return { gate, found };
}

/**
 * R1-K: a call written in a workspace `macro_rules!` body happens wherever
 * the macro is invoked. For each invocation that names one readable
 * definition, derive a call link from the invoking item, resolved at the
 * invocation (call-site names; `$crate::` in the defining crate). It is
 * definite only when the macro has one arm and nothing in the expansion
 * could rebind the name; otherwise it is unresolved with the would-be
 * targets. Calls with no workspace target are not derived.
 */
export function macroBodyCalls(
  st: RustResolver,
  emit: (link: AddedLink) => void,
  links: Iterable<GraphLink> = st.ctx.links,
): void {
  for (const site of links) {
    if (site.kind !== "macros" || data(site).libraryMacroFlavor) continue;
    if (!decided(st, site.file)) continue;
    const d = data(site),
      scope = str(d.scope);
    const places = ownerPlace(st, site.file, scope);
    if (places.length !== 1) continue;
    const loc: Place = {
      ...places[0]!,
      conditions: [
        ...(places[0]!.conditions ?? []),
        ...((d.conditions ?? []) as string[]),
      ],
    };
    if (((d.conditions ?? []) as string[]).some((c) => c.includes("?")))
      continue;
    const first = definiteMacro(st, compact(site.targetName), site, loc, scope);
    if (!first) continue;
    const generics = str(d.genericBindings).split(",").filter(Boolean);
    let index = 0;
    // Every property is one of the whole path from the invocation down to
    // the call, carried through each nested macro: arms proven, expansion
    // proved (clean, nested macros harmless), not under a repetition, no
    // function-local definition on the way, `use` names in force.
    const visit = (
      m: GraphSymbol,
      shadow: string[],
      armsKnown: boolean,
      seen: Set<string>,
      expansionKnown: boolean,
      pathRepeated: boolean,
      pathLocal: boolean,
      uses: ReadonlySet<string>,
    ) => {
      const profile = profileOf(st, m)!;
      const single = armsKnown && profile.arms === 1;
      const local = pathLocal || profile.blockLocal;
      const inner = new Set([...uses, ...profile.useNames]);
      // An attribute, an item other than `use`, or a nested macro that is
      // not provably harmless can remove the call or rebind its name.
      const proved =
        expansionKnown && expansionProved(st, m, site, loc, scope, seen, uses);
      for (const call of profile.calls) {
        let path = call.path,
          at = loc,
          from = scope;
        if (path.startsWith("$crate::")) {
          const home = definingMacroPlace(st, m);
          if (!home) continue;
          path = "crate::" + path.slice(8);
          at = { ...home, conditions: loc.conditions ?? [] };
          from = "";
        } else if (/(^|::)Self(::|$)|\$/.test(path)) continue;
        const head = path.replace(/^::/, "").split("::")[0]!;
        // Sysroot paths have no workspace target; dropping a derived link
        // loses nothing a caller query could use.
        if (["std", "core", "alloc"].includes(head)) continue;
        const initializer =
          m === first && single && call.functionAttribute
            ? initializerCall(st, site, loc, m, profile, call)
            : undefined;
        const gate = initializer?.gate;
        const found =
          initializer?.found ??
          bodyCall(st, path, call.argumentCount, at, from);
        const targets = unique(found.symbols);
        const reasons: string[] = [];
        if (!found.complete)
          reasons.push(...(found.reason ?? "unverified").split(/;\s*/));
        const names = [...shadow, ...call.shadow];
        // `crate::` and `::` paths start at a root no item can shadow.
        const rooted = head === "crate" || path.startsWith("::");
        if (
          (!rooted && (names.includes("*") || names.includes(head))) ||
          (!path.startsWith("crate::") && generics.includes(head)) ||
          call.local
        )
          reasons.push("macro-body-name-unverified");
        if (!single) reasons.push("macro-arm-unverified");
        if (!proved && !gate) reasons.push("macro-expansion-unverified");
        if (call.repeated || pathRepeated)
          reasons.push("macro-repetition-unverified");
        // Read as an argument of a standard-looking macro: only if it is
        // the standard macro there, and no enclosing `use` rebinds it.
        if (
          call.within.some(
            (n) =>
              rebound(st, n, inner) || !standardSafe(st, n, site, loc, scope),
          )
        )
          reasons.push("macro-argument-unverified");
        if (
          local &&
          !call.path.includes("::") &&
          !reasons.includes("macro-body-name-unverified")
        )
          reasons.push("macro-body-name-unverified");
        const base = {
          key: `macro-body:${site.id}:${index++}`,
          file: site.file,
          sourceId: site.sourceId,
          kind: "calls",
          targetName: path,
          range: site.range,
        };
        const facts = {
          scope,
          macroBody: true,
          macro: `${m.file}|${m.identity}`,
          conditions: gate
            ? [...new Set([...((d.conditions ?? []) as string[]), gate])]
            : ((d.conditions ?? []) as string[]),
        };
        if (found.failedFiles?.length) {
          emit({
            ...base,
            data: {
              ...facts,
              cause: { files: [...new Set(found.failedFiles)].sort() },
              uncertainty: "invalid-code",
            },
          });
          continue;
        }
        if (!targets.length) continue;
        if (!reasons.length)
          emit(
            targets.length === 1
              ? { ...base, data: facts, targetId: targets[0]!.id }
              : {
                  ...base,
                  data: facts,
                  candidateIds: targets.map((t) => t.id),
                },
          );
        else
          emit({
            ...base,
            data: {
              ...facts,
              ...(targets.length > 16
                ? { targetCount: targets.length }
                : { targets: targets.map((t) => t.id).sort() }),
              uncertainty: openReason(found, [...new Set(reasons)].join("; ")),
            },
          });
      }
      for (const nested of profile.bodyMacros) {
        // A name an enclosing `use` may rebind is not followed at all.
        if (rebound(st, nested.name, inner)) continue;
        const next = definiteMacro(st, nested.name, site, loc, scope, m);
        if (!next || seen.has(next.id) || seen.size > 8) continue;
        visit(
          next,
          [...shadow, ...nested.shadow],
          single,
          new Set([...seen, next.id]),
          proved,
          pathRepeated || nested.repeated,
          local,
          inner,
        );
      }
    };
    visit(first, [], true, new Set([first.id]), true, false, false, new Set());
  }
}
