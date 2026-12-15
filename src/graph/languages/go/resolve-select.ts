// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import type { StdMember } from "./stdlib.js";
import type { TypeRef } from "./model.js";
import {
  combineVariants,
  CYCLE_VIEW,
  exported,
  isTypeSymbol,
  type Selection,
  type TypeValue,
  unique,
  UNKNOWN,
  type View,
} from "./resolver-types.js";
import { buildsWith, buildTogether, includedWith } from "./resolve-build.js";
import { aliasPointer } from "./resolve-denote.js";
import { interfaceMember } from "./resolve-identity.js";
import { compareText } from "./resolve-index.js";
import { mayReach } from "./resolve-reach.js";
import {
  accessible,
  failedCause,
  lossy,
  pkgOf,
  visible,
} from "./resolve-scope.js";
import { goDirective, stdEmbedded, stdInterfaceMethod } from "./resolve-std.js";
import { typeFromRef } from "./resolve-typeof.js";
import { cut, kept, memoGet, memoSet, over } from "./resolve-memo.js";
import type { GoResolver } from "./resolve.js";

/** Embedding depth and per-depth path limits for selector search; beyond them: not known. */
export const MAX_EMBED_DEPTH = 6;

export const MAX_EMBED_PATHS = 64;

/** Configurations (choices of build variant) one selection may search; beyond: not known. */
export const MAX_VARIANT_RUNS = 32;

// ---- Go's selector rule ------------------------------------------------

export function embedded(
  r: GoResolver,

  type: GraphSymbol,
): { value: TypeValue; pointer: boolean; key: string }[] {
  return (r.embedsBySource.get(type.id) ?? []).map((link) => {
    const data = (link.data ?? {}) as { t?: TypeRef; pointer?: boolean };
    const value = data.t ? typeFromRef(r, data.t, link.file, 1) : UNKNOWN;
    // Embedding an alias of a pointer (`type B = A; type A = *T`) embeds *T.
    const pointer =
      !!data.pointer || (!!data.t && aliasPointer(r, data.t, link.file));
    const key =
      value.kind === "project"
        ? value.syms
            .map((symbol) => symbol.id)
            .sort()
            .join(",")
        : `${value.kind}:${link.file}:${link.range.start}`;
    return { value, pointer, key };
  });
}

/**
 * The structure of any project type, used by every consumer (selection and
 * promotion, method sets, `implements`, dispatch, carriers):
 * - an interface (or an alias of an interface literal): its flat method set;
 * - a struct (or an alias of a struct literal, or a function-local/anonymous
 *   struct): its fields and declared methods, and its embedded elements;
 * - a defined type over an interface: that interface's method set;
 * - a defined type over a struct (or another defined type): its own declared
 *   methods, the underlying type's fields and embedded elements (promoted
 *   methods), but not the underlying named type's declared methods;
 * - an alias of a named type: that type's structure.
 * When the structure cannot be determined, `unknown` (`externalOnly` when only an
 * external type is unknown: irrelevant for project packages' unexported names).
 */
export function viewOf(r: GoResolver, type: GraphSymbol, depth = 0): View {
  // C-67: kept with the hops below it; a cycle (`type A B; type B A`,
  // invalid Go) is a structure that cannot be determined.
  return kept(r, r.views, `w\u0000${type.id}`, depth, CYCLE_VIEW, () =>
    computeView(r, type, depth),
  );
}

export function computeView(
  r: GoResolver,
  type: GraphSymbol,
  depth: number,
): View {
  const data = (type.data ?? {}) as {
    shape?: string;
    underlying?: TypeRef;
    underlyingPointer?: boolean;
  };
  const pkg = pkgOf(r, type);
  // A type declared in several build variants: each declaration has its
  // own fields, and a method belongs to it only when its file can be built
  // with the declaration's file (`buildsWith`).
  const siblings = pkg
    ? (r.decls.get(pkg.key)?.get(type.name) ?? []).filter(isTypeSymbol)
    : [];
  const variants = siblings.length > 1;
  // Two declarations of the type are never in one valid build: a method
  // belongs to this variant only in builds without the others' files.
  const others = siblings
    .filter((symbol) => symbol.id !== type.id)
    .map((symbol) => symbol.file);
  const all = (name: string) =>
    pkg
      ? (r.members.get(`${pkg.key}\u0000${type.name}\u0000${name}`) ?? [])
      : [];
  const own = (name: string) =>
    all(name).filter((symbol) =>
      symbol.kind === "field"
        ? symbol.file === type.file
        : !variants ||
          buildsWith(r, symbol.file, type.file, undefined, others) !== false,
    );
  // The methods of this name that may or may not be part of this variant
  // in the referencing file's builds.
  const uncertain = (name: string, from?: string) =>
    variants
      ? own(name).flatMap((method) => {
          if (method.kind === "field") return [];
          const built = buildsWith(r, method.file, type.file, from, others);
          return built === true ? [] : [{ method, built }];
        })
      : [];
  const declared = (name: string) =>
    own(name).filter((symbol) => symbol.kind === "method");
  const unknown = (externalOnly = false): View => ({
    members: declared,
    declared,
    embedded: [],
    unknown: true,
    ...(externalOnly ? { externalOnly: true } : {}),
  });
  let result: View;
  if (over(r, depth)) result = cut(r, unknown());
  else if (
    pkg &&
    r.uncertainMethodSets.has(pkg.key) &&
    type.kind !== "interface"
  )
    // A method on an alias receiver that could not be followed: only the
    // type's own declared methods are known.
    result = unknown();
  else if (type.kind === "interface" || data.shape === "interface")
    result = { iface: [type], members: () => [], embedded: [] };
  else if (type.kind === "struct" || data.shape === "struct")
    result = { members: own, embedded: embedded(r, type) };
  else if (type.kind === "alias" || type.kind === "type") {
    if (!data.underlying) result = { members: declared, embedded: [] };
    else if (
      data.underlyingPointer ||
      (type.kind === "type" && aliasPointer(r, data.underlying, type.file))
    )
      result = unknown();
    else {
      const target = typeFromRef(r, data.underlying, type.file, depth);
      // A predeclared basic type (int, string, …) has no fields or promoted
      // methods: only the defined type's own declared methods. `error`, `any` and
      // `comparable` are interfaces, so they stay unknown (external).
      // A predeclared name a declaration may shadow (lossy package, or a
      // same-package `_test.go` file) is not known to be basic.
      if (target.kind === "external" && target.shadowable) result = unknown();
      else if (
        target.kind === "external" &&
        data.underlying.q === "" &&
        !["error", "any", "comparable"].includes(data.underlying.n)
      )
        result = { members: declared, embedded: [] };
      else if (target.kind === "external") result = unknown(true);
      else if (target.kind !== "project") result = unknown();
      else {
        const inner = target.syms.map((symbol) =>
          symbol.id === type.id ? unknown() : viewOf(r, symbol, depth + 1),
        );
        if (inner.some((item) => item.unknown && !item.externalOnly))
          result = unknown();
        else if (inner.every((item) => item.iface))
          result = {
            iface: unique(inner.flatMap((item) => item.iface!)),
            members: () => [],
            embedded: [],
          };
        else if (type.kind === "alias")
          result = {
            members: (name) => inner.flatMap((item) => item.members(name)),
            embedded: inner.flatMap((item) => item.embedded),
            ...(inner.some((item) => item.unknown)
              ? { unknown: true as const, externalOnly: true as const }
              : {}),
          };
        else
          result = {
            members: (name) => [
              ...declared(name),
              ...inner.flatMap((item) =>
                item.members(name).filter((symbol) => symbol.kind === "field"),
              ),
            ],
            embedded: inner.flatMap((item) => item.embedded),
            ...(inner.some((item) => item.unknown)
              ? { unknown: true as const, externalOnly: true as const }
              : {}),
          };
      }
    }
  } else result = unknown();
  // Layer 1: in a declaration-lossy package an unseen method may be declared on
  // any named type. Members declared intact on the type itself (depth 0) stay
  // known (a second declaration would not compile); anything else, promoted
  // members included (an unseen depth-0 method could shadow them), is unknown.
  // Interfaces, aliases and function-local types cannot gain methods.
  if (
    lossy(r, pkg) &&
    !result.iface &&
    type.kind !== "alias" &&
    !(type.data as { local?: boolean } | undefined)?.local
  ) {
    const known = result.members;
    result = { members: known, declared: known, embedded: [], unknown: true };
  }
  if (variants && !result.iface) result = { ...result, uncertain };
  return result;
}

/**
 * Fields and methods named `name` on project types, by the Go spec: the
 * shallowest embedding depth wins; more than one path at that depth is ambiguous;
 * an external/unknown embedded type at or above that depth makes the answer
 * unknown. Unexported names count only when declared in the accessing package.
 */
export function selectName(
  r: GoResolver,

  types: GraphSymbol[],
  name: string,
  from: string | undefined,
  access = from === undefined ? undefined : r.files.get(from)?.pkg?.key,
  ignoreExternal = false,
  std = false,
): Selection {
  // An external type can never declare a project package's unexported name, so
  // for unexported names embedded external types are irrelevant.
  const skipExternal = ignoreExternal || !exported(name);
  // With `std` (C-17), an embedded standard-library type is expanded from
  // the table, which depends on the referencing module's `go` directive.
  const stdKey = std && !skipExternal ? `s:${goDirective(r, from) ?? "-"}` : "";
  // Selection can prefer a declaration in the reader's own file, even
  // when another reader in the same package has the same build constraint.
  const memoKey = `${stdKey}${skipExternal ? "x" : ""}${types.map((type) => type.id).join(",")}\u0000${name}\u0000${access ?? ""}\u0000${from ?? ""}`;
  const cached = memoGet(r.selections, memoKey);
  if (cached) return cached;
  const cutoffs = r.cutoffs;
  // A type declared in several build variants is a different type in each
  // configuration: search each choice of variant separately (choosing only
  // when a variant set is reached), and agree only on what they all find.
  const results: Selection[] = [];
  const pending: Map<string, number>[] = [new Map<string, number>()];
  let runs = 0;
  let result: Selection | undefined;
  while (pending.length) {
    if (++runs > MAX_VARIANT_RUNS) {
      // A limit, not an answer: never kept as one (a cut).
      result = cut(r, { kind: "unknown" as const });
      break;
    }
    const choice = pending.pop()!;
    const run = selectIn(
      r,
      types,
      name,
      from,
      access,
      skipExternal,
      choice,
      !!stdKey,
    );
    if ("group" in run)
      for (let index = run.size - 1; index >= 0; index--)
        pending.push(new Map(choice).set(run.group, index));
    else results.push(run);
  }
  result ??= combineVariants(results);
  if (r.cutoffs === cutoffs) memoSet(r.selections, memoKey, result);
  return result;
}

/**
 * Go's selector rule for one choice of build variant per variant set
 * (`choice`, keyed by the set). A variant set without a choice stops the
 * search and is returned (`group`, with its size) for the caller to choose.
 */
export function selectIn(
  r: GoResolver,

  types: GraphSymbol[],
  name: string,
  from: string | undefined,
  access: string | undefined,
  skipExternal: boolean,
  choice: Map<string, number>,
  std = false,
): Selection | { group: string; size: number } {
  let unchosen: { group: string; size: number } | undefined;
  const pick = (set: GraphSymbol[]): GraphSymbol[] => {
    // Only the variants that can be built with the referencing file; one
    // that every build of it includes is the only one (two declarations of
    // a name are never in one valid build).
    const buildable =
      from === undefined
        ? set
        : set.filter((type) => buildTogether(r, from, type.file) !== false);
    const included =
      from === undefined
        ? []
        : buildable.filter((type) => includedWith(r, from, type.file));
    // Declared in the referencing file itself: that declaration.
    const own = buildable.filter((type) => type.file === from);
    if (own.length === 1) return own;
    if (included.length === 1) return included;
    const variants = unique(buildable.length ? buildable : set).sort(
      (a, b) => compareText(a.file, b.file) || compareText(a.id, b.id),
    );
    if (variants.length < 2) return variants;
    const group = variants.map((symbol) => symbol.id).join(",");
    const index = choice.get(group);
    if (index === undefined) {
      unchosen ??= { group, size: variants.length };
      return [];
    }
    return [variants[index]!];
  };
  let level: { types: GraphSymbol[]; pointer: boolean; path: string[] }[] = [
    { types: pick(types), pointer: false, path: [] },
  ];
  if (unchosen) return unchosen;
  let externalAt: number | undefined;
  let result: Selection = { kind: "none" };
  const causes: string[] = [];
  const reader = from === undefined ? undefined : r.files.get(from);
  // Members of embedded standard-library types (C-17, with `std`), at the
  // depth where they occur.
  const library: { at: number; member: StdMember }[] = [];
  for (
    let depth = 0;
    level.length || library.some((item) => item.at >= depth);
    depth++
  ) {
    if (depth > MAX_EMBED_DEPTH || level.length > MAX_EMBED_PATHS) {
      // A limit, not an answer: never kept as one (a cut).
      result = cut(r, { kind: "unknown" as const });
      break;
    }
    if (externalAt !== undefined && externalAt <= depth) {
      result = { kind: "unknown" };
      break;
    }
    const occurrences: { syms: GraphSymbol[]; pointer: boolean }[] = [];
    const next: typeof level = [];
    for (const node of level) {
      const views = node.types.map((type) => viewOf(r, type));
      // A structure that cannot be determined: its members at this depth are unknown.
      views.forEach((item, index) => {
        if (
          item.unknown &&
          !(item.externalOnly && skipExternal) &&
          // A method declared on the type itself is known at this depth.
          !item.declared?.(name).length &&
          // Another package's unexported name can only come from a type whose
          // package can reach that package.
          (exported(name) ||
            access === undefined ||
            mayReach(r, pkgOf(r, node.types[index]!)?.key, access))
        ) {
          externalAt = Math.min(externalAt ?? depth, depth);
          // Unknown because its package has failed files: they are the cause.
          const pkg = pkgOf(r, node.types[index]!);
          if (pkg && reader)
            causes.push(
              ...failedCause(
                r,
                pkg.directory,
                pkg.directory === reader.directory && reader.fact.test,
              ),
            );
        }
      });
      // A method never built with this variant in the referencing file's
      // builds is absent; one that may or may not be is one more choice of
      // configuration (present or absent).
      const absent = new Set<string>();
      for (const view of views)
        for (const { method, built } of view.uncertain?.(name, from) ?? []) {
          if (built === false) {
            absent.add(method.id);
            continue;
          }
          const group = `method:${method.id}`;
          const index = choice.get(group);
          if (index === undefined) unchosen ??= { group, size: 2 };
          else if (index === 1) absent.add(method.id);
        }
      if (unchosen) return unchosen;
      const found: GraphSymbol[] = [];
      // Interfaces: a flat method set; identical methods inherited along several
      // paths merge, so it is one occurrence and is not expanded further.
      const ifaces = unique(views.flatMap((item) => item.iface ?? []));
      if (ifaces.length) {
        const flat = interfaceMember(
          r,
          ifaces,
          name,
          from,
          access,
          [],
          skipExternal,
        );
        // A project declaration of the name is the method even if an embedded
        // external interface also has it (identical methods merge).
        if (flat.syms.length) found.push(...flat.syms);
        else if (flat.unknown) {
          const method =
            std && !skipExternal && ifaces.length === 1
              ? stdInterfaceMethod(r, ifaces[0]!, name, from)
              : undefined;
          if (method) library.push({ at: depth, member: method });
          else externalAt = Math.min(externalAt ?? depth, depth);
        }
      }
      const structural = views.filter((item) => !item.iface);
      found.push(
        ...structural
          .flatMap((item) => item.members(name))
          .filter(
            (symbol) =>
              !absent.has(symbol.id) &&
              visible(r, symbol, from) &&
              accessible(r, symbol, access),
          ),
      );
      if (found.length)
        occurrences.push({ syms: unique(found), pointer: node.pointer });
      const seen = new Set<string>();
      for (const item of structural.flatMap((view) => view.embedded)) {
        if (seen.has(item.key)) continue; // same embedding in build variants
        seen.add(item.key);
        if (item.value.kind !== "project") {
          if (item.value.kind === "failed") causes.push(...item.value.cause);
          // A standard-library type the table knows: its member of this
          // name, none, or unknown from the depth an uncertain one is at.
          const embedded =
            std &&
            item.value.kind === "external" &&
            !item.value.shadowable &&
            item.value.std
              ? stdEmbedded(r, item.value.std, name, from)
              : undefined;
          if (embedded) {
            if ("member" in embedded)
              library.push({
                at: depth + 1 + embedded.member.depth,
                member: embedded.member,
              });
            else if (embedded.unknownAt !== undefined)
              externalAt = Math.min(
                externalAt ?? Infinity,
                depth + 1 + embedded.unknownAt,
              );
            continue;
          }
          // An external type cannot declare a project package's unexported name;
          // an unresolvable one could be anything.
          if (
            !(
              item.value.kind === "external" &&
              !item.value.shadowable &&
              skipExternal
            )
          )
            externalAt ??= depth + 1;
          continue;
        }
        const ids = item.value.syms.map((symbol) => symbol.id);
        if (ids.some((id) => node.path.includes(id))) continue; // embedding cycle
        next.push({
          types: pick(item.value.syms),
          pointer: node.pointer || item.pointer,
          path: [...node.path, ...ids],
        });
      }
    }
    if (externalAt !== undefined && externalAt <= depth) {
      result = { kind: "unknown" };
      break;
    }
    const here = library.filter((item) => item.at === depth);
    if (here.length) {
      // Alone at the shallowest depth: that member; with another
      // occurrence (ambiguous in Go), not represented: unknown.
      result =
        here.length === 1 && !occurrences.length
          ? { kind: "library", member: here[0]!.member }
          : { kind: "unknown" };
      break;
    }
    // A variant set at the next depth matters only if nothing is found here.
    if (unchosen && !occurrences.length) return unchosen;
    if (occurrences.length === 1) {
      result = { kind: "found", ...occurrences[0]! };
      break;
    }
    if (occurrences.length > 1) {
      result = {
        kind: "ambiguous",
        syms: unique(occurrences.flatMap((item) => item.syms)),
      };
      break;
    }
    level = next;
  }
  if (result.kind === "none" && externalAt !== undefined)
    result = { kind: "unknown" };
  // Unknown because of code in failed files: the selection fails with them.
  if (result.kind === "unknown" && causes.length)
    result = { kind: "failed", cause: unique(causes).sort() };
  return result;
}
