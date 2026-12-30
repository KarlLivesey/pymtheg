// SPDX-License-Identifier: MIT
/**
 * Flow, rule and machine bodies lowered from the typed IR for scaffold
 * emitters. Every name is already classified (local, variant, callable,
 * machine state), so emitters write target syntax without semantic choices.
 */
import { contractExpression } from "./expression.js";
import { formatDuration } from "../language/lexer.js";
import { CLOCK_EVENT, timeMachine } from "../behaviour/machine-time.js";
import type { Callable, Expr, Machine, Stmt } from "../language/ast.js";
import { assignedNames, blocks, nodeKey, wildcard } from "../language/ast.js";
import {
  callable,
  memberType,
  typeKey,
  variants,
  type ProjectIR,
  type Type,
} from "../semantic/core.js";
import {
  hasUnknown,
  implementsInterface,
  mapParts,
  substitute,
} from "../semantic/core-types.js";
import { holdsInterface } from "../semantic/core-interfaces.js";
import { mapBuiltin } from "../semantic/core-maps.js";
import { setBuiltin } from "../semantic/core-sets.js";
import { stringBuiltin } from "../semantic/core-strings.js";
import type { ContractType } from "./document.js";
import { preludeFile } from "../semantic/prelude.js";

export type ContractExpr =
  | { kind: "literal"; value: boolean | string | null }
  | { kind: "integer"; value: string }
  /** A duration literal, in whole milliseconds. */
  | { kind: "duration"; ms: string }
  | { kind: "local"; name: string }
  /** A machine's own state variable, read from the current state. */
  | { kind: "state"; name: string }
  /** `recordId`: the record declaring the field, when it is a record. */
  | { kind: "field"; base: ContractExpr; name: string; recordId?: string }
  | { kind: "count"; base: ContractExpr }
  /**
   * A built-in Map operation: `Map()`, get, insert, remove or size. `map`
   * is its map type; `get` builds the built-in Option union `option`.
   */
  | {
      kind: "map";
      op: "empty" | "get" | "insert" | "remove" | "size";
      receiver?: ContractExpr;
      args: ContractExpr[];
      map?: Extract<ContractType, { kind: "map" }>;
      option?: { unionId: string; unionArgs?: ContractType[] };
    }
  /** A String's length in Unicode code points. */
  | { kind: "length"; base: ContractExpr }
  /** A built-in Set operation: `Set()`, has, insert, remove or size. */
  | {
      kind: "set";
      op: "empty" | "has" | "insert" | "remove" | "size";
      receiver?: ContractExpr;
      args: ContractExpr[];
      /** The set's element type, when known (targets key sets by it). */
      element?: ContractType;
    }
  /** A built-in String operation: startsWith, endsWith, contains (Bools)
   * or slice(from, to), on code points, failing outside the String. */
  | {
      kind: "text";
      op: keyof typeof stringBuiltin;
      receiver?: ContractExpr;
      args: ContractExpr[];
    }
  /** A list element, or in a machine an indexed state's element. Outside
   * a machine every target fails at run time on a position outside the
   * list, as the design's checks and runs do. */
  | { kind: "index"; base: ContractExpr; index: ContractExpr }
  /** `xs[from..to]`, failing at run time outside the list, as `index`. */
  | {
      kind: "slice";
      base: ContractExpr;
      from: ContractExpr | null;
      to: ContractExpr | null;
    }
  | {
      kind: "call";
      symbolId: string;
      args: ContractExpr[];
      /** Of a generic one: what its type parameters stand for in this call,
       * and so what each argument is asked to be. */
      typeArgs?: ContractType[];
      argTypes?: ContractType[];
    }
  /** A value of implementing type `type` used as interface `interface`. */
  | {
      kind: "implementation";
      value: ContractExpr;
      typeId: string;
      interfaceId: string;
    }
  /**
   * `unionId`: the union declaring the variant (absent for `Ok`);
   * `result`: the value is a Result, so an error variant is its Err side.
   */
  | {
      kind: "variant";
      name: string;
      payload: ContractExpr | null;
      unionId?: string;
      /** What the payload is asked to be, of a generic union. */
      payloadType?: ContractType;
      /** Type arguments of a generic union. */
      unionArgs?: ContractType[];
      result?: true;
    }
  | {
      kind: "record";
      symbolId: string;
      /** Type arguments of a generic record. */
      args?: ContractType[];
      /** `type`: what the field is asked to be, of a generic record. */
      fields: { name: string; value: ContractExpr; type?: ContractType }[];
      /** `..base`: the record the unset fields are copied from. */
      base?: ContractExpr;
    }
  | { kind: "list"; items: ContractExpr[]; type?: ContractType }
  /** `if` used as a value; `type` is the value's type. */
  | {
      kind: "if";
      test: ContractExpr;
      yes: ContractExpr;
      no: ContractExpr;
      type: ContractType;
    }
  /** `match` used as a value, with arms shaped as in a match statement. */
  | {
      kind: "match";
      value: ContractExpr;
      changing?: ContractType;
      result?: true;
      arms: {
        tag: string;
        binding: string | null;
        unionId?: string;
        unionArgs?: ContractType[];
        payload?: ContractType;
        value: ContractExpr;
      }[];
      type: ContractType;
    }
  | { kind: "unary"; op: "!" | "-"; expr: ContractExpr }
  /** The smaller or larger of two machine integers (`min`/`max`). */
  | {
      kind: "extreme";
      op: "min" | "max";
      left: ContractExpr;
      right: ContractExpr;
    }
  | {
      kind: "binary";
      op: string;
      left: ContractExpr;
      right: ContractExpr;
      /** `==`/`!=` on records, unions or lists compare by value. */
      structural?: true;
      /** Integer operands (Int or Nat). */
      numeric?: true;
      /** String operands of an ordering, compared by code point. */
      text?: true;
      /** `+` joining two Strings. */
      concat?: true;
      /** `+` joining two lists: the left's elements, then the right's. */
      listConcat?: true;
      /** Duration operands: signed whole milliseconds, so `a - b` may be
       * negative. */
      duration?: true;
    }
  | {
      kind: "quantifier";
      op: "all" | "any";
      binder: string;
      /** A list's elements, or the indices below a count. */
      over: "list" | "count";
      size: ContractExpr;
      body: ContractExpr;
      /** The list's element type (`over: "list"`). */
      element?: ContractType;
    }
  /** `item in list`; `structural` when elements compare as values. `element`:
   * what the list is of, and so what the item is written as. */
  | {
      kind: "member";
      item: ContractExpr;
      list: ContractExpr;
      structural?: true;
      element?: ContractType;
      /** Integer elements (arbitrary precision outside machines). */
      numeric?: true;
    }
  /** A ranged integer (`type U8 = Nat in 0..255;`): `value`, which fails
   * before any later step when it is outside `min`..`max`. */
  | {
      kind: "inRange";
      value: ContractExpr;
      min: string;
      max: string;
      /** What fails, for the message: `The result of +`. */
      what: string;
      name: string;
    }
  | { kind: "unknown"; reason: string };
export type ContractStatement =
  | {
      kind: "let";
      name: string;
      type: ContractType;
      value: ContractExpr;
      /** A `let mut` local that later assignments replace. */
      mutable?: true;
    }
  | { kind: "assign"; name: string; value: ContractExpr }
  | {
      kind: "call";
      symbolId: string;
      /** A method call: the interface or implementing value it is made on. */
      receiver?: ContractExpr;
      args: ContractExpr[];
      typeArgs?: ContractType[];
      argTypes?: ContractType[];
      binding: string | null;
      /** The result carries an outcome tag (a union or Result). */
      tagged: boolean;
    }
  | {
      kind: "if";
      test: ContractExpr;
      yes: ContractStatement[];
      no: ContractStatement[];
    }
  | {
      kind: "match";
      value: ContractExpr;
      /** The declared type of a local that can be given another value. */
      changing?: ContractType;
      /** The matched value is a Result. */
      result?: true;
      arms: {
        tag: string;
        binding: string | null;
        body: ContractStatement[];
        /** The union declaring the arm's variant (absent for `Ok`). */
        unionId?: string;
        /** Type arguments of a generic union. */
        unionArgs?: ContractType[];
        payload?: ContractType;
      }[];
    }
  | {
      kind: "for";
      name: string;
      /** `channel`: receives until the channel is closed and drained. */
      over: "count" | "list" | "channel";
      source: ContractExpr;
      body: ContractStatement[];
      element?: ContractType;
    }
  /** Repeats while `test` holds; past `bound` iterations it fails. */
  | {
      kind: "while";
      test: ContractExpr;
      bound?: ContractExpr;
      body: ContractStatement[];
    }
  /** Up to `count` attempts; another while the last call's tag is `outcome`. */
  | {
      kind: "retry";
      count: ContractExpr;
      outcome: string;
      /** The wait before each later attempt: `base`, doubling, at most
       * `cap`; `text` describes it for a note. */
      backoff?: { base: ContractExpr; cap?: ContractExpr; text: string };
      /** No attempt starts once `limit` has passed since the first. */
      within?: { limit: ContractExpr; text: string };
      body: ContractStatement[];
    }
  /** Calls that run at once; their bindings are used after all finish. */
  | {
      kind: "parallel";
      calls: Extract<ContractStatement, { kind: "call" }>[];
      /** `parallel for`: one call per element of `source`, read once;
       * the call's binding is Ok or the first failing call's error. */
      each?: {
        name: string;
        over: "count" | "list";
        source: ContractExpr;
        element?: ContractType;
      };
    }
  | { kind: "return"; value: ContractExpr }
  | { kind: "assert"; value: ContractExpr }
  /** Ownership bookkeeping (own, move, transition) kept as a comment. */
  | { kind: "note"; text: string }
  /** A path the design's checks rule out; it fails if ever run. */
  | { kind: "unreachable"; reason: string }
  /** `let q: Channel<T> = channel(n)`: a flow's own bounded queue of at
   * most `capacity` values of `element`. */
  | {
      kind: "channel";
      name: string;
      element: ContractType;
      capacity: ContractExpr;
    }
  /** The branch blocks of a parallel block: each runs its statements at
   * once with the others; the block ends when every branch has. A branch
   * changes no outer local and does not leave the flow. */
  | { kind: "branches"; branches: ContractStatement[][] }
  /** Puts `value` in the channel, waiting while it is full. */
  | { kind: "send"; channel: string; value: ContractExpr }
  /** No more sends; receivers end once it is drained. */
  | { kind: "close"; channel: string }
  /** Takes one value, waiting while the channel is empty and open: `name`
   * is the built-in Option `option`, Some(value) or None once the channel
   * is closed and drained. */
  | ({ kind: "recv" } & ChannelReceive)
  /** Waits until one arm's channel operation can go on, then runs one. */
  | {
      kind: "select";
      arms: ((
        | ({ op: "recv" } & ChannelReceive)
        | { op: "send"; channel: string; value: ContractExpr }
      ) & { body: ContractStatement[] })[];
    }
  | { kind: "unknown"; reason: string };
/** A receive into `name`, an `option` (the built-in Option of `element`). */
export interface ChannelReceive {
  channel: string;
  name: string;
  element: ContractType;
  option: { unionId: string; unionArgs?: ContractType[] };
}
export interface ContractBody {
  statements: ContractStatement[];
  cancel?: ContractStatement[];
}
export interface ContractMachine {
  symbolId: string;
  name: string;
  /** A timed machine counts time in whole steps of `stepMs` (`clock`):
   * `event` is the clock tick, called once per step by the caller (the
   * machine reads no clock), and every Duration and timer is in steps. */
  clock?: { stepMs: string; event: string };
  /** Why the machine is not emitted; its lists are then empty. */
  unsupported?: string;
  states: {
    name: string;
    /** `Enum` state holds one of `values`, the variant names, as a string. */
    type: "Bool" | "Int" | "Nat" | "Enum";
    values?: string[];
    /** Element count of indexed state. */
    size?: string;
    /** Declared `in min..max` range of an integer state. */
    min?: string;
    max?: string;
    init: ContractExpr;
  }[];
  events: {
    name: string;
    params: { name: string; size: string }[];
    guard: ContractExpr;
    updates: { name: string; index?: ContractExpr; value: ContractExpr }[];
  }[];
  invariants: {
    name: string;
    params: { name: string; size: string }[];
    value: ContractExpr;
  }[];
}
export class BodyUnsupported extends Error {}
/** A machine member name (composed names contain `.`) as an identifier part. */
export const machineIdentifier = (name: string) =>
  name.replace(/[^A-Za-z0-9_]/g, "_");
export const fitsInt64 = (value: string) =>
  BigInt(value) < 2n ** 63n && BigInt(value) >= -(2n ** 63n);
/** Integer literals in an expression, in source order. */
function integers(e: ContractExpr): string[] {
  switch (e.kind) {
    case "integer":
      return [e.value];
    case "field":
    case "count":
      return integers(e.base);
    case "map":
    case "set":
    case "text":
      return [
        ...(e.receiver ? integers(e.receiver) : []),
        ...e.args.flatMap(integers),
      ];
    case "index":
      return [...integers(e.base), ...integers(e.index)];
    case "slice":
      return [
        ...integers(e.base),
        ...(e.from ? integers(e.from) : []),
        ...(e.to ? integers(e.to) : []),
      ];
    case "call":
      return e.args.flatMap(integers);
    case "variant":
      return e.payload ? integers(e.payload) : [];
    case "record":
      return [
        ...e.fields.flatMap((f) => integers(f.value)),
        ...(e.base ? integers(e.base) : []),
      ];
    case "list":
      return e.items.flatMap(integers);
    case "unary":
      return integers(e.expr);
    case "binary":
    case "extreme":
      return [...integers(e.left), ...integers(e.right)];
    case "quantifier":
      return [...integers(e.size), ...integers(e.body)];
    case "member":
      return [...integers(e.item), ...integers(e.list)];
    case "inRange":
      return integers(e.value);
    default:
      return [];
  }
}
/**
 * Why a duration literal cannot be written exactly in a target whose duration
 * representation (`holder`) holds at most `limit` milliseconds. Such a body
 * is withheld, never emitted with an overflowing or rounded value.
 */
export function durationRangeProblem(
  ms: string,
  limit: bigint,
  holder: string,
): string | undefined {
  return BigInt(ms) > limit
    ? `the duration ${formatDuration(BigInt(ms))} is beyond ${holder}, which holds at most ${limit}ms exactly`
    : undefined;
}
/**
 * Why a machine cannot use native signed 64-bit integer state (Go `int`,
 * Rust `i64`): a declared state range or an integer literal outside it.
 * Undefined when it fits; such a machine is withheld, never narrowed.
 */
export function machineInt64Problem(m: ContractMachine): string | undefined {
  for (const s of m.states)
    if ([s.min, s.max].some((v) => v !== undefined && !fitsInt64(v)))
      return `machine state ${s.name} range exceeds int64`;
  const literal = [
    ...m.states.map((s) => s.init),
    ...m.events.flatMap((e) => [
      e.guard,
      ...e.updates.flatMap((u) => [...(u.index ? [u.index] : []), u.value]),
    ]),
    ...m.invariants.map((i) => i.value),
  ]
    .flatMap(integers)
    .find((v) => !fitsInt64(v));
  return literal === undefined
    ? undefined
    : `machine literal ${literal} exceeds int64`;
}
/**
 * One unique target field name per machine state, from `transform` of its
 * identifier form; later collisions get a counter, as record fields do.
 */
export function machineFields(
  states: readonly { name: string }[],
  transform: (name: string) => string,
  reserved: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const taken = new Set<string>(),
    fields = new Map<string, string>();
  for (const s of states) {
    let start = transform(machineIdentifier(s.name));
    if (reserved.has(start)) start += "_value";
    let field = start;
    for (let n = 2; taken.has(field); n++) field = start + n;
    taken.add(field);
    fields.set(s.name, field);
  }
  return fields;
}

/** The built-in collection operation a call target names, if any. */
function builtinCall(
  target: string | null | undefined,
):
  | { kind: "map"; op: keyof typeof mapBuiltin }
  | { kind: "set"; op: keyof typeof setBuiltin }
  | { kind: "text"; op: keyof typeof stringBuiltin }
  | undefined {
  const find = <T extends Record<string, string>>(table: T) =>
    (Object.keys(table) as (keyof T)[]).find((k) => table[k] === target);
  const map = find(mapBuiltin),
    set = find(setBuiltin),
    text = find(stringBuiltin);
  return map
    ? { kind: "map", op: map }
    : set
      ? { kind: "set", op: set }
      : text
        ? { kind: "text", op: text }
        : undefined;
}
/** Lower a flow body or rule expression; throws BodyUnsupported. */
export function lowerBody(
  ir: ProjectIR,
  d: Callable,
  type: (t: Type) => ContractType,
): ContractBody | undefined {
  const info = (e: { span: Expr["span"] }) => ir.info.get(nodeKey(e.span));
  // Local types. A dotted chain shares one span, so `ir.info` holds only the
  // outermost link's type; inner links are typed from record declarations.
  const locals = new Map<string, Type>(
    d.params.flatMap((p) => {
      const t = ir.types.get(nodeKey(p.type.span));
      return t ? [[p.name, t] as const] : [];
    }),
  );
  const typeOf = (e: Expr): Type | undefined => {
    if (e.kind === "name") return locals.get(e.name) ?? info(e)?.type;
    if (e.kind !== "field") return info(e)?.type;
    const base = typeOf(e.base);
    if (
      (base?.kind === "list" && e.name === "count") ||
      ((base?.kind === "map" || base?.kind === "set") && e.name === "size")
    )
      return { kind: "primitive", name: "Nat" };
    const record = base?.kind === "nominal" ? ir.symbols.get(base.id) : null;
    const field =
      record?.kind === "type"
        ? record.fields?.find((f) => f.name === e.name)
        : undefined;
    return field && base ? memberType(ir, base, field.type) : info(e)?.type;
  };
  // Where a type holding an interface is expected (an argument, return,
  // field, variant payload or list item), a value of an implementing type
  // becomes the interface (an adapter, a trait object). Any other mismatch,
  // such as List<Impl> for List<Interface>, has no faithful form yet.
  const declared = (r: { span: Expr["span"] } | null | undefined) =>
    r ? ir.types.get(nodeKey(r.span)) : undefined;
  const adapted = (e: Expr, want: Type | undefined): ContractExpr => {
    const value = expr(e);
    if (!want || !holdsInterface(ir, want)) return value;
    const have = typeOf(e);
    if (have && typeKey(have) === typeKey(want)) return value;
    if (
      have?.kind === "nominal" &&
      want.kind === "nominal" &&
      ir.implementations?.get(want.id)?.has(have.id)
    )
      return {
        kind: "implementation",
        value,
        typeId: have.id,
        interfaceId: want.id,
      };
    throw new BodyUnsupported(
      "Using a value as an interface is not emitted in bodies yet",
    );
  };
  const callArgs = (args: { expr: Expr }[], callee: Callable) =>
    args.map((a, i) => adapted(a.expr, declared(callee.params[i]?.type)));
  const typeArguments = (at: { span: Expr["span"] }, callee: Callable) => {
    const found = ir.typeArguments.get(nodeKey(at.span)),
      args = found?.map(ofAnything);
    return args && callee.typeParams
      ? {
          // With only lists of nothing to go by, nobody knows what a T is.
          ...(found!.some(hasUnknown) ? {} : { typeArgs: args.map(type) }),
          argTypes: callee.params.map((p) =>
            type(
              substitute(
                ir.types.get(nodeKey(p.type.span))!,
                callee.id,
                callee.typeParams!,
                args,
              ),
            ),
          ),
        }
      : {};
  };
  const payloadType = (t: Type | undefined, name: string) => {
    if (t?.kind === "result" && name === "Ok") return t.ok;
    const union = t?.kind === "result" ? t.error : t;
    const d = union?.kind === "nominal" ? ir.symbols.get(union.id) : undefined;
    return d?.kind === "type"
      ? declared(d.variants.find((v) => v.name === name)?.payload)
      : undefined;
  };
  /** Names of which TypeScript can hold less possible than their type says,
   * of those bound last: one that is given another value, that was written out
   * where it was bound, or that was matched on before. */
  const narrowed = new Set<string>();
  /** Names of a list of nothing (`let e = [];`): each use says of what. */
  const nothings = new Map<string, Expr>();
  const bind = (
    name: string | null,
    t: Type | null | undefined,
    isNarrowed = false,
  ) => {
    if (!name) return;
    nothings.delete(name);
    if (t) locals.set(name, t);
    if (isNarrowed) narrowed.add(name);
    else narrowed.delete(name);
  };
  /** Whether TypeScript reads the type of a value off how it is written. */
  const isWrittenOut = (e: Expr) =>
    !["name", "call", "field", "index"].includes(e.kind);
  /** Said of what is matched on, where it is such a local. */
  const changing = (e: Expr): { changing?: ContractType } => {
    const t = e.kind === "name" && narrowed.has(e.name) ? typeOf(e) : undefined;
    return t ? { changing: type(t) } : {};
  };
  /** The same, of a statement: what comes after it, or is in its arms, finds
   * the local narrowed. */
  const matchedOn = (e: Expr) => {
    const said = changing(e);
    if (e.kind === "name") narrowed.add(e.name);
    return said;
  };
  /** Whether it is a list of nothing, or of such lists. */
  const isOfNothing = (e: Expr): boolean =>
    e.kind === "list" && e.items.every(isOfNothing);
  /** Of what a list of nothing is where nothing says it makes no difference,
   * but Go and Rust have to be told something. */
  const ofAnything = (t: Type): Type =>
    t.kind === "error"
      ? { kind: "primitive", name: "Bool" }
      : mapParts(t, ofAnything);
  /** `e`, a list of nothing, as a list of the type `t`. */
  const nothing = (e: Expr, t: Type): ContractExpr => ({
    kind: "list",
    items:
      e.kind === "list" && t.kind === "list"
        ? e.items.map((item) => nothing(item, t.element))
        : [],
    type: type(t),
  });
  /** The union declaring variant `name` of a value of type `t`. */
  const owner = (t: Type | undefined, name: string) => {
    const union = t?.kind === "result" ? (name === "Ok" ? null : t.error) : t;
    return {
      ...(union?.kind === "nominal" ? { unionId: union.id } : {}),
      ...(union?.kind === "nominal" && union.args?.length
        ? { unionArgs: union.args.map(type) }
        : {}),
      ...(t?.kind === "result" ? { result: true as const } : {}),
    };
  };
  const isGeneric = (t: Type | undefined): boolean =>
    t?.kind === "result"
      ? isGeneric(t.error)
      : t?.kind === "nominal" && !!t.args?.length;
  const payloadAsked = (t: Type | undefined, name: string) => {
    const payload = t && isGeneric(t) && variants(ir, t).get(name);
    return payload ? { payloadType: type(payload) } : {};
  };
  /** Match arms with a wildcard expanded into one arm per outcome it
   * covers, so emitters only ever see named outcomes. */
  const outcomeArms = <A extends { tag: string }>(
    t: Type | undefined,
    arms: A[],
  ): A[] => {
    const named = new Set(arms.map((a) => a.tag)),
      tags = t ? [...variants(ir, t).keys()] : [];
    return arms.flatMap((a) =>
      a.tag === wildcard
        ? tags.filter((tag) => !named.has(tag)).map((tag) => ({ ...a, tag }))
        : [a],
    );
  };
  /** An arm's union, type arguments and payload; binds its payload name. */
  const armShape = (
    t: Type | undefined,
    a: { tag: string; binding: string | null },
  ) => {
    const payload = t ? variants(ir, t).get(a.tag) : undefined,
      { unionId, unionArgs } = owner(t, a.tag);
    bind(a.binding, payload);
    return {
      ...(unionId ? { unionId } : {}),
      ...(unionArgs ? { unionArgs } : {}),
      ...(payload ? { payload: type(payload) } : {}),
    };
  };
  /** A map operation's map type and, for `get`, the Option it builds. */
  const mapFacts = (t: Type | undefined, option: Type | undefined) => {
    if (t?.kind === "set") return { element: type(t.element) };
    if (t?.kind !== "map") return {};
    const union = option ? owner(option, "Some") : undefined;
    return {
      map: { kind: "map" as const, key: type(t.key), value: type(t.value) },
      ...(union?.unionId
        ? {
            option: {
              unionId: union.unionId,
              ...(union.unionArgs ? { unionArgs: union.unionArgs } : {}),
            },
          }
        : {}),
    };
  };
  const isText = (t: Type | undefined) =>
    t?.kind === "primitive" && t.name === "String";
  const numeric = (t: Type | undefined) =>
    t?.kind === "primitive" && (t.name === "Int" || t.name === "Nat");
  const record = (e: Extract<Expr, { kind: "field" }>) => {
    const base = typeOf(e.base),
      d = base?.kind === "nominal" ? ir.symbols.get(base.id) : undefined;
    return d?.kind === "type" && d.fields ? { recordId: d.id } : {};
  };
  const listType = (e: Expr) => {
    const t = info(e)?.type;
    return t && t.kind !== "error" ? { type: type(t) } : {};
  };
  /** `value` checked against `range` (`inRange`), or as it is. */
  const ranged = (
    value: ContractExpr,
    range: { min: bigint; max: bigint; name: string } | undefined,
    what: string,
  ): ContractExpr =>
    range
      ? {
          kind: "inRange",
          value,
          min: String(range.min),
          max: String(range.max),
          what,
          name: range.name,
        }
      : value;
  /** A ranged arithmetic result is checked against its range. */
  const expr = (e: Expr): ContractExpr => {
    const out = plain(e),
      t = info(e)?.type;
    return e.kind === "binary" &&
      ["+", "-", "*", "/", "%"].includes(e.op) &&
      t?.kind === "primitive"
      ? ranged(out, t.range, `The result of ${e.op}`)
      : out;
  };
  const plain = (e: Expr): ContractExpr => {
    const empty = isOfNothing(e)
        ? e
        : e.kind === "name"
          ? nothings.get(e.name)
          : undefined,
      of = empty && info(e)?.type;
    if (empty && of?.kind === "list") return nothing(empty, ofAnything(of));
    switch (e.kind) {
      case "literal":
        if (e.duration && typeof e.value === "bigint")
          return { kind: "duration", ms: String(e.value) };
        return typeof e.value === "bigint"
          ? { kind: "integer", value: String(e.value) }
          : { kind: "literal", value: e.value };
      case "name":
        return info(e)?.local
          ? { kind: "local", name: e.name }
          : {
              kind: "variant",
              name: e.name,
              payload: null,
              ...owner(info(e)?.type, e.name),
            };
      case "field":
        if (e.name === "size") {
          const base = typeOf(e.base),
            kind = base?.kind;
          if (kind === "map" || kind === "set")
            return {
              kind,
              op: "size",
              receiver: expr(e.base),
              args: [],
              ...mapFacts(base, undefined),
            };
        }
        return e.name === "count" && typeOf(e.base)?.kind === "list"
          ? { kind: "count", base: expr(e.base) }
          : e.name === "length" && isText(typeOf(e.base))
            ? { kind: "length", base: expr(e.base) }
            : { kind: "field", base: expr(e.base), name: e.name, ...record(e) };
      case "index":
        return { kind: "index", base: expr(e.base), index: expr(e.index) };
      case "slice":
        return {
          kind: "slice",
          base: expr(e.base),
          from: e.from && expr(e.from),
          to: e.to && expr(e.to),
        };
      case "call": {
        const target = info(e)?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        const builtin = builtinCall(target);
        if (builtin) {
          const dot = e.name.indexOf("."),
            local = dot > 0 ? e.name.slice(0, dot) : null,
            result = info(e)?.type;
          return {
            ...builtin,
            ...(e.receiver
              ? { receiver: expr(e.receiver) }
              : local
                ? { receiver: { kind: "local", name: local } }
                : {}),
            args: e.args.map((a) => expr(a.expr)),
            ...(builtin.kind === "map" || builtin.kind === "set"
              ? mapFacts(
                  e.receiver
                    ? typeOf(e.receiver)
                    : local
                      ? locals.get(local)
                      : result,
                  builtin.op === "get" ? result : undefined,
                )
              : {}),
          };
        }
        if (callee && callable(callee))
          return {
            kind: "call",
            symbolId: callee.id,
            args: callArgs(e.args, callee),
            ...typeArguments(e, callee),
          };
        if (e.args.length > 1)
          throw new BodyUnsupported(`Unresolved call ${e.name}`);
        return {
          kind: "variant",
          name: e.name,
          payload: e.args[0]
            ? adapted(e.args[0].expr, payloadType(info(e)?.type, e.name))
            : null,
          ...owner(info(e)?.type, e.name),
          ...payloadAsked(info(e)?.type, e.name),
        };
      }
      case "record": {
        const t = info(e)?.type;
        if (t?.kind !== "nominal")
          throw new BodyUnsupported(`Unresolved record ${e.name}`);
        const decl = ir.symbols.get(t.id);
        return {
          kind: "record",
          symbolId: t.id,
          ...(t.args?.length ? { args: t.args.map(type) } : {}),
          fields: e.fields.map((f) => {
            const at =
              decl?.kind === "type"
                ? decl.fields?.find((x) => x.name === f.name)?.type
                : undefined;
            return {
              name: f.name,
              value: adapted(f.value, declared(at)),
              ...(at && t.args?.length
                ? { type: type(memberType(ir, t, at)) }
                : {}),
            };
          }),
          ...(e.base ? { base: expr(e.base) } : {}),
        };
      }
      case "list": {
        const t = info(e)?.type;
        return {
          kind: "list",
          items: e.items.map((item) =>
            adapted(item, t?.kind === "list" ? t.element : undefined),
          ),
          ...listType(e),
        };
      }
      case "unary":
        return { kind: "unary", op: e.op as "!" | "-", expr: expr(e.expr) };
      case "binary": {
        const operand = typeOf(e.left);
        // Durations add, subtract and compare in every target; scaling one
        // by an arbitrary-precision count has no common form yet.
        if (
          e.op === "*" &&
          [operand, typeOf(e.right)].some(
            (t) => t?.kind === "primitive" && t.name === "Duration",
          )
        )
          throw new BodyUnsupported(
            "Multiplying a duration by a count is not emitted yet",
          );
        if (e.op === "in") {
          const over = typeOf(e.right);
          return {
            kind: "member",
            item: expr(e.left),
            list: expr(e.right),
            ...(operand?.kind !== "primitive" ? { structural: true } : {}),
            ...(over?.kind === "list" && !hasUnknown(over)
              ? { element: type(over.element) }
              : {}),
            ...(numeric(operand) ? { numeric: true as const } : {}),
          };
        }
        return {
          kind: "binary",
          op: e.op,
          left: expr(e.left),
          right: expr(e.right),
          ...(["==", "!="].includes(e.op) && operand?.kind !== "primitive"
            ? { structural: true as const }
            : {}),
          ...(numeric(operand) ? { numeric: true as const } : {}),
          ...(isText(operand) && ["<", "<=", ">", ">="].includes(e.op)
            ? { text: true as const }
            : {}),
          ...(isText(operand) && e.op === "+" ? { concat: true as const } : {}),
          ...(operand?.kind === "list" && e.op === "+"
            ? { listConcat: true as const }
            : {}),
          ...(operand?.kind === "primitive" && operand.name === "Duration"
            ? { duration: true as const }
            : {}),
        };
      }
      case "quantifier": {
        const over = typeOf(e.binder.size),
          size = expr(e.binder.size);
        bind(
          e.binder.name,
          over?.kind === "list"
            ? over.element
            : { kind: "primitive", name: "Nat" },
          isWrittenOut(e.binder.size),
        );
        return {
          kind: "quantifier",
          op: e.op,
          binder: e.binder.name,
          over: over?.kind === "list" ? "list" : "count",
          size,
          body: expr(e.body),
          ...(over?.kind === "list" ? { element: type(over.element) } : {}),
        };
      }
      case "unknown":
        return { kind: "unknown", reason: e.reason };
      case "if": {
        const t = typeOf(e);
        if (!t) throw new BodyUnsupported("Untyped conditional expression");
        return {
          kind: "if",
          test: expr(e.test),
          yes: expr(e.yes),
          no: expr(e.no),
          type: type(t),
        };
      }
      case "match": {
        const t = typeOf(e),
          scrutinee = typeOf(e.expr);
        if (!t) throw new BodyUnsupported("Untyped match expression");
        return {
          kind: "match",
          value: expr(e.expr),
          ...changing(e.expr),
          ...(scrutinee?.kind === "result" ? { result: true as const } : {}),
          arms: outcomeArms(scrutinee, e.arms).map((a) => {
            const { unionId, unionArgs, payload } = armShape(scrutinee, a);
            return {
              tag: a.tag,
              binding: a.binding,
              ...(unionId ? { unionId } : {}),
              ...(unionArgs ? { unionArgs } : {}),
              ...(payload ? { payload } : {}),
              value: expr(a.value),
            };
          }),
          type: type(t),
        };
      }
    }
  };
  /** A receive from `channel` into `name`, bound to the built-in Option of
   * the channel's element. */
  const receive = (channel: string, name: string): ChannelReceive => {
    const t = locals.get(channel);
    const option = ir.declarations.find(
      (x) => x.span.file === preludeFile && x.name === "Option",
    );
    if (t?.kind !== "channel" || !option)
      throw new BodyUnsupported(`Unknown channel ${channel}`);
    const value: Type = { kind: "nominal", id: option.id, args: [t.element] };
    bind(name, value);
    return {
      channel,
      name,
      element: type(t.element),
      option: { unionId: option.id, unionArgs: [type(t.element)] },
    };
  };
  /** `let e = [];` is no statement of the output: of what `e` is can differ
   * from use to use, so each has the list written out. */
  const keepsNothing = (s: Stmt): boolean => {
    if (s.kind !== "let" || s.type || s.mutable || !isOfNothing(s.expr))
      return false;
    const t = typeOf(s.expr);
    if (!t || !hasUnknown(t)) return false;
    bind(s.name, null);
    locals.delete(s.name);
    nothings.set(s.name, s.expr);
    return true;
  };
  /**
   * A block's statements. `let x = r?;` becomes a match on the Result `r`
   * whose Ok arm binds `x` and holds the rest of the block, and whose every
   * error arm returns that error as the flow's own result: the same outcome
   * a `?` passes on, built in the flow's result type (its error union may
   * be another that holds the same variants).
   */
  const block = (body: Stmt[]): ContractStatement[] => {
    // What is found out in a block is known in it alone.
    const outside = [...known],
      made = lines(body);
    known.clear();
    for (const [name, held] of outside) known.set(name, held);
    return made;
  };
  const lines = (body: Stmt[]): ContractStatement[] => {
    const at = body.findIndex((s) => s.kind === "try");
    if (at < 0)
      return body.flatMap((s) => (keepsNothing(s) ? [] : statement(s)));
    const s = body[at] as Extract<Stmt, { kind: "try" }>;
    return [
      ...lines(body.slice(0, at)),
      passOn(s.expr, s.name, () => lines(body.slice(at + 1))),
    ];
  };
  /**
   * A match on the Result `e` that passes its error on as the flow's own
   * result: each error arm returns that variant built in the flow's result
   * type, whose error union may be another holding the same variants. The
   * Ok arm binds `name` and runs `ok` (`?`), or, with no name, returns the
   * Ok value when the flow's Ok type is the same and is otherwise
   * unreachable (`propagate` of a value that holds an error there).
   */
  /** A local name not yet taken, from `base`. */
  const fresh = (base: string) => {
    let local = base;
    while (locals.has(local)) local += "_";
    return local;
  };
  /** Variant `tag` of the flow's result, with payload `binding`. */
  const resultVariant = (
    tag: string,
    binding: string | null,
  ): ContractExpr => ({
    kind: "variant",
    name: tag,
    payload: binding ? { kind: "local", name: binding } : null,
    ...owner(declared(d.result), tag),
  });
  /** Inside an arm of a match on a local: the arm's tag and payload
   * binding, so a `propagate` of that local knows which error it holds. It
   * ends as in the check: a block that gives the local another value may not
   * have run, and a loop may have run it before. */
  const known = new Map<string, { tag: string; binding: string | null }>();
  /** Whether `body` propagates the local `name`. */
  const propagates = (body: Stmt[], name: string): boolean =>
    body.some(
      (s) =>
        (s.kind === "propagate" &&
          s.expr.kind === "name" &&
          s.expr.name === name) ||
        blocks(s).some((b) => propagates(b, name)),
    );
  const passOn = (
    e: Expr,
    name: string | null,
    ok?: () => ContractStatement[],
  ): ContractStatement => {
    const t = typeOf(e),
      result = declared(d.result);
    if (t?.kind !== "result" || result?.kind !== "result")
      throw new BodyUnsupported("? needs a Result value in a Result flow");
    const variant = resultVariant;
    // The check has found whether an Ok can come here, and that it fits. One
    // of another type is known not to come.
    const isError =
      ir.onlyErrors.has(nodeKey(e.span)) &&
      typeKey(t.ok) !== typeKey(result.ok);
    if (!ok && !isError && implementsInterface(ir, t.ok, result.ok))
      throw new BodyUnsupported(
        "Passing a value on as an interface is not emitted in bodies yet",
      );
    const okBinding = name ?? (isError ? null : fresh("passed"));
    const okShape = armShape(t, { tag: "Ok", binding: okBinding });
    const okBody: ContractStatement[] = ok
      ? ok()
      : isError
        ? [
            {
              kind: "unreachable",
              reason: "propagate passes on an error, and this value holds one",
            },
          ]
        : [{ kind: "return", value: variant("Ok", okBinding) }];
    const errors = [...variants(ir, t.error)].map(([tag, payload]) => {
      const binding = payload ? fresh(`${name ?? "passed"}Error`) : null;
      return {
        tag,
        binding,
        ...armShape(t, { tag, binding }),
        body: [{ kind: "return" as const, value: variant(tag, binding) }],
      };
    });
    return {
      kind: "match",
      value: expr(e),
      ...matchedOn(e),
      result: true,
      arms: [
        { tag: "Ok", binding: okBinding, ...okShape, body: okBody },
        ...errors,
      ],
    };
  };
  const statement = (s: Stmt): ContractStatement => {
    const within = s.kind === "assign" ? [] : [...assignedNames([s])],
      forget = () => within.forEach((name) => known.delete(name));
    if (s.kind === "while" || s.kind === "for" || s.kind === "retry") forget();
    const made = lowered(s);
    forget();
    return made;
  };
  const lowered = (s: Stmt): ContractStatement => {
    switch (s.kind) {
      case "parallel": {
        if (s.body.some((b) => b.kind === "branch"))
          return {
            kind: "branches",
            branches: s.body.map((b) =>
              b.kind === "branch"
                ? block(b.body)
                : (() => {
                    throw new BodyUnsupported("A parallel block mixes kinds");
                  })(),
            ),
          };
        let each: Extract<ContractStatement, { kind: "parallel" }>["each"];
        if (s.each) {
          // A count's index is a plain Nat, as the checker binds it.
          const t = typeOf(s.each.count),
            element: Type | undefined =
              t?.kind === "list"
                ? t.element
                : { kind: "primitive", name: "Nat" },
            source = expr(s.each.count);
          bind(s.each.name, element);
          each = {
            name: s.each.name,
            over: t?.kind === "list" ? "list" : "count",
            source,
            ...(element ? { element: type(element) } : {}),
          };
        }
        return {
          kind: "parallel",
          ...(each ? { each } : {}),
          calls: s.body.map((b) => {
            const call = statement(b);
            if (call.kind !== "call")
              throw new BodyUnsupported("A parallel branch is one call");
            return call;
          }),
        };
      }
      case "let": {
        const t = s.type ? ir.types.get(nodeKey(s.type.span)) : typeOf(s.expr);
        if (!t) throw new BodyUnsupported(`Untyped local ${s.name}`);
        if (t.kind === "channel") {
          // `channel(n)`: the capacity is the call's argument.
          const capacity =
            s.expr.kind === "call" && s.expr.args[0]
              ? expr(s.expr.args[0].expr)
              : undefined;
          if (!capacity) throw new BodyUnsupported("A channel without a size");
          bind(s.name, t);
          return {
            kind: "channel",
            name: s.name,
            element: type(t.element),
            capacity,
          };
        }
        // A typed let's conversion to a ranged type is checked.
        const from = typeOf(s.expr),
          fromRange = from?.kind === "primitive" ? from.range : undefined,
          range = t.kind === "primitive" ? t.range : undefined;
        const value = ranged(
          expr(s.expr),
          range &&
            !(
              fromRange &&
              fromRange.min >= range.min &&
              fromRange.max <= range.max
            )
            ? range
            : undefined,
          `The value converted to ${range?.name ?? ""}`,
        );
        bind(
          s.name,
          t,
          s.mutable ||
            s.expr.kind === "name" ||
            isWrittenOut(s.expr) ||
            value.kind === "variant",
        );
        return {
          kind: "let",
          name: s.name,
          type: type(t),
          value,
          ...(s.mutable ? { mutable: true as const } : {}),
        };
      }
      case "assign": {
        // A new value: a variant without a payload is known from here on
        // (`r = Late`); what a match arm knew of any other value is not.
        const t = typeOf(s.expr);
        if (
          s.expr.kind === "name" &&
          !locals.has(s.expr.name) &&
          t &&
          variants(ir, t).get(s.expr.name) === null
        )
          known.set(s.name, { tag: s.expr.name, binding: null });
        else known.delete(s.name);
        return { kind: "assign", name: s.name, value: expr(s.expr) };
      }
      case "invoke": {
        const target = info(s)?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        if (!callee || !callable(callee))
          throw new BodyUnsupported(`Unresolved call ${s.name}`);
        // `recv.m(...)`: a method call on the receiver, through its interface
        // or on a value of an implementing type.
        const receiver = callee.member
          ? s.name.slice(0, s.name.indexOf("."))
          : null;
        if (receiver !== null && !locals.has(receiver))
          throw new BodyUnsupported(`Unresolved receiver ${receiver}`);
        // On a value of an implementing type the call goes through the
        // interface, so every target makes it the same way.
        const viaImpl = receiver !== null && ir.symbols.get(callee.member!.of);
        const iface =
          viaImpl && viaImpl.kind === "impl"
            ? ir.types.get(nodeKey(viaImpl.interfaceSpan))
            : undefined;
        const receiverType =
          receiver !== null ? locals.get(receiver) : undefined;
        const on: ContractExpr | undefined =
          receiver === null
            ? undefined
            : iface?.kind === "nominal" && receiverType?.kind === "nominal"
              ? {
                  kind: "implementation",
                  value: { kind: "local", name: receiver },
                  typeId: receiverType.id,
                  interfaceId: iface.id,
                }
              : { kind: "local", name: receiver };
        const t = info(s)?.type,
          args = callArgs(s.args, callee);
        bind(s.binding, t);
        return {
          kind: "call",
          symbolId: callee.id,
          ...(on ? { receiver: on } : {}),
          args,
          ...typeArguments(s, callee),
          binding: s.binding,
          tagged: !!t && variants(ir, t).size > 0,
        };
      }
      case "if":
        return {
          kind: "if",
          test: expr(s.test),
          yes: block(s.yes),
          no: block(s.no),
        };
      case "match": {
        const t = typeOf(s.expr);
        // A local matched here holds the arm's variant within the arm; an
        // arm that propagates it binds its payload to pass on.
        const name =
          s.expr.kind === "name" && info(s.expr)?.local ? s.expr.name : null;
        return {
          kind: "match",
          value: expr(s.expr),
          ...matchedOn(s.expr),
          ...(t?.kind === "result" ? { result: true as const } : {}),
          arms: outcomeArms(t, s.arms).map((a) => {
            const payload = t ? variants(ir, t).get(a.tag) : undefined;
            const binding =
              a.binding ??
              (name && payload && propagates(a.body, name)
                ? fresh(`${name}Value`)
                : null);
            const shape = armShape(t, { tag: a.tag, binding });
            const outer = name ? known.get(name) : undefined;
            if (name) known.set(name, { tag: a.tag, binding });
            const body = block(a.body);
            if (name && outer) known.set(name, outer);
            else if (name) known.delete(name);
            return { tag: a.tag, binding, ...shape, body };
          }),
        };
      }
      case "for": {
        const t = typeOf(s.count);
        if (t?.kind === "channel") {
          bind(s.name, t.element);
          return {
            kind: "for",
            name: s.name,
            over: "channel",
            source: expr(s.count),
            element: type(t.element),
            body: block(s.body),
          };
        }
        // A count's index is a plain Nat, as the checker binds it.
        const element: Type | undefined =
          t?.kind === "list" ? t.element : { kind: "primitive", name: "Nat" };
        bind(s.name, element, isWrittenOut(s.count));
        return {
          kind: "for",
          name: s.name,
          over: t?.kind === "list" ? "list" : "count",
          source: expr(s.count),
          ...(element ? { element: type(element) } : {}),
          body: block(s.body),
        };
      }
      case "while":
        return {
          kind: "while",
          test: expr(s.test),
          ...(s.bound ? { bound: expr(s.bound) } : {}),
          body: block(s.body),
        };
      case "retry":
        return {
          kind: "retry",
          count: expr(s.count),
          outcome: s.outcome,
          ...(s.within
            ? {
                within: {
                  limit: expr(s.within.expr),
                  text: contractExpression(s.within.expr),
                },
              }
            : {}),
          ...(s.backoff
            ? {
                backoff: {
                  base: expr(s.backoff.base),
                  ...(s.backoff.cap ? { cap: expr(s.backoff.cap) } : {}),
                  text: `wait ${contractExpression(s.backoff.base)}${s.backoff.cap ? `, doubling up to ${contractExpression(s.backoff.cap)}` : ", doubling"}, before each later attempt`,
                },
              }
            : {}),
          body: block(s.body),
        };
      case "return":
      case "propagate": {
        // A Result of another type passes its error on, as `?` does.
        const t = typeOf(s.expr),
          result = declared(d.result);
        if (
          t?.kind === "result" &&
          result?.kind === "result" &&
          typeKey(t) !== typeKey(result)
        ) {
          // Inside an error arm of a match on it, its variant is known.
          const at =
            s.expr.kind === "name" ? known.get(s.expr.name) : undefined;
          if (at && at.tag !== "Ok")
            return { kind: "return", value: resultVariant(at.tag, at.binding) };
          return passOn(s.expr, null);
        }
        return { kind: "return", value: adapted(s.expr, declared(d.result)) };
      }
      case "assert":
        return { kind: "assert", value: expr(s.expr) };
      case "own":
        return { kind: "note", text: `own ${s.name}: ${s.resource}` };
      case "move":
        return { kind: "note", text: `move ${s.name}` };
      case "transition":
        return { kind: "note", text: `transition ${s.name} -> ${s.state}` };
      case "unknown":
        return { kind: "unknown", reason: s.reason };
      case "try":
        // Lowered by `block`, with the rest of its block.
        throw new BodyUnsupported("? outside a block");
      case "send":
        return { kind: "send", channel: s.channel, value: expr(s.value) };
      case "close":
        return { kind: "close", channel: s.channel };
      case "recv":
        return { kind: "recv", ...receive(s.channel, s.name) };
      case "select":
        return {
          kind: "select",
          arms: s.arms.map((arm) => {
            const head =
              arm.op === "recv"
                ? { op: "recv" as const, ...receive(arm.channel, arm.name) }
                : {
                    op: "send" as const,
                    channel: arm.channel,
                    value: expr(arm.value),
                  };
            return { ...head, body: block(arm.body) };
          }),
        };
      case "branch":
        throw new BodyUnsupported("A branch outside a parallel block");
    }
  };
  if (d.kind === "op") return undefined;
  if (d.expr) return { statements: [{ kind: "return", value: expr(d.expr) }] };
  if (!d.body) return undefined;
  return {
    statements: block(d.body),
    ...(d.cancel ? { cancel: block(d.cancel) } : {}),
  };
}

/** Lower a self-contained machine; throws BodyUnsupported for composition.
 * A timed machine is lowered as checking counts it (machine-time.ts): time
 * in whole clock steps, timers that stop at one past their bound, and the
 * clock tick as an event of its own. */
export function lowerMachine(source: Machine): ContractMachine {
  const m = source.clock ? timeMachine(source) : source;
  const params = new Map((m.params ?? []).map((p) => [p.name, p.value]));
  const states = new Set(m.states.map((s) => s.name));
  // Enum variant names. Data lowering turns most into strings already; one
  // inside a quantifier (not expanded here) is still a name, which checking
  // resolved to a variant.
  const variants = new Set(m.states.flatMap((s) => s.values ?? []));
  const size = (e: Expr): string => {
    if (e.kind === "literal" && typeof e.value === "bigint")
      return String(e.value);
    if (e.kind === "name" && params.has(e.name))
      return String(params.get(e.name));
    throw new BodyUnsupported("A size is an integer or a machine parameter");
  };
  const expr = (e: Expr, locals: ReadonlySet<string>): ContractExpr => {
    switch (e.kind) {
      case "literal":
        return typeof e.value === "bigint"
          ? { kind: "integer", value: String(e.value) }
          : { kind: "literal", value: e.value };
      case "name":
        if (locals.has(e.name)) return { kind: "local", name: e.name };
        if (params.has(e.name))
          return { kind: "integer", value: String(params.get(e.name)) };
        if (states.has(e.name)) return { kind: "state", name: e.name };
        if (variants.has(e.name)) return { kind: "literal", value: e.name };
        throw new BodyUnsupported(`Unknown machine name ${e.name}`);
      case "index":
        return {
          kind: "index",
          base: expr(e.base, locals),
          index: expr(e.index, locals),
        };
      case "quantifier":
        return {
          kind: "quantifier",
          op: e.op,
          binder: e.binder.name,
          over: "count",
          size: { kind: "integer", value: size(e.binder.size) },
          body: expr(e.body, new Set([...locals, e.binder.name])),
        };
      case "unary":
        return {
          kind: "unary",
          op: e.op as "!" | "-",
          expr: expr(e.expr, locals),
        };
      case "binary":
        return {
          kind: "binary",
          op: e.op,
          left: expr(e.left, locals),
          right: expr(e.right, locals),
        };
      case "call":
        if ((e.name === "min" || e.name === "max") && e.args.length === 2)
          return {
            kind: "extreme",
            op: e.name,
            left: expr(e.args[0]!.expr, locals),
            right: expr(e.args[1]!.expr, locals),
          };
        throw new BodyUnsupported(`Unsupported machine call ${e.name}`);
      default:
        throw new BodyUnsupported(
          e.kind === "field"
            ? `Machine ${m.name} reads a field that is not machine state`
            : `Unsupported machine expression ${e.kind}`,
        );
    }
  };
  const none = new Set<string>();
  const binders = (ps: { name: string; size: Expr }[] | undefined) =>
    (ps ?? []).map((p) => ({ name: p.name, size: size(p.size) }));
  // The clock tick advances every timer by one step, stopping at one past
  // its bound ("more than the bound"): one update per timer, and one per
  // element of an indexed timer.
  const clockTick = (e: Machine["events"][number]) => ({
    name: e.name,
    params: [],
    guard: expr(e.guard, none),
    updates: source.states
      .filter((t) => t.timer)
      .flatMap((t) => {
        const limit: ContractExpr = {
          kind: "integer",
          value: String(m.states.find((x) => x.name === t.name)!.max),
        };
        const state: ContractExpr = { kind: "state", name: t.name };
        const advance = (current: ContractExpr): ContractExpr => ({
          kind: "extreme",
          op: "min",
          left: {
            kind: "binary",
            op: "+",
            left: current,
            right: { kind: "integer", value: "1" },
          },
          right: limit,
        });
        return t.size
          ? Array.from({ length: Number(size(t.size)) }, (_, i) => {
              const index: ContractExpr = { kind: "integer", value: String(i) };
              return {
                name: t.name,
                index,
                value: advance({ kind: "index", base: state, index }),
              };
            })
          : [{ name: t.name, value: advance(state) }];
      }),
  });
  return {
    symbolId: m.id,
    name: m.name,
    ...(source.clock
      ? {
          clock: {
            stepMs: String(source.clock.step),
            event: CLOCK_EVENT,
          },
        }
      : {}),
    states: m.states.map((s) => {
      if (!s.values && !["Bool", "Int", "Nat"].includes(s.type.name))
        throw new BodyUnsupported(
          `Unsupported machine state type ${s.type.name}`,
        );
      return {
        name: s.name,
        ...(s.values
          ? { type: "Enum" as const, values: s.values }
          : { type: s.type.name as "Bool" | "Int" | "Nat" }),
        ...(s.size ? { size: size(s.size) } : {}),
        ...(s.min !== null ? { min: String(s.min) } : {}),
        ...(s.max !== null ? { max: String(s.max) } : {}),
        init: expr(s.init, none),
      };
    }),
    events: m.events.map((e) => {
      if (source.clock && e.name === CLOCK_EVENT) return clockTick(e);
      const params = binders(e.params),
        locals = new Set(params.map((p) => p.name));
      for (const u of e.updates)
        if (!states.has(u.name))
          throw new BodyUnsupported(`Unknown machine state ${u.name}`);
      return {
        name: e.name,
        params,
        guard: expr(e.guard, locals),
        updates: e.updates.map((u) => ({
          name: u.name,
          ...(u.index ? { index: expr(u.index, locals) } : {}),
          value: expr(u.expr, locals),
        })),
      };
    }),
    invariants: m.invariants.map((i) => {
      const params = binders(i.params);
      return {
        name: i.name,
        params,
        value: expr(i.expr, new Set(params.map((p) => p.name))),
      };
    }),
  };
}
