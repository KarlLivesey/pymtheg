// SPDX-License-Identifier: MIT
import { isDeclaredTrait } from "./languages/rust/trait-paths.js";
import type { GraphLink, GraphSymbol, LibraryTarget } from "./types.js";
import type { SqliteGraphStore } from "./store.js";
import * as graphStore from "./store.js";

export type PossibleMatch =
  | "target-hint"
  | "receiver-qualified"
  | "name-only"
  | "interface-method";
export interface PossibleCall {
  link: GraphLink;
  matchKind: PossibleMatch;
}
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");
// Remove generic argument suffixes before splitting a recorded call spelling.
const segments = (value: string) =>
  value.replace(/<[^<>]*>|\[[^[\]]*\]/g, "").split(/::|\./);
const normalized = (value: string) =>
  value.replace(/[()*&\s]/g, "").replace(/::/g, ".");

/** Suggestions only: these facts deliberately remain unresolved in the store.
 * Rust records symbol IDs; TS records {file,key}; Go records selector expressions.
 * A qualified mismatch may still be name-only noise, never type evidence. */
export function possibleMatch(
  link: GraphLink,
  target: GraphSymbol,
  kinds: readonly string[] | undefined = ["calls"],
): PossibleMatch | null {
  if (
    (kinds !== undefined && !kinds.includes(link.kind)) ||
    link.resolution !== "unresolved" ||
    link.module !== target.module
  )
    return null;
  const data = object(link.data);
  const hints = Array.isArray(data.targets) ? data.targets : [];
  if (
    hints.some(
      (hint) =>
        hint === target.id ||
        (object(hint).file === target.file && object(hint).key === target.key),
    ) ||
    // A structural match keeps the interface it may implement in its data.
    text(data.interfaceId) === target.id
  )
    return "target-hint";
  let expr = object(data.expr);
  while (expr.k === "inst") expr = object(expr.x);
  const name =
    expr.k === "sel" ? text(expr.n) : (segments(link.targetName).at(-1) ?? "");
  if (name !== target.name) return null;
  let x = object(expr.x);
  // Go stores syntactically known static types and generic constraints, not
  // resolved target IDs. Follow only these recorded descriptors.
  while (x.k === "var") x = object(x.d);
  const type = object(x.k === "tval" ? x.c : x.t);
  const receiver =
    expr.k === "sel" && (x.k === "val" || x.k === "tval")
      ? [text(type.q), text(type.n)].filter(Boolean).join(".")
      : text(data.receiverType);
  const identities = [
    link.targetName,
    ...(receiver ? [`${receiver}.${name}`] : []),
  ].map(normalized);
  if (
    target.identity !== target.name &&
    identities.includes(normalized(target.identity))
  )
    return "receiver-qualified";
  return "name-only";
}
export function possibleCalls(
  store: SqliteGraphStore,
  target: GraphSymbol,
  limit: number,
): PossibleCall[] {
  return possibleCallsOf(store, [target], limit)[0]!;
}
/** possibleCalls for each of `targets`, with one scan of the unresolved
 * calls: each target's list is the one possibleCalls gives it alone. With
 * `kinds`, unresolved links of those kinds (every kind when undefined) in
 * place of calls; calls through an interface member count when calls do. */
export function possibleCallsOf(
  store: SqliteGraphStore,
  targets: readonly GraphSymbol[],
  limit: number,
  kinds: readonly string[] | undefined = ["calls"],
): PossibleCall[][] {
  // Calls through an interface have a reason and come first: those of the same
  // name can be any number, and must not take their room.
  const found =
    kinds === undefined || kinds.includes("calls")
      ? targets.map((target) => interfaceCalls(store, target, limit))
      : targets.map((): PossibleCall[] => []);
  const wanted = (i: number) => found[i]!.length < limit;
  let open = targets.filter((_, i) => wanted(i)).length;
  if (open)
    for (const row of graphStore.unresolvedCallHints(
      store,
      targets,
      kinds,
      wanted,
    )) {
      for (const i of row.targets) {
        const matchKind = possibleMatch(row.link, targets[i]!, kinds);
        if (!matchKind) continue;
        found[i]!.push({ link: row.link, matchKind });
        if (!wanted(i)) open--;
      }
      if (!open) break;
    }
  return found;
}

/**
 * A resolved call that names a trait's own method: an impl may run instead.
 * Its data as it was before the toolchain's answer says what that may be.
 */
export function dispatchedFrom(link: GraphLink): GraphLink["data"] {
  const data = object(link.data);
  const answer = object(data.toolchain ?? data.toolchainLibrary);
  return answer.dispatch ? (answer.routeOff as GraphLink["data"]) : undefined;
}

/** The trait's own name in a trait as written (`fmt::Display`, `Into<T>`). */
function traitName(written: string): string {
  let plain = written;
  for (let last = ""; plain !== last; ) {
    last = plain;
    plain = plain.replace(/<[^<>]*>/g, "");
  }
  return plain.split("::").at(-1)!.trim();
}

/** The most that one read of links gives (`queryLimit`). */
const MOST_READ = 10_001;
/** Whether a call leads to this symbol, alone or among several. */
const leadsTo = (call: GraphLink, id: string) =>
  call.targetId === id || call.candidates.some((one) => one.id === id);

/** Every symbol an `implements` link names (one target or a set; a Go
 * structural match keeps the interface in its data). */
const implemented = (link: GraphLink) =>
  [
    link.targetId ?? "",
    ...link.candidates.map((candidate) => candidate.id),
    text(object(link.data).interfaceId),
  ].filter(Boolean);
/** The members of the target's name in an interface or trait. */
function membersOf(
  store: SqliteGraphStore,
  declared: string,
  target: GraphSymbol,
): GraphSymbol[] {
  const held = graphStore
    .outgoing(store, declared, "contains")
    .flatMap((link) =>
      link.targetId ? (graphStore.getSymbol(store, link.targetId) ?? []) : [],
    )
    .filter((member) => member.name === target.name);
  const holder = held.length
    ? undefined
    : graphStore.getSymbol(store, declared);
  // What contains a macro call contains its items; their identity says
  // which trait they are in.
  return holder
    ? graphStore
        .findSymbols(store, { name: target.name, file: holder.file })
        .filter((one) => one.identity === `${holder.identity}::${one.name}`)
    : held;
}
/** What the type that holds the target implements. */
function heldImplements(
  store: SqliteGraphStore,
  target: GraphSymbol,
): GraphLink[] {
  const holders = [
    ...graphStore
      .incoming(store, target.id, "contains")
      .map((link) => link.sourceId),
    ...graphStore
      .outgoing(store, target.id, "receiver")
      .map((link) => link.targetId),
  ].filter((id): id is string => !!id);
  return [...new Set(holders)].flatMap((holder) =>
    graphStore.outgoing(store, holder, "implements"),
  );
}
/** Declared types with what they extend, each once: they can form a ring. A
 * TypeScript class names only the interface it implements; Go and Rust have
 * an `implements` link to each. */
function withExtended(
  store: SqliteGraphStore,
  declared: readonly string[],
): string[] {
  const found = new Set(declared);
  // What is added on the way is visited too.
  for (const id of found)
    for (const link of graphStore.outgoing(store, id, "extends"))
      for (const base of implemented(link)) found.add(base);
  return [...found];
}
/** The members of the project's own interfaces and traits whose calls the
 * target may answer, as its `implements` links show (see `interfaceCalls`). */
export const answeredMembers = (
  store: SqliteGraphStore,
  target: GraphSymbol,
): string[] => [
  ...graphStore
    .outgoing(store, target.id, "implements")
    .flatMap((link) => implemented(link)),
  ...withExtended(store, heldImplements(store, target).flatMap(implemented))
    .flatMap((id) => membersOf(store, id, target))
    .map((member) => member.id),
];

/**
 * Calls of a declared member the target may answer at run time, through an
 * `implements` link in any language: the target itself implements a member
 * (a TypeScript object literal's function value), or the type that holds it
 * (its container, or a Go method's receiver type) implements an interface or
 * trait with a member of the target's name. The calls link to the declared
 * member; to the target they are possible, never definite. Where only the
 * name of a Rust trait is known, or nothing proves that a library path is
 * the one the call names, they match by name only.
 */
function interfaceCalls(
  store: SqliteGraphStore,
  target: GraphSymbol,
  limit: number,
): PossibleCall[] {
  if (limit <= 0) return [];
  const found = new Map<string, PossibleCall>();
  const add = (links: readonly GraphLink[], matchKind: PossibleMatch) => {
    for (const link of links)
      if (found.size < limit && !found.has(link.id))
        found.set(link.id, { link, matchKind });
  };
  const seen = new Set<string>([target.id]);
  const callsOf = (
    member: string,
    matchKind: PossibleMatch = "interface-method",
  ) => {
    if (seen.has(member) || found.size >= limit) return;
    seen.add(member);
    // A call of an interface's member or the target's (`m: Shelf | Drawer`)
    // leads to the target for certain, and takes no room here.
    for (let read = 0, most = limit; ; most = Math.min(2 * most, MOST_READ)) {
      const calls = graphStore.callLinks(store, member, "incoming", most);
      add(
        calls.slice(read).filter((call) => !leadsTo(call, target.id)),
        matchKind,
      );
      read = calls.length;
      if (found.size >= limit || read < most || most === MOST_READ) return;
    }
  };
  // The library traits rust-analyzer named, by their last name, that have a
  // member of the target's name, each with that member's path.
  const libraryTraits = (path: string) => {
    const name = `${traitName(path)}::${target.name}`;
    return graphStore
      .libraryMembers(store, name)
      .filter((one) => one.evidence === "toolchain-declaring-path")
      .map((one): [LibraryTarget, string] => [
        { ...one, symbol: one.symbol!.slice(0, -target.name.length - 2) },
        one.symbol!,
      ]);
  };
  for (const member of answeredMembers(store, target)) callsOf(member);
  const pairs = heldImplements(store, target);
  const named = new Set<string>();
  // An impl a macro call makes is no symbol: its method's identity names it.
  const written = /\bimpl\b(.*?) for /.exec(target.identity)?.[1];
  if (!pairs.length && written) named.add(traitName(written));
  const byName: (() => void)[] = [];
  for (const pair of pairs) {
    const library = pair.libraries?.[0];
    if (pair.module !== "rust" || implemented(pair).length) continue;
    if (!library?.symbol) named.add(traitName(pair.targetName));
    else
      for (const [trait, member] of libraryTraits(library.symbol)) {
        const same = isDeclaredTrait(library, trait, target.name);
        if (same === false) continue;
        const uses = () =>
          add(
            graphStore.traitMethodUses(store, trait.unit, member, limit),
            same ? "interface-method" : "name-only",
          );
        if (same) uses();
        else byName.push(uses);
      }
  }
  for (const uses of byName) uses();
  for (const name of named) {
    for (const trait of graphStore.findSymbols(store, { name, kind: "trait" }))
      if (trait.module === target.module)
        for (const member of membersOf(store, trait.id, target))
          callsOf(member.id, "name-only");
    for (const [trait, member] of libraryTraits(name))
      add(
        graphStore.traitMethodUses(store, trait.unit, member, limit),
        "name-only",
      );
  }
  return [...found.values()];
}
