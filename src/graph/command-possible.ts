// SPDX-License-Identifier: MIT
import type { GraphLink, GraphSymbol } from "./types.js";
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
  const found: PossibleCall[][] = targets.map(() => []);
  let open = targets.length;
  const wanted = (i: number) => found[i]!.length < limit;
  const hints = graphStore.unresolvedCallHints(store, targets, kinds, wanted);
  if (limit > 0)
    for (const row of hints) {
      for (const i of row.targets) {
        const matchKind = possibleMatch(row.link, targets[i]!, kinds);
        if (!matchKind) continue;
        found[i]!.push({ link: row.link, matchKind });
        if (found[i]!.length >= limit) open--;
      }
      if (!open) break;
    }
  if (kinds === undefined || kinds.includes("calls"))
    targets.forEach((target, i) => {
      for (const link of interfaceCalls(
        store,
        target,
        limit - found[i]!.length,
      ))
        found[i]!.push({ link, matchKind: "interface-method" });
    });
  return found;
}

/**
 * Calls of a declared member the target may answer at run time, through an
 * `implements` link in any language: the target itself implements a member
 * (a TypeScript object literal's function value), or the type that holds it
 * (its container, or a Go method's receiver type) implements an interface or
 * trait with a member of the target's name. The calls link to the declared
 * member; to the target they are possible, never definite.
 */
function interfaceCalls(
  store: SqliteGraphStore,
  target: GraphSymbol,
  limit: number,
): GraphLink[] {
  const found: GraphLink[] = [];
  if (limit <= 0) return found;
  const seen = new Set<string>([target.id]);
  // Every symbol an `implements` link names (one target or a set; a Go
  // structural match keeps the interface in its data).
  const implemented = (link: GraphLink) =>
    [
      link.targetId ?? "",
      ...link.candidates.map((candidate) => candidate.id),
      text(object(link.data).interfaceId),
    ].filter(Boolean);
  // Adds the calls of `member`; true when the limit is reached.
  const callsOf = (member: string): boolean => {
    if (seen.has(member)) return false;
    seen.add(member);
    for (const call of graphStore.callLinks(
      store,
      member,
      "incoming",
      limit - found.length,
    )) {
      found.push(call);
      if (found.length >= limit) return true;
    }
    return false;
  };
  for (const pair of graphStore.outgoing(store, target.id, "implements"))
    for (const member of implemented(pair)) if (callsOf(member)) return found;
  const holders = [
    ...graphStore
      .incoming(store, target.id, "contains")
      .map((link) => link.sourceId),
    ...graphStore
      .outgoing(store, target.id, "receiver")
      .map((link) => link.targetId),
  ].filter((id): id is string => !!id);
  for (const holder of new Set(holders))
    for (const pair of graphStore.outgoing(store, holder, "implements"))
      for (const declared of implemented(pair))
        for (const member of graphStore.outgoing(store, declared, "contains")) {
          const method = member.targetId
            ? graphStore.getSymbol(store, member.targetId)
            : undefined;
          if (method?.name === target.name && callsOf(method.id)) return found;
        }
  return found;
}
