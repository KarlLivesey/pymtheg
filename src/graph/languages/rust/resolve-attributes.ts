// SPDX-License-Identifier: MIT
/** Lookup-mode cache keys, attribute contexts and derive-helper shadowing. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { implies as cfgImplies } from "./cfg.js";
import type { MacroUseImport } from "./parse.js";
import { data } from "./resolve-common.js";
import { readableMacroUseBinds } from "./resolve-exports.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { lazyCompute, lazyHit } from "./resolve-lazy.js";
import { empty } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import type {
  AttributeContext,
  AttributeGate,
  AttributeOrigin,
  Found,
  Place,
} from "./resolve-types.js";

export const decided = (st: RustResolver, file: string) =>
  !st.decide?.files || st.decide.files.has(file);

/**
 * C-36: the global lookup mode that `find` keys its memo by. A lazily
 * cached answer computed under one mode is not reused under another.
 */
// A free-form part of a key, length-prefixed so the key is injective.
export const keyPart = (st: RustResolver, v: string | undefined): string =>
  v === undefined ? "-" : `${v.length}:${v}`;

/**
 * The lookup mode, as a cache key: the scope mode, the macro-identity probe
 * and, in a library lookup, its settings. Built by concatenation (C-36
 * round 4: it is part of every lazy cache key); equal keys mean equal
 * modes, as with the JSON key it replaces.
 */
export const lookupMode = (st: RustResolver): string => {
  let key = `${st.scopeMode}|${st.macroIdentityProbe ? 1 : 0}|${
    st.macroIdentityFlavor
      ? `${st.macroIdentityFlavor}|${keyPart(st, st.macroIdentityPrelude)}`
      : "-"
  }`;
  if (st.libraryLookup)
    key += `|L${st.libraryAttributeStart ?? "-"}|${keyPart(st, st.libraryImportScope)}|${
      st.libraryProbe ? 1 : 0
    }${st.protectModuleImports ? 1 : 0}|${keyPart(st, st.activeMacroImports.at(-1)?.id)}|${
      st.expansionLookup ? `E${keyPart(st, st.expansionPrelude)}` : "-"
    }`;
  return key;
};

export function parentIdentity(st: RustResolver, loc: Place): number {
  if (!loc.parent) return 0;
  const id = st.namespaceParents.get(loc.parent) ?? ++st.nextNamespaceParent;
  st.namespaceParents.set(loc.parent, id);
  return id;
}

export const implies = (
  st: RustResolver,
  caller: readonly string[],
  condition: string,
): boolean => {
  const key = JSON.stringify([caller, condition]);
  let result = st.implicationCache.get(key);
  if (result === undefined) {
    result = cfgImplies(caller, condition);
    st.implicationCache.set(key, result);
  }
  return result;
};

export function readAttributeContexts(st: RustResolver) {
  for (const file of st.ctx.files)
    for (const b of (data(file.result).attributeBindings ?? []) as {
      scope: string;
      names: string[];
      unknown: boolean;
      helperUnknown?: boolean;
      macroUse?: boolean;
      macroUseImports?: MacroUseImport[];
    }[]) {
      const key = file.path + "|" + b.scope,
        old = st.attributeBindings.get(key);
      st.attributeBindings.set(key, {
        names: [...new Set([...(old?.names ?? []), ...b.names])],
        unknown: !!old?.unknown || b.unknown,
        helperUnknown: !!old?.helperUnknown || !!b.helperUnknown,
        macroUse: !!old?.macroUse || !!b.macroUse,
        macroUseImports: [
          ...(old?.macroUseImports ?? []),
          ...(b.macroUseImports ?? []),
        ],
      });
    }
  st.contextsByFile = new Map(
    st.ctx.files.map((f) => [
      f.path,
      (data(f.result).attributeContexts ?? []) as AttributeContext[],
    ]),
  );
  st.inferredHelperNames = new Set(
    [...st.contextsByFile.values()].flatMap((contexts) =>
      contexts.flatMap((c) =>
        c.shadowable.filter((a) => a.helper).map((a) => a.name),
      ),
    ),
  );
}

export const contextOf = (st: RustResolver, item: GraphSymbol | GraphLink) =>
  st.contextsByFile.get(item.file)?.[Number(data(item).attributeContext)];

export const gates = (
  st: RustResolver,
  item: GraphSymbol | GraphLink,
): AttributeGate[] =>
  (contextOf(st, item)?.implicit ?? []).map((g) => ({ ...g, file: item.file }));

export const origins = (
  st: RustResolver,
  item: GraphSymbol | GraphLink,
): AttributeOrigin[] =>
  (contextOf(st, item)?.shadowable ?? []).map((x) => ({
    ...x,
    file: item.file,
  }));

export function helperShadowed(
  st: RustResolver,
  origin: AttributeOrigin,
): boolean {
  // Stable Rust does not apply procedural attribute macros to fields/variants.
  if (origin.nested) return false;
  if (!st.helperReady) return true;
  const key = JSON.stringify([origin, lookupMode(st)]),
    cached = lazyHit(st, st.helperCache, "helper", key);
  if (cached !== undefined) return cached;
  if (st.helperBusy.has(JSON.stringify(origin))) {
    // C-36: the answer of a helper already being decided depends on the
    // caller's stack, like a lookup cycle cut.
    st.cycleCuts++;
    st.reentries++;
    if (st.activeLookup) st.activeLookup.trace.valid = false;
    return true;
  }
  st.helperBusy.add(JSON.stringify(origin));
  try {
    return lazyCompute(st, st.helperCache, "helper", key, () => {
      let shadow = false;
      for (const own of ownerPlace(st, origin.file, origin.scope)) {
        let loc: Place | null = own;
        while (loc) {
          let scope = loc === own ? origin.scope : loc.local;
          while (true) {
            const b = st.attributeBindings.get(loc.file + "|" + scope);
            if (b) {
              if (
                readableMacroUseBinds(
                  st,
                  origin.name,
                  loc.file,
                  scope,
                  b.macroUseImports ?? [],
                  true,
                ) ||
                (b.macroUseImports ?? []).some((r) =>
                  r.names?.includes(origin.name),
                )
              )
                shadow = true;
              if (
                !st.assumeUnseenHelperBindings &&
                (b.unknown || b.macroUse || b.helperUnknown)
              )
                shadow = true; // unseen helper binding
            }
            const mode = st.libraryLookup;
            st.libraryLookup = false;
            let found: Found;
            try {
              const name = origin.name;
              // E5 only observes captured macro symbols and explicit alias
              // markers here. Keep the ordinary walk and macro-use checks.
              const absent =
                st.helperImportProviders &&
                st.assumeUnseenHelperBindings &&
                !mode &&
                !st.scopeAudit &&
                !st.libraryAudit &&
                !st.macroIdentityFlavor &&
                !st.macroIdentityProbe &&
                !st.activeLookup &&
                !st.activeMacroImports.length &&
                !st.importExpansions.size &&
                /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) &&
                !["_", "self", "super", "crate"].includes(name) &&
                !st.helperImportProviders.has(name);
              found = absent ? empty(st) : find(st, name, loc, scope, "macro");
            } finally {
              st.libraryLookup = mode;
            }
            if (
              found.symbols.some(
                (s) => s.kind === "macro" || data(s).semanticKind === "macro",
              ) ||
              found.possibleImportNames?.includes(origin.name)
            )
              shadow = true;
            if (!st.assumeUnseenHelperBindings && !found.complete)
              shadow = true; // unseen helper lookup
            // The parent place carries the enclosing module's namespace.
            if (!scope || scope === loc.local) break;
            scope = scope.includes("::")
              ? scope.slice(0, scope.lastIndexOf("::"))
              : "";
          }
          loc = loc.parent;
        }
      }
      return shadow;
    });
  } finally {
    st.helperBusy.delete(JSON.stringify(origin));
  }
}
