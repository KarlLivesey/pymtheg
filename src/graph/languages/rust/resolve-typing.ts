// SPDX-License-Identifier: MIT
/** Expression typing for method receivers. */
import {
  dependencyMethodType,
  dependencyPathType,
} from "./resolve-dependency-types.js";
import { dependencyValueType } from "./resolve-dependency-values.js";
import type { GraphSymbol } from "../../types.js";
import { lookupMode } from "./resolve-attributes.js";
import { base, compact, data, str, unique } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import {
  itemPresence,
  lazyCompute,
  lazyFresh,
  lazyHit,
} from "./resolve-lazy.js";
import { methods } from "./resolve-methods.js";
import { isLibraryTarget, stdTraitPathTarget } from "./resolve-std-paths.js";
import { traitPathTarget } from "./resolve-type-paths.js";
import {
  attachScopeTrace,
  merge,
  recordReads,
  scopeTraceOf,
} from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import {
  closureParamType,
  iterItemType,
  patternType,
} from "./resolve-binding-types.js";
import { stdMethodType, stdPathType } from "./resolve-std-probe.js";
import { isStdText, stdTry } from "./resolve-std-types.js";
import type { Data, Found, Place, Typing } from "./resolve-types.js";
import {
  declarationPlace,
  fieldOf,
  isGap,
  itemValueOf,
  placeId,
  resultOf,
  splitReference,
  structLiteralType,
  unwrapTry,
} from "./resolve-typing-steps.js";

/** A path call's callable targets: a value name or an associated item. */
export function pathCallTargets(
  st: RustResolver,
  name: string,
  selfPath: boolean,
  scope: string,
  d: Data,
  targetName: string,
  file: string,
  loc: Place,
): Found {
  if (st.scopeMode !== "baseline")
    return pathCallTargetsUncached(
      st,
      name,
      selfPath,
      scope,
      d,
      targetName,
      file,
      loc,
    );
  const key = JSON.stringify([
    placeId(st, loc),
    file,
    scope,
    name,
    selfPath,
    str(d.pathSyntax) || targetName,
    str(d.implType),
    str(d.implKey),
    d.argumentCount ?? null,
    d.argumentMinimum ?? null,
    str(d.genericBindings),
    str(d.pathArgumentSyntax),
    str(d.implArgumentSyntax),
    // The argument's type can select a generic trait's impl.
    d.argumentExpr ?? null,
    str(d.argumentLiteralType),
    lookupMode(st),
  ]);
  const cached = st.pathCallCache.get(key);
  if (cached) {
    recordReads(st, scopeTraceOf(st, cached));
    st.deepestLookup = Math.max(
      st.deepestLookup,
      st.pathCallHeights.get(key) ?? 0,
    );
    return cached;
  }
  const building = st.buildingHelperExports;
  const { result, trace, clean, height } = lazyFresh(
    st,
    `path\u0000${key}`,
    () =>
      pathCallTargetsUncached(
        st,
        name,
        selfPath,
        scope,
        d,
        targetName,
        file,
        loc,
      ),
  );
  const answer = trace ? attachScopeTrace(st, result, trace) : result;
  if (clean && !building && !st.buildingHelperExports) {
    st.pathCallCache.set(key, answer);
    if (height) st.pathCallHeights.set(key, height);
    else st.pathCallHeights.delete(key);
  }
  return answer;
}

export function pathCallTargetsUncached(
  st: RustResolver,
  name: string,
  selfPath: boolean,
  scope: string,
  d: Data,
  targetName: string,
  file: string,
  loc: Place,
): Found {
  let result = find(st, name, loc, scope, "value");
  const callableFound = result.symbols.some((s) =>
    ["function", "method", "struct", "variant"].includes(s.kind),
  );
  const associatedFallback =
    st.scopeMode === "baseline" &&
    (!callableFound || !result.complete) &&
    !result.failedFiles?.length &&
    name.includes("::");
  if (associatedFallback) {
    const pathSyntax = selfPath
      ? name
      : (str(d.pathSyntax) || targetName).replace(/\br#/g, "");
    const split = pathSyntax.lastIndexOf("::");
    const associated = methods(
      st,
      selfPath ? str(d.implType) : pathSyntax.slice(0, split).trim(),
      pathSyntax.slice(split + 2).trim(),
      loc,
      scope,
      false,
      "owned",
      true,
      Number(d.argumentCount),
      selfPath ? `${file}|${str(d.implKey)}` : "",
      Number(d.argumentMinimum ?? d.argumentCount),
      str(d.genericBindings),
      str(selfPath ? d.implArgumentSyntax : d.pathArgumentSyntax),
    );
    const typePath = selfPath
      ? str(d.implType)
      : pathSyntax.slice(0, split).trim();
    const traitTarget =
      !callableFound &&
      !associated.complete &&
      associated.reason?.startsWith("trait-dispatch")
        ? traitPathTarget(
            st,
            typePath,
            pathSyntax.slice(split + 2).trim(),
            loc,
            scope,
            str(d.genericBindings),
          )
        : undefined;
    const stdTarget =
      !traitTarget &&
      !callableFound &&
      !associated.complete &&
      associated.reason?.startsWith("trait-dispatch")
        ? stdTraitPathTarget(
            st,
            typePath,
            pathSyntax.slice(split + 2).trim(),
            loc,
            scope,
            d,
            file,
          )
        : undefined;
    const target =
      traitTarget ??
      (stdTarget && !isLibraryTarget(stdTarget) ? stdTarget : undefined);
    result = target
      ? { symbols: [target], complete: true }
      : callableFound
        ? merge(st, [result, associated])
        : associated;
  }
  return {
    ...result,
    // Ordinary call lookup can replace an empty value-path lookup with an
    // associated candidate. Macro-scope retries use the written path, so
    // they can still reach the library proof even with unchanged guards.
    ...(associatedFallback && !callableFound
      ? { associatedFallback: true }
      : {}),
    symbols: result.symbols.filter(
      (s) =>
        s.kind === "function" ||
        s.kind === "method" ||
        (s.kind === "struct" && data(s).constructorForm !== "named") ||
        (s.kind === "variant" && data(s).constructorForm === "tuple"),
    ),
  };
}

/** One definite target or the reason there is none. */
export const single = (st: RustResolver, f: Found): GraphSymbol | undefined =>
  f.complete && !f.failedFiles?.length && unique(f.symbols).length === 1
    ? f.symbols[0]
    : undefined;

/**
 * C-10: the type of a receiver recipe from written declarations only. A
 * method or path call in the chain must itself have one definite target.
 */
export function typing(
  st: RustResolver,
  r: Data,
  loc: Place,
  site: { file: string; scope: string },
): Typing {
  // The call site's scope matters only to an inner method call's autoref
  // check; other recipes carry their own scopes.
  const text = JSON.stringify(r);
  const key = `${site.file}|${/"k":"(?:m|cl)"/.test(text) ? site.scope : ""}|${placeId(st, loc)}|${text}|${lookupMode(st)}`;
  const cached = lazyHit(st, st.typingCache, "typing", key);
  if (cached) return cached;
  return lazyCompute(st, st.typingCache, "typing", key, () => {
    let result: Typing;
    // C-36: the limit is the length of this recipe's own chain, not the depth
    // at which it is met, so a cached answer does not depend on its caller.
    const inner = () =>
      chainLength(st, r) > 33
        ? { gap: "receiver-too-long" }
        : typing(st, (r.e ?? {}) as Data, loc, site);
    switch (str(r.k)) {
      case "type": {
        const ref = splitReference(st, str(r.t));
        result = !ref
          ? { gap: "reference-to-reference" }
          : r.lit === true && !structLiteralType(st, ref.text, loc, str(r.s))
            ? { gap: "struct-literal-owner" }
            : {
                text: ref.text,
                loc,
                scope: str(r.s),
                generics: str(r.g),
                borrow:
                  ref.borrow !== "owned" ? ref.borrow : str(r.b) || "owned",
                mutable: r.mu !== false,
                syntax: str(r.a),
              };
        break;
      }
      case "p": {
        let name = compact(str(r.p));
        const selfPath = name === "Self" || name.startsWith("Self::");
        if (selfPath && r.it) name = base(str(r.it)) + name.slice(4);
        const d: Data = {
          pathSyntax: str(r.p),
          pathArgumentSyntax: str(r.pa) || "[]",
          implType: str(r.it),
          implKey: str(r.ik),
          implArgumentSyntax: str(r.ia) || "[]",
          argumentCount: Number(r.c),
          argumentMinimum: Number(r.cm),
          genericBindings: str(r.g),
        };
        const s = single(
          st,
          pathCallTargets(
            st,
            name,
            selfPath,
            selfPath ? str(r.is) : str(r.s),
            d,
            str(r.p),
            site.file,
            loc,
          ),
        );
        result = s
          ? resultOf(st, s)
          : selfPath
            ? { gap: "callee-unresolved" }
            : (dependencyPathType(
                st,
                compact(str(r.p)),
                Number(r.c),
                loc,
                str(r.s),
              ) ??
              stdPathType(
                st,
                compact(str(r.p)),
                Number(r.c),
                loc,
                str(r.s),
                site,
              ));
        break;
      }
      case "u": {
        // A unit struct used as a value; its own declaration types it.
        const f = find(st, str(r.p), loc, str(r.s), "value");
        const s = single(st, f);
        const place = s && declarationPlace(st, s);
        result =
          s &&
          place &&
          s.kind === "struct" &&
          data(s).constructorForm === "unit" &&
          !itemPresence(st, s).length
            ? {
                text: s.name,
                loc: place,
                scope: str(data(s).scope),
                generics: "",
                borrow: "owned",
                mutable: true,
                syntax: "",
              }
            : s && (s.kind === "const" || s.kind === "static")
              ? itemValueOf(st, s)
              : (!s && dependencyValueType(st, str(r.p), loc, str(r.s))) || {
                  gap: "non-local-value",
                };
        break;
      }
      case "m": {
        const t = inner();
        if (isGap(st, t)) result = t;
        else if (t.future) result = { gap: "future-receiver" };
        else if (isStdText(t.text))
          result =
            Number(r.cm) === Number(r.c)
              ? stdMethodType(st, t, str(r.n), Number(r.c), loc, site)
              : { gap: "receiver-method-unresolved" };
        else {
          const s = single(
            st,
            methods(
              st,
              t.text,
              str(r.n),
              loc,
              t.scope,
              true,
              t.borrow,
              t.mutable,
              Number(r.c),
              "",
              Number(r.cm),
              t.generics,
              t.syntax,
              t.loc,
              site,
            ),
          );
          result = s
            ? resultOf(st, s)
            : (dependencyMethodType(st, t, str(r.n), Number(r.c), loc, site) ??
              (Number(r.cm) === Number(r.c)
                ? stdMethodType(st, t, str(r.n), Number(r.c), loc, site)
                : { gap: "receiver-method-unresolved" }));
        }
        break;
      }
      case "f": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : isStdText(t.text)
            ? { gap: "field-owner" }
            : fieldOf(st, t, str(r.n), loc);
        break;
      }
      case "pat": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : patternType(
              st,
              t,
              (r.st ?? []) as Data[],
              str(r.r),
              r.mb === true,
              loc,
            );
        break;
      }
      case "item": {
        const t = inner();
        result = isGap(st, t) ? t : iterItemType(st, t);
        break;
      }
      case "cl": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : closureParamType(
              st,
              t,
              str(r.n),
              Number(r.c),
              Number(r.cm),
              Number(r.ai),
              Number(r.pi),
              loc,
              site,
            );
        break;
      }
      case "ref": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : t.borrow !== "owned" || t.future
            ? { gap: "reference-to-reference" }
            : { ...t, borrow: r.m === true ? "mutable" : "shared" };
        break;
      }
      case "deref": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : t.borrow === "owned" || t.future
            ? { gap: "deref-owned" }
            : { ...t, mutable: t.borrow === "mutable", borrow: "owned" };
        break;
      }
      case "try": {
        const t = inner();
        result = isGap(st, t) ? t : (stdTry(st, t) ?? unwrapTry(st, t));
        break;
      }
      case "await": {
        const t = inner();
        result = isGap(st, t)
          ? t
          : t.future
            ? { ...t, future: false }
            : { gap: "await-non-async" };
        break;
      }
      default:
        result = { gap: str(r.w) || "syntax" };
    }
    if (!isGap(st, result) && r.im === true && result.borrow === "owned")
      result = { ...result, mutable: false };
    return result;
  });
}

/** The number of receiver recipes nested inside . */
export function chainLength(st: RustResolver, r: Data): number {
  let length = 0;
  for (let e = r.e as Data | undefined; e; e = e.e as Data | undefined)
    length++;
  return length;
}
