// SPDX-License-Identifier: MIT
// List machine state, lowered to the scalar states the engines check.
// `state w: List<E> max N = init;` becomes N element slots `w[0]`..`w[N-1]`
// and its length `w.count` in 0..N. A slot at or past the length holds the
// element's default (false, the range's lowest value, the first variant), so
// a list has one representation. The list is read as `w.count` and `x in w`,
// and changed only as a flow changes a list: `w = w + [x];` appends,
// `w = w[1..];` removes the first element. An append is one event instance
// per length below N; a removal needs a first element. Each has a named
// obligation that it is not reached where it cannot be done: `w within max N
// (event)`, `w not empty (event)`; one its guard settles at every length is
// proved before any search (machine-list-proof.ts). The slots, the event instances and the
// terms `x in w` becomes (copied into each instance of its event) count
// against EXPANSION_LIMIT, as index expansion's do. Runs after composition
// (names are resolved) and before index expansion (binders are still bound).
import type { Expr, Machine } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { machineValue, type ProjectIR } from "../semantic/core-types.js";
import { EXPANSION_LIMIT, ExpansionError } from "./machine-expand.js";
import { holdsAtEveryLength } from "./machine-list-proof.js";

type State = Machine["states"][number];
type Event = Machine["events"][number];
type Update = Event["updates"][number];
interface List {
  most: bigint;
  empty: Expr;
}

const slot = (list: string, k: bigint) => `${list}[${k}]`;
const counted = (list: string) => `${list}.count`;

export function listMachine(ir: ProjectIR, m: Machine): Machine {
  const lists = new Map<string, List>();
  const states: State[] = [];
  let spent = 0;
  const spend = (n: bigint | number, span: Expr["span"]): void => {
    spent += Number(n);
    if (spent > EXPANSION_LIMIT)
      throw new ExpansionError(
        `Machine ${m.name}'s List state lowers to more than ${EXPANSION_LIMIT} element slots, event instances and x in w terms, the most a machine is checked with; lower its max`,
        span,
      );
  };
  for (const { length, ...s } of m.states) {
    if (!length) {
      states.push(s);
      continue;
    }
    const type = ir.types.get(nodeKey(s.type.span)),
      elementRef = s.type.args[0],
      element =
        type?.kind === "list" ? machineValue(ir, type.element, true) : null;
    if (!element || !elementRef || s.size)
      throw new ExpansionError(
        "List state holds Bool, Int, Nat or enum values and is not indexed",
        s.span,
      );
    const span = s.span,
      most = length.max;
    const empty: Expr = {
      kind: "literal",
      value:
        element.kind === "bool"
          ? false
          : element.kind === "enum"
            ? element.values[0]!
            : (s.min ?? 0n),
      span,
    };
    if (s.init.kind !== "list" || BigInt(s.init.items.length) > most)
      throw new ExpansionError(
        `List state ${s.name} starts as a list of at most ${most} elements, for example []`,
        s.init.span,
      );
    const items = s.init.items;
    spend(most + 1n, length.span);
    lists.set(s.name, { most, empty });
    for (let k = 0n; k < most; k++)
      states.push({
        ...s,
        name: slot(s.name, k),
        type: elementRef,
        init: items[Number(k)] ?? empty,
      });
    states.push({
      name: counted(s.name),
      type: { name: "Nat", args: [], span: length.span },
      min: 0n,
      max: most,
      init: { kind: "literal", value: BigInt(items.length), span },
      span,
    });
  }
  if (!lists.size) return m;
  const refuse = (name: string, span: Expr["span"]): never => {
    throw new ExpansionError(
      `List state ${name} is read as ${name}.count or x in ${name}, and changed by ${name} = ${name} + [x] or ${name} = ${name}[1..]`,
      span,
    );
  };
  const name = (n: string, span: Expr["span"]): Expr => ({
    kind: "name",
    name: n,
    span,
  });
  const lit = (value: bigint, span: Expr["span"]): Expr => ({
    kind: "literal",
    value,
    span,
  });
  const binary = (op: string, left: Expr, right: Expr): Expr => ({
    kind: "binary",
    op,
    left,
    right,
    span: right.span,
  });
  const all = (op: "&&" | "||", terms: Expr[], span: Expr["span"]): Expr =>
    terms.length
      ? terms.reduce((left, right) => binary(op, left, right))
      : { kind: "literal", value: op === "&&", span };
  /** `x in w`: some element below the length is x. */
  const member = (x: Expr, list: string, span: Expr["span"]): Expr => {
    const terms: Expr[] = [];
    spend(lists.get(list)!.most, span);
    for (let k = 0n; k < lists.get(list)!.most; k++)
      terms.push(
        binary(
          "&&",
          binary(">", name(counted(list), span), lit(k, span)),
          binary("==", name(slot(list, k), span), x),
        ),
      );
    return all("||", terms, span);
  };
  const listName = (e: Expr): string | undefined =>
    e.kind === "name" && lists.has(e.name) ? e.name : undefined;
  function read(e: Expr): Expr {
    switch (e.kind) {
      case "name":
        return lists.has(e.name) ? refuse(e.name, e.span) : e;
      case "field": {
        const list = listName(e.base);
        if (list)
          return e.name === "count"
            ? name(counted(list), e.span)
            : refuse(list, e.span);
        return { ...e, base: read(e.base) };
      }
      case "binary": {
        const list = e.op === "in" ? listName(e.right) : undefined;
        if (list) return member(read(e.left), list, e.span);
        return { ...e, left: read(e.left), right: read(e.right) };
      }
      case "unary":
        return { ...e, expr: read(e.expr) };
      case "if":
        return { ...e, test: read(e.test), yes: read(e.yes), no: read(e.no) };
      case "index":
        return { ...e, base: read(e.base), index: read(e.index) };
      case "quantifier":
        return { ...e, body: read(e.body) };
      case "record":
        return {
          ...e,
          fields: e.fields.map((f) => ({ ...f, value: read(f.value) })),
        };
      case "call":
        return {
          ...e,
          args: e.args.map((a) => ({ ...a, expr: read(a.expr) })),
        };
      case "slice":
      case "list":
        return listName(e.kind === "slice" ? e.base : e)
          ? refuse(listName(e.kind === "slice" ? e.base : e)!, e.span)
          : e;
      default:
        return e;
    }
  }
  const obligations: Machine["invariants"] = [];
  const events: Event[] = [];
  for (const ev of m.events) {
    const before = spent;
    const guard = read(ev.guard);
    const guardTerms = spent - before;
    // Each way the event's list changes go: its conditions, its updates.
    let ways: { conditions: Expr[]; updates: Update[] }[] = [
      { conditions: [], updates: [] },
    ];
    const reached = (holds: Expr, label: string, list: string) => {
      const expr = binary(
        "||",
        { kind: "unary", op: "!", expr: guard, span: guard.span },
        holds,
      );
      const proved = holdsAtEveryLength(
        expr,
        counted(list),
        lists.get(list)!.most,
      );
      obligations.push({
        name: `${label} (${ev.name})`,
        ...(ev.params?.length ? { params: ev.params } : {}),
        expr,
        span: holds.span,
        ...(proved
          ? {
              proof: `the event's guard rules it out at every length 0..${lists.get(list)!.most} of ${list}, whatever its elements`,
            }
          : {}),
      });
    };
    for (const u of ev.updates) {
      const list = lists.get(u.name);
      if (!list) {
        const update: Update = {
          ...u,
          ...(u.index ? { index: read(u.index) } : {}),
          expr: read(u.expr),
        };
        ways = ways.map((w) => ({ ...w, updates: [...w.updates, update] }));
        continue;
      }
      const span = u.span,
        count = name(counted(u.name), span);
      const e = u.expr;
      if (
        !u.index &&
        e.kind === "binary" &&
        e.op === "+" &&
        listName(e.left) === u.name &&
        e.right.kind === "list" &&
        e.right.items.length === 1
      ) {
        // Append: written at the slot the length names.
        const item = read(e.right.items[0]!);
        reached(
          binary("<", count, lit(list.most, span)),
          `${u.name} within max ${list.most}`,
          u.name,
        );
        ways = ways.flatMap((w) =>
          Array.from({ length: Number(list.most) }, (_, i) => {
            const k = BigInt(i);
            return {
              conditions: [...w.conditions, binary("==", count, lit(k, span))],
              updates: [
                ...w.updates,
                { ...u, name: slot(u.name, k), expr: item },
                { ...u, name: counted(u.name), expr: lit(k + 1n, span) },
              ],
            };
          }),
        );
      } else if (
        !u.index &&
        e.kind === "slice" &&
        listName(e.base) === u.name &&
        e.from?.kind === "literal" &&
        e.from.value === 1n &&
        e.to === null
      ) {
        // Remove the first: every slot takes the next one's value.
        reached(
          binary(">", count, lit(0n, span)),
          `${u.name} not empty`,
          u.name,
        );
        const shifted: Update[] = [];
        for (let k = 0n; k < list.most; k++)
          shifted.push({
            ...u,
            name: slot(u.name, k),
            expr:
              k + 1n < list.most
                ? name(slot(u.name, k + 1n), span)
                : list.empty,
          });
        shifted.push({
          ...u,
          name: counted(u.name),
          expr: binary("-", count, lit(1n, span)),
        });
        ways = ways.map((w) => ({
          conditions: [...w.conditions, binary(">", count, lit(0n, span))],
          updates: [...w.updates, ...shifted],
        }));
      } else refuse(u.name, u.span);
    }
    // Each instance is an event; each after the first copies the guard.
    spend(ways.length + (ways.length - 1) * guardTerms, ev.span);
    for (const w of ways)
      events.push({
        ...ev,
        name: w.conditions.length
          ? `${ev.name} when ${w.conditions.map(text).join(" && ")}`
          : ev.name,
        guard: all("&&", [guard, ...w.conditions], ev.span),
        updates: w.updates,
      });
  }
  return {
    ...m,
    states,
    events,
    invariants: [
      ...m.invariants.map((i) => ({ ...i, expr: read(i.expr) })),
      ...obligations,
    ],
    ...(m.clock?.guard
      ? { clock: { ...m.clock, guard: read(m.clock.guard) } }
      : {}),
    ...(m.liveness
      ? {
          liveness: m.liveness.map((l) => ({
            ...l,
            ...(l.after ? { after: read(l.after) } : {}),
            expr: read(l.expr),
          })),
        }
      : {}),
  };
}
/** `w.count == 2`, for an event instance's name. */
function text(e: Expr): string {
  return e.kind === "binary" &&
    e.left.kind === "name" &&
    e.right.kind === "literal"
    ? `${e.left.name} ${e.op} ${String(e.right.value)}`
    : "…";
}
