// SPDX-License-Identifier: MIT
/**
 * Tables filled once in the setup, from a walk over all symbols and imports,
 * so that no decision walks over everything.
 */
import { addToGroup } from "../../../shared/groups.js";
import type { GraphSymbol } from "../../types.js";
import { data, lastSegment, str, withoutLifetimes } from "./resolve-common.js";
import type { RustResolver } from "./resolve-state.js";

/** The tables that names alone fill. */
export function indexNames(st: RustResolver): void {
  for (const s of st.symbols)
    if (s.kind === "variant") {
      let variants = st.variantsByFile.get(s.file);
      if (!variants)
        st.variantsByFile.set(
          s.file,
          (variants = new Map<string, GraphSymbol | null>()),
        );
      variants.set(s.identity, variants.has(s.identity) ? null : s);
    } else if (s.kind === "trait")
      addToGroup(st.traitsByScope, `${s.file}|${str(data(s).scope)}`, s);
    else if (s.kind === "type") {
      st.aliasNames.add(s.name);
      if (s.name === "Target") addToGroup(st.targetTypes, s.file, s);
    }
  for (const l of st.ctx.links)
    if (l.kind === "imports") {
      const alias = str(data(l).alias);
      if (alias && alias !== lastSegment(l.targetName))
        st.aliasNames.add(alias);
    }
}

/** The impls of `Deref`, once each impl's own type is known. */
export function indexDerefImpls(st: RustResolver): void {
  for (const s of st.symbols)
    if (
      s.kind === "impl" &&
      /(?:^|::)Deref$/.test(withoutLifetimes(str(data(s).trait)))
    )
      for (const type of st.implSelfTypes.get(s.id)?.ids ?? [])
        addToGroup(st.derefImpls, type, s);
}
