// SPDX-License-Identifier: MIT
import type ts from "typescript";

const WEAK_RESULT = 1;
const CARRIES_WEAK_CAUSE = 2;
const EDGE_VARIANTS = 4;

type VisitDependency = (
  destination: ts.Symbol,
  weakResult: boolean,
  carriesWeakCause: boolean,
) => void;

/** Reverse dependencies in insertion order, including repeats for budgeting. */
export class TaintDependencies {
  private readonly destinations: ts.Symbol[] = [];
  private readonly edges = new Map<ts.Symbol, number | number[]>();
  private count = 0;

  get size(): number {
    return this.count;
  }

  destination(symbol: ts.Symbol): number {
    return this.destinations.push(symbol) - 1;
  }

  add(
    dependency: ts.Symbol,
    destination: number,
    weakResult: boolean,
    carriesWeakCause: boolean,
  ): void {
    const edge =
      destination * EDGE_VARIANTS +
      (weakResult ? WEAK_RESULT : 0) +
      (carriesWeakCause ? CARRIES_WEAK_CAUSE : 0);
    // A member of an instantiated generic type also depends through the
    // symbol on its declaration. One reference adds one edge per distinct key.
    const keys = new Set([dependency]);
    for (const declaration of dependency.declarations ?? []) {
      const declared = (declaration as { symbol?: ts.Symbol }).symbol;
      if (declared) keys.add(declared);
    }
    for (const key of keys) {
      const previous = this.edges.get(key);
      if (Array.isArray(previous)) previous.push(edge);
      else
        this.edges.set(key, previous === undefined ? edge : [previous, edge]);
      this.count++;
    }
  }

  forEach(dependency: ts.Symbol, visit: VisitDependency): void {
    const edges = this.edges.get(dependency);
    if (edges === undefined) return;
    if (typeof edges === "number") this.visit(edges, visit);
    else for (const edge of edges) this.visit(edge, visit);
  }

  private visit(edge: number, visit: VisitDependency): void {
    visit(
      this.destinations[Math.floor(edge / EDGE_VARIANTS)]!,
      (edge & WEAK_RESULT) !== 0,
      (edge & CARRIES_WEAK_CAUSE) !== 0,
    );
  }
}
