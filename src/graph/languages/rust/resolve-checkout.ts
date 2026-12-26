// SPDX-License-Identifier: MIT
/** Deciding one link against the checkout's own symbols. */
import { LOCAL_CALLS } from "../../link-kinds.js";
import type { GraphLink, Json } from "../../types.js";
import { boundMethod } from "./resolve-bounds.js";
import { pointerMethod } from "./resolve-pointer-methods.js";
import { objectMethod } from "./resolve-trait-objects.js";
import { base, compact, str, withoutFailedFiles } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { broken, ownerPlace, sitePlaces } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { argumentsProven } from "./resolve-library.js";
import { findUsePath } from "./resolve-lookup-path.js";
import { methods } from "./resolve-methods.js";
import { empty, merge } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import { macroLookup } from "./resolve-text-macros.js";
import type { Data, Found, Namespace } from "./resolve-types.js";
import {
  bindsLocally,
  isGap,
  outsideType,
  structLiteralType,
} from "./resolve-typing-steps.js";
import { pathCallTargets, typing } from "./resolve-typing.js";

export function checkoutFound(st: RustResolver, l: GraphLink, d: Data): Found {
  let found: Found = empty(st);
  let note: Record<string, Json> | undefined;
  let associatedFallback = false;
  if (l.kind === "contains")
    found = {
      symbols: [st.byLocalKey.get(`${l.file}|${str(d.key)}`)!].filter(Boolean),
      complete: true,
    };
  else if (l.kind === "modules") {
    const s = st.byLocalKey.get(`${l.file}|${str(d.key)}`);
    const failed = (s ? (st.modulePlaces.get(s.id) ?? []) : [])
      .filter((p) => st.failedFiles.has(p.file) && !p.directoryUnverified)
      .map((p) => p.file);
    found = failed.length
      ? broken(st, failed)
      : {
          symbols: s ? (st.moduleTargets.get(s.id) ?? []) : [],
          complete: !s || !st.moduleIncomplete.has(s.id),
        };
  } else if (d.libraryMacroFlavor) {
    // Derive/attribute references are distinct from textual bang macro use.
  } else if (d.namespaceUnknown) {
    found = { ...empty(st, false), reason: "namespace-position-unverified" };
  } else if (
    // C-10: a proved local binding or generic parameter. The reference
    // targets the declaring function or generic item.
    d.blocked &&
    !d.method &&
    !d.conditionalBinding &&
    ((["values", LOCAL_CALLS].includes(l.kind) && !!d.localBinding) ||
      (!!d.typeParameter &&
        ((l.kind === "types" && d.typeParameterNamespace === "type") ||
          (l.kind === "values" && d.typeParameterNamespace === "value"))))
  ) {
    const target = d.localBinding
      ? st.byLocalKey.get(`${l.file}|${l.sourceKey ?? ""}`)
      : st.byLocalKey.get(`${l.file}|${str(d.typeParameterOwner)}`);
    // C-15: a binding is unproved because of a failed file only when the
    // check for a same-named constant or unit item reached one.
    let unread = false;
    let emptyReason = target
      ? "local-pattern-binding-unverified"
      : "binding-anchor-unavailable";
    found =
      target &&
      (!d.localBinding ||
        bindsLocally(st, l, d, (f) => {
          unread ||=
            !!f.failedFiles?.length ||
            !!f.reason
              ?.split(/;\s*/)
              .includes("failed-file-unseen-declarations");
          if (st.uncertain && f.reason) emptyReason = f.reason;
        }))
        ? { symbols: [target], complete: true }
        : unread
          ? {
              symbols: [],
              complete: false,
              reason: "failed-file-unseen-declarations",
            }
          : {
              ...empty(st),
              emptyReason:
                emptyReason === "local-pattern-binding-unverified" &&
                !ownerPlace(st, l.file, str(d.scope)).length
                  ? "crate-placement-unavailable"
                  : emptyReason,
            };
    // Local bindings bypass the path lookup below. They still need proof
    // that the macro evaluates this argument in every possible placement.
    if (d.macroArguments && found.complete && found.symbols.length) {
      const places = sitePlaces(
        st,
        l.file,
        str(d.scope),
        (d.conditions ?? []) as string[],
      );
      if (
        !places.length ||
        !places.every((loc) => argumentsProven(st, l, d, loc))
      )
        found = {
          ...found,
          complete: false,
          reason: "macro-argument-unverified",
        };
    }
  } else if (!d.blocked || !!d.method || !!d.conditionalBinding) {
    found = merge(
      st,
      sitePlaces(
        st,
        l.file,
        str(d.scope),
        (d.conditions ?? []) as string[],
      ).map((place) => {
        const loc = {
          ...place,
          conditions: [
            ...(place.conditions ?? []),
            ...((d.conditions ?? []) as string[]),
          ],
        };
        // A glob is of the module or enum that is written before it.
        let name = compact(l.targetName).replace(/::\*$/, "");
        const selfPath = name === "Self" || name.startsWith("Self::");
        const scope = selfPath ? str(d.implScope) : str(d.scope);
        if (selfPath && d.implType)
          name = base(str(d.implType)) + name.slice(4);
        const guard = (r: Found): Found =>
          !d.macroArguments ||
          r.failedFiles?.length ||
          argumentsProven(st, l, d, loc)
            ? r
            : {
                ...r,
                complete: false,
                reason: [
                  ...new Set(
                    [
                      ...(r.reason?.split(/;\s*/) ?? []),
                      "macro-argument-unverified",
                    ].filter(Boolean),
                  ),
                ].join("; "),
              };
        if (d.method) {
          const site = { file: l.file, scope: str(d.scope) };
          if (!str(d.receiverType) && d.receiverExpr) {
            const t = typing(st, d.receiverExpr as Data, loc, site);
            // A trait object or `impl Trait`: the trait's method.
            const object = isGap(st, t) ? t.object : t.future ? undefined : t;
            const through = object && objectMethod(st, object, d, site);
            if (through) return guard(through);
            // A checkout type's method through a standard pointer to it.
            const pointee =
              !isGap(st, t) &&
              !t.future &&
              pointerMethod(
                st,
                { text: t.text, borrow: t.borrow, loc: t.loc, scope: t.scope },
                d,
                site,
              );
            if (pointee) return guard(pointee);
            if (isGap(st, t) || t.future) {
              note ??= {
                receiverTyping: {
                  gap: isGap(st, t) ? t.gap : "future-receiver",
                },
              };
            } else {
              if (outsideType(st, t))
                note ??= { receiverTyping: { outside: compact(t.text) } };
              return guard(
                methods(
                  st,
                  t.text,
                  str(d.method),
                  loc,
                  t.scope,
                  true,
                  t.borrow,
                  t.mutable,
                  Number(d.argumentCount),
                  "",
                  Number(d.argumentMinimum ?? d.argumentCount),
                  t.generics,
                  t.syntax,
                  t.loc,
                  site,
                ),
              );
            }
          }
          const through = objectMethod(
            st,
            {
              text: str(d.receiverType),
              borrow: str(d.receiverBorrow),
              loc,
              scope: str(d.typeScope),
            },
            d,
            site,
          );
          if (through) return guard(through);
          const pointee =
            !!str(d.receiverType) &&
            pointerMethod(
              st,
              {
                text: str(d.receiverType),
                borrow: str(d.receiverBorrow),
                loc,
                scope: str(d.typeScope),
              },
              d,
              site,
            );
          if (pointee) return guard(pointee);
          const bound = boundMethod(st, d, loc);
          if (bound) return guard(bound);
          return guard(
            methods(
              st,
              // C-10: a struct literal can name an imported variant.
              d.receiverStructLiteral &&
                !structLiteralType(
                  st,
                  str(d.receiverType),
                  loc,
                  str(d.typeScope),
                )
                ? ""
                : str(d.receiverType),
              str(d.method),
              loc,
              str(d.typeScope),
              true,
              str(d.receiverBorrow),
              d.receiverMutable === true,
              Number(d.argumentCount),
              compact(l.targetName).startsWith("self.")
                ? `${l.file}|${str(d.implKey)}`
                : "",
              Number(d.argumentMinimum ?? d.argumentCount),
              str(d.genericBindings),
              str(d.receiverArgumentSyntax),
              loc,
              site,
            ),
          );
        }
        const ns: Namespace = ["calls", "values"].includes(l.kind)
          ? "value"
          : l.kind === "macros"
            ? "macro"
            : l.kind === "patterns"
              ? d.structPattern
                ? "importType"
                : "value"
              : l.kind === "types" && d.structLiteral
                ? "importType"
                : ["types", "implements"].includes(l.kind)
                  ? "type"
                  : "import";
        if (l.kind === "calls") {
          const call = pathCallTargets(
            st,
            name,
            selfPath,
            scope,
            d,
            l.targetName,
            l.file,
            loc,
          );
          associatedFallback ||= call.associatedFallback === true;
          return guard(call);
        }
        let result =
          l.kind === "imports"
            ? (() => {
                st.activeMacroImports.push(l);
                try {
                  return findUsePath(
                    st,
                    name,
                    loc,
                    scope,
                    ns,
                    new Set(),
                    true,
                    !!d.externCrate,
                    !name.includes("::") && d.alias === name,
                  );
                } finally {
                  st.activeMacroImports.pop();
                }
              })()
            : l.kind === "macros"
              ? macroLookup(st, name, l, loc, scope)
              : find(st, name, loc, scope, ns);
        if (l.kind === "patterns")
          result = {
            ...result,
            symbols: result.symbols.filter((s) =>
              ["variant", "struct", "type", "const", "static"].includes(s.kind),
            ),
          };
        // Before `::*` stands a module or an enum, whatever else has its name.
        if (l.kind === "imports" && d.glob)
          result = {
            ...result,
            symbols: result.symbols.filter((s) =>
              ["module", "enum"].includes(s.kind),
            ),
          };
        return guard(result);
      }),
    );
  }
  if (note) st.annotate?.(l, note);
  if (["imports", "modules"].includes(l.kind) && itemPresence(st, l).length) {
    const rest = withoutFailedFiles(found);
    found = {
      ...rest,
      complete: false,
      reason: "item-under-opaque-attribute",
      opaqueAttributes: itemPresence(st, l),
    };
  }
  if (
    l.kind !== "contains" &&
    found.complete &&
    found.symbols.some((s) => itemPresence(st, s).length)
  )
    found = {
      ...found,
      complete: false,
      reason: "item-under-opaque-attribute",
      opaqueAttributes: [
        ...new Set(found.symbols.flatMap((item) => itemPresence(st, item))),
      ].sort(),
    };
  if (
    l.kind !== "contains" &&
    ((d.conditions ?? []) as string[]).some((c) => c.includes("?"))
  )
    found = { ...found, complete: false, reason: "cfg-condition-unverified" };
  if (d.conditionalBinding) {
    const binding = withoutFailedFiles(found);
    found = {
      ...binding,
      complete: false,
      reason: "conditional-binding-may-shadow-name",
    };
  }
  // C-15: a receiver no failed file can type. A gap the parser reports
  // from syntax alone, or a type shape read from a found declaration,
  // stays whatever the failed files hold. A receiver from a macro, or one
  // naming a value or binding, could come from a failed file and keeps it.
  const typingGap = (note?.receiverTyping as Data | undefined)?.gap;
  if (
    d.method &&
    !str(d.receiverType) &&
    (d.receiverExpr
      ? typeof typingGap === "string" && st.shapeGaps.has(typingGap)
      : typeof d.receiverGap === "string" &&
        !st.namedReceiverGaps.has(d.receiverGap))
  )
    found = {
      ...found,
      unreadReceiver: true,
      ...(found.reason
        ? {
            reason: found.reason
              .split(/;\s*/)
              .filter((r) => r !== "failed-file-unseen-declarations")
              .join("; "),
          }
        : {}),
    };
  return associatedFallback ? { ...found, associatedFallback: true } : found;
}
