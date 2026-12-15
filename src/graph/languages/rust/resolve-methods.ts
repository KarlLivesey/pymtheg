// SPDX-License-Identifier: MIT
/** Method candidates for a receiver type. */
import type { GraphSymbol } from "../../types.js";
import { compatibility } from "./resolve-arguments.js";
import { implies } from "./resolve-attributes.js";
import {
  compact,
  data,
  str,
  unique,
  withoutLifetimes,
} from "./resolve-common.js";
import { callerImplProvesBounds, receiverForm } from "./resolve-bounds.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { expandType, reachable } from "./resolve-lookup-path.js";
import { unknownMethods, unknownTraits, would } from "./resolve-members.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import { empty, visible } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import { isStdText } from "./resolve-std-types.js";
import { referenceMethodNames } from "./std-trait-methods.js";
import { autorefClear, implementedOutside } from "./resolve-trait-risk.js";
import type { Found, Method, Place } from "./resolve-types.js";

export function methods(
  st: RustResolver,
  typeName: string,
  name: string,
  loc: Place,
  scope: string,
  instance: boolean,
  borrow: string,
  mutable: boolean,
  argumentCount: number,
  sameImpl = "",
  argumentMinimum = argumentCount,
  callerGenerics = "",
  receiverSyntax = "",
  /** C-10: where the receiver type is written, when not at the call. */
  typeLoc: Place = loc,
  /** C-10: the call site, which enables the autoref probe step. */
  site?: { file: string; scope: string },
): Found {
  name = compact(name);
  // A std type from a standard library signature (`@key<args>`) has no
  // checkout methods; the standard library table answers it.
  if (instance && isStdText(typeName))
    return {
      symbols: would(st, loc.crate.root, name, true),
      complete: false,
      reason: "receiver-type-unverified",
    };
  if (instance && !typeName.trim())
    return {
      symbols: would(st, loc.crate.root, name, true),
      complete: false,
      reason:
        "receiver-type-unverified" +
        (relevantFailures(st, loc.crate.root).length
          ? "; failed-file-unseen-declarations"
          : ""),
    };
  const ex = expandType(
    st,
    typeName,
    typeLoc,
    scope,
    new Set(),
    new Set(callerGenerics.split(",")),
  );
  let type = find(st, ex.text, ex.loc, ex.scope, "type");
  if (/^&/.test(ex.text)) {
    // An alias to a reference behind another borrow (`&x` with
    // `x: Ref<'_>`, `type Ref<'a> = &'a A`) is a reference to a reference;
    // its method choice is not the inner type's.
    if (
      instance &&
      (borrow !== "owned" || /^&\s*(?:'\w+\s*)?(?:mut\s+)?&/.test(ex.text))
    )
      return {
        symbols: would(st, loc.crate.root, name, true),
        complete: false,
        reason:
          "receiver-type-unverified" +
          (type.failedFiles?.length ? "; failed-file-unseen-declarations" : ""),
      };
    borrow = /^&\s*(?:'\w+\s*)?mut\b/.test(ex.text) ? "mutable" : "shared";
    typeName = ex.text.replace(/^&\s*(?:'\w+\s*)?(?:mut\s+)?/, "");
    type = find(st, typeName, ex.loc, ex.scope, "type");
  } else typeName = ex.text;
  if (
    type.complete &&
    type.symbols.length &&
    type.symbols.every((t) => t.kind === "module")
  )
    return empty(st);
  const failures = relevantFailures(st, loc.crate.root);
  // C-15: name the failed files only where their unread content could
  // change this answer. They add declarations and impls but cannot remove
  // a visible competitor, macro or shape gap. A lookup that reached one
  // already carries its own reason.
  const note = (reason: string, couldAnswer: boolean) =>
    reason +
    (failures.length && couldAnswer ? "; failed-file-unseen-declarations" : "");
  // An inherent impl must be in the type's own crate.
  const inherentUnseen = () =>
    type.symbols.some((t) =>
      ownerPlace(st, t.file, str(data(t).scope)).some(
        (p) => st.failedByCrate.get(p.crate.root)?.length,
      ),
    );
  if (type.failedFiles?.length)
    return instance
      ? {
          symbols: would(st, loc.crate.root, name, instance),
          complete: false,
          reason: note(
            ["receiver-type-unverified", type.reason]
              .filter(Boolean)
              .join("; "),
            true,
          ),
        }
      : type;
  if (
    ex.externalShape ||
    ex.unknown ||
    !type.complete ||
    !type.symbols.length ||
    type.symbols.some((t) => t.kind === "trait" || t.kind === "type")
  )
    return {
      symbols: would(st, loc.crate.root, name, instance),
      complete: false,
      opaqueAttributes: type.opaqueAttributes ?? [],
      reason: note(
        !instance &&
          type.reason?.split(/;\s*/).includes("parser-internal-error")
          ? type.reason
          : [
              instance ? "receiver-type-unverified" : "path-type-unverified",
              type.reason,
            ]
              .filter(Boolean)
              .join("; "),
        // An alias expansion can look up names that the failed files hold.
        !!ex.unknown,
      ),
    };
  const applicable = (m: Method): "yes" | "no" | "unknown" => {
    if (instance) {
      const receiverConditions = (data(m.symbol).receiverConditions ??
        []) as string[];
      const caller =
        m.ownerRoot === loc.crate.root ? (loc.conditions ?? []) : [];
      if (!possible(st, [...caller, ...receiverConditions])) return "no";
      if (receiverConditions.some((c) => !implies(st, caller, c)))
        return "unknown";
    }
    // Only the impl's bounds select: rustc picks the inherent candidate and
    // then checks the method's own bounds and `where` clauses (E0277), so
    // those never send the call elsewhere (confirmed with rustc 1.98).
    return m.implKey === sameImpl ||
      (m.universal && !m.bounded) ||
      (m.universal && !instance && !withoutLifetimes(typeName).includes("<")) ||
      (m.bounded &&
        !!sameImpl &&
        callerImplProvesBounds(st, m, typeName, sameImpl))
      ? "yes"
      : m.bounded
        ? "unknown"
        : compatibility(
            st,
            typeName,
            m.implType,
            m.generics,
            typeLoc,
            scope,
            m.argumentPlace,
            m.argumentScope,
            callerGenerics,
            receiverSyntax,
            m.argumentSyntax,
          );
  };
  const arityMismatch = (symbol: GraphSymbol) => {
    const { arity, arityMinimum } = data(symbol);
    const self = instance ? 1 : 0;
    return (
      typeof arity === "number" &&
      (arity < argumentMinimum + self ||
        Number(arityMinimum ?? arity) > argumentCount + self)
    );
  };
  const matches = type.symbols
    .flatMap((t) => st.methodIndex.get(`${t.id}|${name}`) ?? [])
    .filter((m) => {
      if (
        !reachable(st, loc.crate.root).has(m.ownerRoot) ||
        applicable(m) === "no" ||
        !possible(st, [
          ...(m.ownerRoot === loc.crate.root ? (loc.conditions ?? []) : []),
          ...m.conditions,
        ]) ||
        (m.inherent &&
          !visible(st, str(data(m.symbol).visibility), m.declarationPlace, loc))
      )
        return false;
      if (arityMismatch(m.symbol)) return false;
      if (!instance) return true;
      const receiver = compact(str(data(m.symbol).receiverKind));
      if (!receiver || receiver === "none") return false;
      if (borrow === "unknown" || receiver === "unknown") return true;
      if (
        receiver.includes("&mut") &&
        (borrow === "shared" || (borrow === "owned" && !mutable))
      )
        return false;
      return receiver.includes("&") || borrow === "owned";
    });
  // An inherent impl is allowed only in the crate that defines its type
  // (E0116), so an unplaced inherent impl in another crate cannot add a
  // method to these types. Trait impls stay: other crates may write them.
  const typeRoots = new Set(
    type.symbols.flatMap((t) =>
      ownerPlace(st, t.file, str(data(t).scope)).map((p) => p.crate.root),
    ),
  );
  const unknown = unknownMethods(st, loc.crate.root, name).filter(
      (m) =>
        (!instance || data(m).receiverKind !== "none") &&
        [...(st.unknownInherent.get(m.id) ?? ["*"])].some(
          (r) => r === "*" || typeRoots.has(r),
        ),
    ),
    targets = unique([...matches.map((m) => m.symbol), ...unknown]);
  const accessibleHint = (m: GraphSymbol) => {
    const owner = st.memberOwners.get(m.id);
    return (
      owner?.kind !== "impl" ||
      !!data(owner).trait ||
      ownerPlace(st, m.file, str(data(m).scope)).some((p) =>
        visible(st, str(data(m).visibility), p, loc),
      )
    );
  };
  const unverified = (reason: string, couldAnswer = false): Found => ({
    symbols: instance
      ? unique([...targets, ...would(st, loc.crate.root, name, true)]).filter(
          (m) => data(m).receiverKind !== "none" && accessibleHint(m),
        )
      : unique([
          ...targets,
          ...(unknownTraits(st, loc.crate.root) || failures.length
            ? would(st, loc.crate.root, name, false, true)
            : []),
        ]).filter(accessibleHint),
    complete: false,
    opaqueAttributes: [
      ...new Set(matches.flatMap((m) => itemPresence(st, m.symbol))),
    ].sort(),
    reason: matches.some((m) => itemPresence(st, m.symbol).length)
      ? note("item-under-opaque-attribute", gated())
      : note(reason, couldAnswer || gated()),
  });
  // A cfg-gated candidate leaves other configurations to impls the failed
  // files could hold (`impl S { fn new() }` under `#[cfg(unix)]` only).
  const gated = () =>
    matches.some(
      (m) =>
        conditions(m).length > 0 ||
        ((data(m.symbol).receiverConditions ?? []) as string[]).some(
          (c) =>
            !implies(
              st,
              m.ownerRoot === loc.crate.root ? (loc.conditions ?? []) : [],
              c,
            ),
        ),
    );
  const inherent = matches.filter(
    (m) =>
      m.inherent &&
      visible(st, str(data(m.symbol).visibility), m.declarationPlace, loc),
  );
  const proven = inherent.filter(
    (m) =>
      !m.uncertain &&
      !itemPresence(st, m.symbol).length &&
      applicable(m) === "yes",
  );
  const form = (m: Method) => receiverForm(m.symbol);
  const unknownInherentExists = unknown.some((m) =>
    st.unknownInherent.has(m.id),
  );
  const conditions = (m: Method) =>
    m.conditions.filter(
      (c) =>
        m.ownerRoot !== loc.crate.root || !implies(st, loc.conditions ?? [], c),
    );
  const stepBase =
    instance &&
    ["owned", "shared", "mutable"].includes(borrow) &&
    proven.length === inherent.length &&
    proven.length > 0 &&
    type.symbols.every(
      (t) =>
        ownerPlace(st, t.file, str(data(t).scope)).length === 1 ||
        proven.every((m) => m.implKey === sameImpl || m.symbol.file === t.file),
    ) &&
    type.symbols.every((t) =>
      (st.methodIndex.get(`${t.id}|${name}`) ?? []).some((m) =>
        proven.includes(m),
      ),
    ) &&
    !unknownInherentExists;
  const firstStep =
    stepBase &&
    proven.every((m) => form(m) === borrow && !conditions(m).length);
  // C-10: an owned receiver reaches a `&self`/`&mut self` inherent method
  // at the autoref step, after every by-value (and, for `&mut self`, every
  // `&self`) candidate of a trait in scope. Definite only when no such trait
  // candidate can exist at the call site.
  // Unreadable code in reach could implement a trait with an earlier
  // by-value candidate for the type, or declare such a trait.
  // A `&T` or `&mut T` receiver reaches an inherent method of `T` with
  // another receiver form only after its own steps (`&mut T`, `&&mut T`,
  // `&mut &mut T`, then `T`, `&T`), where a by-value, `&self` or
  // `&mut self` method of any trait in scope comes first (Reference,
  // "Method call expressions"). So every trait method of that name competes.
  const autoref =
    !failures.length &&
    !firstStep &&
    !!site &&
    stepBase &&
    unique(proven.map((m) => m.symbol)).length === 1 &&
    proven.every((m) => form(m) !== "unknown" && !conditions(m).length) &&
    (borrow === "owned"
      ? proven.every((m) => form(m) === "shared" || form(m) === "mutable") &&
        autorefClear(st, name, form(proven[0]!), type.symbols, loc, site)
      : !referenceMethodNames().has(name) &&
        autorefClear(st, name, "mutable", type.symbols, loc, site));
  // The probe's only candidate, its impl bounds unproved. rustc drops an
  // inherent candidate whose impl bounds fail and goes on to trait methods
  // and later deref steps (confirmed with rustc 1.98); a method's own
  // `where` bounds do not drop it. With no trait method of that name in
  // scope at any step and no deref step after the type, code that compiles
  // selects this method. A path call (`Type::f`) has no deref steps.
  const sole = () => {
    const t = type.symbols[0],
      m = inherent[0];
    if (
      !t ||
      !m ||
      type.symbols.length !== 1 ||
      failures.length ||
      referenceMethodNames().has(name) ||
      unknownInherentExists ||
      gated() ||
      matches.some((x) => !x.inherent) ||
      unique(matches.map((x) => x.symbol)).length !== 1 ||
      inherent.some(
        (x) => x.uncertain || itemPresence(st, x.symbol).length > 0,
      ) ||
      // Only bounds may be unproved: the impl covers every instantiation of
      // the type (`impl<T> W<T>`, not `impl W<u8>` or `impl<T> W<T, T>`).
      !(m.universal || !withoutLifetimes(m.implType).includes("<")) ||
      ownerPlace(st, t.file, str(data(t).scope)).length !== 1
    )
      return false;
    if (instance) {
      if (!site || form(m) === "unknown") return false;
      if (!["owned", "shared", "mutable"].includes(borrow)) return false;
      const outside = implementedOutside(st, t);
      if (
        applicable(m) !== "yes" &&
        (outside.unknown ||
          outside.names.has("Deref") ||
          outside.names.has("DerefMut"))
      )
        return false;
    }
    return autorefClear(
      st,
      name,
      "mutable",
      type.symbols,
      loc,
      site ?? {
        file: loc.file,
        scope,
      },
    );
  };
  if (instance) {
    if (
      (firstStep || autoref) &&
      unique(proven.map((m) => m.symbol)).length === 1
    )
      return { symbols: unique(proven.map((m) => m.symbol)), complete: true };
    if (sole()) return { symbols: [inherent[0]!.symbol], complete: true };
    if (borrow === "unknown" || inherent.some((m) => form(m) === "unknown"))
      return unverified("receiver-type-unverified");
    if (inherent.length)
      return proven.length !== inherent.length ||
        unknownInherentExists ||
        inherent.some((m) => conditions(m).length || form(m) === borrow)
        ? unverified("inherent-applicability-unverified")
        : unverified("later-probe-step", true);
    return unverified(
      matches.length ? "trait-dispatch" : "receiver-type-unverified",
      inherentUnseen(),
    );
  }
  const covered =
    inherent.some((m) => !conditions(m).length) ||
    inherent.some(
      (m) =>
        conditions(m).length === 1 &&
        !conditions(m)[0]!.includes("?") &&
        inherent.some(
          (n) =>
            conditions(n).length === 1 &&
            (conditions(n)[0] === `not(${conditions(m)[0]})` ||
              conditions(m)[0] === `not(${conditions(n)[0]})`),
        ),
    );
  // For a path call, an impl with an unknown self type can still have a
  // known signature. Keep it if the argument counts can overlap in any
  // configuration, or if placement or attributes leave the signature open.
  const competingPathImpl = (m: GraphSymbol) => {
    const roots = st.unknownInherent.get(m.id);
    if (!roots) return false;
    return (
      roots.has("*") || !arityMismatch(m) || itemPresence(st, m).length > 0
    );
  };
  const pathInherent =
    inherent.length > 0 &&
    type.symbols.every((t) =>
      (st.methodIndex.get(`${t.id}|${name}`) ?? []).some((m) =>
        inherent.includes(m),
      ),
    ) &&
    covered &&
    ((proven.length === inherent.length && !unknown.some(competingPathImpl)) ||
      (!unknownInherentExists &&
        inherent.length === 1 &&
        !withoutLifetimes(typeName).includes("<") &&
        !inherent[0]!.uncertain &&
        !itemPresence(st, inherent[0]!.symbol).length));
  if (pathInherent)
    return { symbols: unique(inherent.map((m) => m.symbol)), complete: true };
  if (sole()) return { symbols: [inherent[0]!.symbol], complete: true };
  return inherent.length
    ? unverified("inherent-applicability-unverified")
    : unverified("trait-dispatch", inherentUnseen());
}

export function indexImportsInScope(st: RustResolver) {
  for (const l of st.ctx.links)
    if (l.kind === "imports") {
      const k = `${l.file}|${str(data(l).scope)}`;
      const list = st.importsInScope.get(k) ?? [];
      list.push(l);
      st.importsInScope.set(k, list);
    }
}

export const parentScope = (st: RustResolver, s: string) =>
  s.includes("::") ? s.slice(0, s.lastIndexOf("::")) : "";

export function standardPath(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
): boolean {
  const head = path.replace(/^::/, "").split("::")[0]!;
  return (
    ["std", "core", "alloc"].includes(head) &&
    !loc.crate.deps.has(head) &&
    !st.opaqueStandardRoots.get(loc.crate.root)?.has(head) &&
    !find(st, head, loc, scope, "type").symbols.length
  );
}
