// SPDX-License-Identifier: MIT
import type ts from "typescript";
import type { CheckerStopSite } from "./checker-bound.js";

type ReadKind =
  | "seed"
  | "declaration-symbol"
  | "declaration"
  | "binding-input"
  | "destructuring-type"
  | "destructuring-property";
type Sites = Map<number, Set<string>>;

// A session rebuild preserves the snapshot's source positions. Remember
// stops by traversal phase and syntax site, without keeping the old checker.
const stops = new WeakMap<object, Sites>();
const checkerSites = new WeakMap<ts.TypeChecker, Sites>();

export function rememberTaintStop(session: object, stop: CheckerStopSite) {
  let sites = stops.get(session);
  if (!sites) stops.set(session, (sites = new Map<number, Set<string>>()));
  let at = sites.get(stop.position);
  if (!at) sites.set(stop.position, (at = new Set()));
  if (at.has(stop.key)) return false;
  at.add(stop.key);
  return true;
}

export function setTaintRetrySites(session: object, checker: ts.TypeChecker) {
  const sites = stops.get(session);
  if (sites) checkerSites.set(checker, sites);
}

/** The walk's current read, checked against the stops of its session. */
export interface TaintRetry {
  readonly skips: Sites | undefined;
  node: ts.Node | undefined;
  kind: ReadKind | undefined;
}

export function createTaintRetry(checker: ts.TypeChecker): TaintRetry {
  return { skips: checkerSites.get(checker), node: undefined, kind: undefined };
}

export function enterTaintRead(
  retry: TaintRetry,
  kind: ReadKind,
  node: ts.Node,
): boolean {
  retry.node = node;
  retry.kind = kind;
  const at = retry.skips?.get(node.pos);
  return !!at?.has(readKey(retry, node));
}

export function leaveTaintRead(retry: TaintRetry) {
  retry.node = undefined;
}

export function taintReadSite(retry: TaintRetry): CheckerStopSite | undefined {
  const node = retry.node;
  if (node) return { position: node.pos, key: readKey(retry, node) };
  return undefined;
}

function readKey(retry: TaintRetry, node: ts.Node) {
  return JSON.stringify([
    retry.kind,
    node.getSourceFile().fileName,
    node.end,
    node.kind,
  ]);
}
