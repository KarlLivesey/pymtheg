// SPDX-License-Identifier: MIT
/** Describing what blocks a scope decision, and binding adjustments. */
import type { GraphLink } from "../../types.js";
import type { MacroScopeBlocker } from "./macro-scope.js";
import { base, data, str } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace, qualified } from "./resolve-layout.js";
import { libraryAt } from "./resolve-library.js";
import { hasScopeGlob } from "./resolve-macro-identity.js";
import { definiteMacro, profileOf, siteLoc } from "./resolve-macro-safety.js";
import { conditionsFor } from "./resolve-places.js";
import { macroEffectNames, scopeOpaque } from "./resolve-scope-effects.js";
import { opaqueAttribute } from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, OpaqueOrigin, Place, ScopeRead } from "./resolve-types.js";

export function auditScopeBlockers(
  st: RustResolver,
  reads: readonly ScopeRead[],
): MacroScopeBlocker[] {
  const blockers: MacroScopeBlocker[] = [];
  const encountered = new Set<OpaqueOrigin>();
  for (const { key, name, library, allowAssumption, attributeStart } of reads) {
    const origins = st.opaqueOrigins.get(key) ?? [];
    const hard = st.hardOpaqueScopes.has(key);
    if (!origins.length)
      blockers.push({
        kind: "other",
        name: "unattributed scope",
        construct: "layout or helper scope",
      });
    for (const origin of origins) {
      if (
        encountered.has(origin) ||
        (library && origin.attribute && origin.start === attributeStart)
      )
        continue;
      const effect = st.scopeEffects.get(origin);
      if (
        !hard &&
        effect &&
        (!effect.assumed || allowAssumption) &&
        !macroEffectNames(st, effect, name.normalize())
      )
        continue;
      encountered.add(origin);
      blockers.push(...describeScopeOrigin(st, origin));
    }
  }
  return blockers;
}

export function auditMacroTarget(
  st: RustResolver,
  site: GraphLink,
  at: Place,
  scope: string,
) {
  st.macroIdentityProbe = true;
  st.auditingMacroIdentity = true;
  st.auditedMacroRefusal = undefined;
  try {
    return libraryAt(st, site, data(site), at, scope);
  } finally {
    st.macroIdentityProbe = false;
    st.auditingMacroIdentity = false;
  }
}

export function describeScopeOrigin(
  st: RustResolver,
  origin: OpaqueOrigin,
): MacroScopeBlocker[] {
  const previous = st.auditedOrigins.get(origin);
  if (previous) return previous;
  const { loc, name, scope, start, attribute } = origin;
  const sites = st.attributesByStart.get(`${loc.file}|${start}`) ?? [];
  let result: MacroScopeBlocker[];
  if (attribute && name === "derive") {
    result = sites
      .filter((site) =>
        opaqueAttribute(
          st,
          `#[derive(${site.targetName})]`,
          siteLoc(st, site, loc),
          scope,
          conditionsFor(st, site),
        ),
      )
      .map((site) => ({ kind: "derive", name: site.targetName }));
    if (!result.length)
      result = [
        { kind: "other", name, construct: "unverified attribute binding" },
      ];
  } else if (attribute) {
    const procAttribute = sites.some((site) => {
      const at = siteLoc(st, site, loc);
      const target = auditMacroTarget(st, site, at, scope);
      if (target?.ecosystem === "cargo" && target.symbol) return true;
      const local = find(st, site.targetName, at, scope, "macro");
      return (
        local.complete &&
        local.symbols.length === 1 &&
        data(local.symbols[0]!).semanticKind === "macro" &&
        (
          data(local.symbols[0]!).procMacroKinds as string[] | undefined
        )?.includes("proc_macro_attribute")
      );
    });
    result = procAttribute
      ? [{ kind: "attribute", name }]
      : [{ kind: "other", name, construct: "unverified attribute binding" }];
  } else if (
    name.replace(/^::/, "").split("::").at(-1) === "include" ||
    /(?:^|::)automod::/.test(name)
  ) {
    result = [{ kind: "other", name, construct: "layout macro" }];
  } else if (origin.block) {
    result = [{ kind: "block", name }];
  } else {
    const site = st.macroSites.get(`${loc.file}|${start}`);
    const at = site && siteLoc(st, site, loc);
    const definition = site && at && definiteMacro(st, name, site, at, scope);
    if (definition) {
      const profile = profileOf(st, definition);
      const construct = !profile?.readable
        ? "unread macro arms"
        : profile.scope.keywordFromInput
          ? "identifier in a keyword position"
          : profile.useNames.includes("*")
            ? "wildcard or token-built import"
            : profile.scope.opaque
              ? "opaque transcriber"
              : st.scopeEffects.has(origin)
                ? "possible emitted name"
                : profile.nested.length
                  ? "unsettled nested expansion"
                  : "unverified placement or input";
      result = [{ kind: "local-item", name, construct, definition }];
    } else {
      const target = site && at && auditMacroTarget(st, site, at, scope);
      result =
        target?.ecosystem === "cargo"
          ? [{ kind: "external-item", name }]
          : [{ kind: "other", name, construct: "unverified macro identity" }];
    }
  }
  result = result.map((blocker) => {
    const site = attribute
      ? sites.find((site) => site.targetName === blocker.name)
      : st.macroSites.get(`${loc.file}|${start}`);
    const at = site && siteLoc(st, site, loc);
    const target = site && at && auditMacroTarget(st, site, at, scope);
    const cause = !site
      ? "no parsed macro link"
      : !target?.symbol
        ? (st.auditedMacroRefusal ?? "no named macro target")
        : hasScopeGlob(st, at!, scope)
          ? "lexical glob guard"
          : "lookup found identity; effect or scope still blocked";
    return { ...blocker, origin: { file: loc.file, start, scope, cause } };
  });
  st.auditedOrigins.set(origin, result);
  return result;
}

export function adjustBindings(st: RustResolver, l: GraphLink, d: Data): Data {
  if (
    !d.stdFallbackBlocked &&
    !d.stdFallbackConditional &&
    !d.stdFallbackReceiverUnknown &&
    !d.stdFallbackLocalUnknown &&
    !d.stdFallbackReceiverExprUnknown
  )
    return d;
  const name = base(l.targetName).split("::")[0]!;
  const places =
    st.scopeMode === "baseline" ? [] : ownerPlace(st, l.file, str(d.scope));
  let scope = str(d.scope);
  for (;;) {
    if (
      st.scopeAudit &&
      st.scopeReads &&
      st.unsafeStandardScopes.has(`${l.file}|${scope}`)
    )
      for (const loc of ownerPlace(st, l.file, str(d.scope)))
        scopeOpaque(
          st,
          `${loc.crate.root}|${qualified(st, loc, scope)}`,
          name,
          false,
          !hasScopeGlob(st, loc, scope),
        );
    if (
      st.unsafeStandardScopes.has(`${l.file}|${scope}`) &&
      (st.scopeMode === "baseline" ||
        !places.length ||
        places.some((loc) =>
          scopeOpaque(
            st,
            `${loc.crate.root}|${qualified(st, loc, scope)}`,
            name,
            false,
            !hasScopeGlob(st, loc, scope),
          ),
        ))
    )
      return {
        ...d,
        blocked: d.blocked || d.stdFallbackBlocked || false,
        conditionalBinding:
          d.conditionalBinding || d.stdFallbackConditional || false,
        receiverType: d.stdFallbackReceiverUnknown
          ? ""
          : (d.receiverType ?? ""),
        ...(d.stdFallbackLocalUnknown ? { localBinding: false } : {}),
        ...(d.stdFallbackReceiverExprUnknown ? { receiverExpr: null } : {}),
      };
    if (!scope) return d;
    scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "";
  }
}
