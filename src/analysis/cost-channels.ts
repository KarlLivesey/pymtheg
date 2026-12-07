// SPDX-License-Identifier: MIT
// How many values the branches of a parallel block can send on a channel:
// the bound of every loop that receives from it.
import { blocks, type Expr, type Stmt } from "../language/ast.js";
import { add, constant, maximum, multiply, type Cost } from "./cost.js";

/** The channels `body` sends on, nested blocks included. */
export function sentChannels(body: readonly Stmt[]): Set<string> {
  const names = new Set<string>();
  const visit = (statements: readonly Stmt[]): void => {
    for (const s of statements) {
      if (s.kind === "send") names.add(s.channel);
      for (const b of blocks(s)) visit(b);
    }
  };
  visit(body);
  return names;
}

/**
 * At most how many sends on `channel` running `body` makes: one per send,
 * times the iterations of each loop around it, the larger branch of a
 * choice. Only the statements of `body` send on a flow's channel: a channel
 * is never passed to a call. `size` sizes a loop's count expression.
 */
export function sendsTo(
  channel: string,
  body: readonly Stmt[],
  size: (e: Expr) => Cost,
): Cost {
  let total: Cost = constant(0n);
  for (const s of body) {
    if (s.kind === "send") {
      if (s.channel === channel) total = add(total, constant(1n));
      continue;
    }
    const inner = blocks(s).map((b) => sendsTo(channel, b, size));
    if (inner.every(none)) continue;
    switch (s.kind) {
      case "for":
      case "retry":
        total = add(total, multiply(size(s.count), inner[0]!));
        break;
      case "while":
        total = add(
          total,
          multiply(
            s.bound
              ? size(s.bound)
              : { kind: "unknown", reason: "while loop without a bound" },
            inner[0]!,
          ),
        );
        break;
      case "if":
      case "match":
        total = add(total, maximum(...inner));
        break;
      default:
        total = add(total, ...inner);
    }
  }
  return total;
}

const none = (c: Cost) => c.kind === "constant" && c.value === 0n;

