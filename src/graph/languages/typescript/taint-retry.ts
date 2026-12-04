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

export class TaintRetry {
  private readonly skips: Sites | undefined;
  private node: ts.Node | undefined;
  private kind: ReadKind | undefined;

  constructor(checker: ts.TypeChecker) {
    this.skips = checkerSites.get(checker);
  }

  enter(kind: ReadKind, node: ts.Node): boolean {
    this.node = node;
    this.kind = kind;
    const at = this.skips?.get(node.pos);
    return !!at?.has(this.key(node));
  }

  leave() {
    this.node = undefined;
  }

  site(): CheckerStopSite | undefined {
    const node = this.node;
    if (node) return { position: node.pos, key: this.key(node) };
    return undefined;
  }

  private key(node: ts.Node) {
    return JSON.stringify([
      this.kind,
      node.getSourceFile().fileName,
      node.end,
      node.kind,
    ]);
  }
}
