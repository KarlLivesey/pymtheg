// SPDX-License-Identifier: MIT
/**
 * TypeScript source for lowered flow and rule bodies and for machines. The
 * value shapes follow the TypeScript scaffold: Nat/Int are bigint, a union
 * or Result value is `{ tag, value? }`, a record is an object keyed by its
 * source field names, Unit is undefined.
 */
import {
  durationRangeProblem,
  machineFields,
  machineIdentifier,
} from "./body.js";
import type {
  ContractBody,
  ContractExpr,
  ContractMachine,
  ContractStatement,
  ChannelReceive,
} from "./body.js";
import type { ContractType } from "./document.js";

/** Helper functions a body may need, emitted once per file. */
export const typeScriptHelpers = {
  // A ranged integer (`type U8 = Nat in 0..255;`) fails before any later
  // step when it leaves its range.
  pymthegInRange: [
    "function pymthegInRange(value: bigint, min: bigint, max: bigint, what: string): bigint {",
    "  if (value < min || value > max)",
    "    throw new RangeError(`${what} is ${value}, outside ${min}..${max}`);",
    "  return value;",
    "}",
  ],
  pymthegEqual: [
    "function pymthegEqual(a: unknown, b: unknown): boolean {",
    "  if (a === b) return true;",
    '  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;',
    // A Map has no own keys; compare its entries (keys are scalars).
    "  if (a instanceof Map || b instanceof Map) {",
    "    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;",
    "    for (const [k, v] of a) if (!b.has(k) || !pymthegEqual(v, b.get(k))) return false;",
    "    return true;",
    "  }",
    // Nor has a Set; its elements are scalars.
    "  if (a instanceof Set || b instanceof Set)",
    "    return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((x) => b.has(x));",
    "  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;",
    "  const keys = Object.keys(x);",
    "  return keys.length === Object.keys(y).length && keys.every((k) => pymthegEqual(x[k], y[k]));",
    "}",
  ],
  // Code-point order, as Rust and Go compare strings (JS `<` uses UTF-16 units).
  pymthegCompareText: [
    "function pymthegCompareText(a: string, b: string): number {",
    "  const x = [...a], y = [...b];",
    "  for (let i = 0; i < Math.min(x.length, y.length); i++) {",
    "    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;",
    "    if (d !== 0) return d;",
    "  }",
    "  return x.length - y.length;",
    "}",
  ],
  pymthegOpen: [
    "function pymthegOpen(reason: string): never {",
    '  throw new Error("Open decision: " + reason);',
    "}",
  ],
  // A list position outside the list fails, as it does in the design.
  pymthegAt: [
    "function pymthegAt<T>(list: readonly T[], at: bigint): T {",
    "  if (at < 0n || at >= BigInt(list.length))",
    "    throw new RangeError(`Index ${at} is outside a list of ${list.length}`);",
    "  return list[Number(at)]!;",
    "}",
  ],
  pymthegSlice: [
    "function pymthegSlice<T>(list: readonly T[], from: bigint, to: bigint = BigInt(list.length)): T[] {",
    "  if (from < 0n || from > to || to > BigInt(list.length))",
    "    throw new RangeError(`Slice ${from}..${to} is outside a list of ${list.length}`);",
    "  return list.slice(Number(from), Number(to));",
    "}",
  ],
  // A flow's bounded channel: a plain record and functions. A waiting send,
  // receive or select is woken whenever a channel it waits on changes.
  pymthegChannel: [
    "interface PymthegChannel<T> { items: T[]; capacity: number; closed: boolean; waiters: (() => void)[] }",
    "function pymthegChannel<T>(capacity: bigint): PymthegChannel<T> {",
    "  return { items: [], capacity: Number(capacity), closed: false, waiters: [] };",
    "}",
    "function pymthegChanged(c: PymthegChannel<unknown>): void {",
    "  const waiting = c.waiters;",
    "  c.waiters = [];",
    "  for (const wake of waiting) wake();",
    "}",
    "/** Whether a receive (a value queued, or closed) or a send (room, or closed) can go on. */",
    'function pymthegReady(c: PymthegChannel<unknown>, op: "recv" | "send"): boolean {',
    '  return c.closed || (op === "recv" ? c.items.length > 0 : c.items.length < c.capacity);',
    "}",
    // Woken by one channel, a wait leaves every channel it waited on.
    "function pymthegWait(channels: PymthegChannel<unknown>[]): Promise<void> {",
    "  return new Promise((resolve) => {",
    "    const wake = () => {",
    "      for (const c of channels) c.waiters = c.waiters.filter((w) => w !== wake);",
    "      resolve();",
    "    };",
    "    for (const c of channels) c.waiters.push(wake);",
    "  });",
    "}",
    "function pymthegPut<T>(c: PymthegChannel<T>, value: T): void {",
    '  if (c.closed) throw new Error("Send on a closed channel");',
    "  c.items.push(value);",
    "  pymthegChanged(c);",
    "}",
    'function pymthegTake<T>(c: PymthegChannel<T>): { tag: "Some"; value: T } | { tag: "None" } {',
    '  if (!c.items.length) return { tag: "None" };',
    "  const value = c.items.shift()!;",
    "  pymthegChanged(c);",
    '  return { tag: "Some", value };',
    "}",
    "function pymthegClose(c: PymthegChannel<unknown>): void {",
    '  if (c.closed) throw new Error("A channel is closed twice");',
    "  c.closed = true;",
    "  pymthegChanged(c);",
    "}",
    "async function pymthegSend<T>(c: PymthegChannel<T>, value: T): Promise<void> {",
    '  while (!pymthegReady(c, "send")) await pymthegWait([c]);',
    "  pymthegPut(c, value);",
    "}",
    'async function pymthegRecv<T>(c: PymthegChannel<T>): Promise<{ tag: "Some"; value: T } | { tag: "None" }> {',
    '  while (!pymthegReady(c, "recv")) await pymthegWait([c]);',
    "  return pymthegTake(c);",
    "}",
  ],
} as const;
export type TypeScriptHelper = keyof typeof typeScriptHelpers;

export interface TypeScriptScope {
  /** Output name and async-ness of a callable symbol. */
  callee: (symbolId: string) => { name: string; async: boolean } | undefined;
  /** The adapter making a value of `type` its interface `iface`. */
  adapter: (type: string, iface: string) => string | undefined;
  type: (t: ContractType) => string;
  /** Names a local must not take: reserved words and top-level names. */
  reserved: ReadonlySet<string>;
  helpers: Set<TypeScriptHelper>;
}
interface Frame {
  scope: TypeScriptScope;
  names: Map<string, string>;
  used: Set<string>;
  /** Current machine state variable, inside machine functions. */
  state?: string;
  /** Machine state name to its property name. */
  stateFields?: ReadonlyMap<string, string>;
  async: boolean;
  awaits: boolean;
  /** The flow has a retry, so every call records its outcome tag. */
  tracksTag: boolean;
  temp: number;
}
function frame(
  scope: TypeScriptScope,
  async: boolean,
  fixed: [string, string][] = [],
): Frame {
  return {
    scope,
    names: new Map(fixed),
    used: new Set([...scope.reserved, "lastTag", ...fixed.map(([, n]) => n)]),
    async,
    awaits: false,
    tracksTag: false,
    temp: 0,
  };
}
function local(f: Frame, name: string): string {
  const known = f.names.get(name);
  if (known) return known;
  const out = unique(f, name, "Value");
  f.names.set(name, out);
  return out;
}
/** `base`, else `base` + suffix + a counter, not yet used in this frame. */
function unique(f: Frame, base: string, suffix = ""): string {
  let out = base;
  for (let n = 1; f.used.has(out); n++)
    out = base + suffix + (suffix && n === 1 ? "" : String(n));
  f.used.add(out);
  return out;
}
function fresh(f: Frame, base: string): string {
  let out = base + ++f.temp;
  while (f.used.has(out)) out = base + ++f.temp;
  f.used.add(out);
  return out;
}
export class TypeScriptUnsupported extends Error {}
/**
 * An object literal key. A plain `__proto__` key sets the prototype instead
 * of creating a property, so that key is written in computed form.
 */
const objectKey = (name: string) =>
  name === "__proto__" ? `[${JSON.stringify(name)}]` : JSON.stringify(name);

function expression(f: Frame, e: ContractExpr): string {
  switch (e.kind) {
    case "inRange":
      f.scope.helpers.add("pymthegInRange");
      return `pymthegInRange(${expression(f, e.value)}, ${e.min}n, ${e.max}n, ${JSON.stringify(e.what)})`;
    case "literal":
      return e.value === null ? "undefined" : JSON.stringify(e.value);
    case "integer":
      return e.value + "n";
    case "duration": {
      // Durations are millisecond numbers: exact up to 2^53 - 1.
      const problem = durationRangeProblem(
        e.ms,
        BigInt(Number.MAX_SAFE_INTEGER),
        "a TypeScript number",
      );
      if (problem) throw new TypeScriptUnsupported(problem);
      return e.ms;
    }
    case "local":
      return local(f, e.name);
    case "state":
      if (!f.state) throw new TypeScriptUnsupported("State outside a machine");
      return `${f.state}.${f.stateFields?.get(e.name) ?? e.name}`;
    case "field":
      return `${expression(f, e.base)}.${e.name}`;
    case "count":
      return `BigInt(${expression(f, e.base)}.length)`;
    case "map": {
      const m = e.receiver ? expression(f, e.receiver) : "",
        [k, v] = e.args.map((a) => expression(f, a));
      return {
        empty: "new Map()",
        size: `BigInt(${m}.size)`,
        get: `(${m}.has(${k}) ? { tag: "Some" as const, value: ${m}.get(${k})! } : { tag: "None" as const })`,
        insert: `new Map(${m}).set(${k}, ${v})`,
        remove: `new Map([...${m}].filter(([key]) => key !== ${k}))`,
      }[e.op];
    }
    case "length":
      return `BigInt([...${expression(f, e.base)}].length)`;
    case "set": {
      const set = e.receiver ? expression(f, e.receiver) : "",
        [x] = e.args.map((a) => expression(f, a));
      return {
        empty: "new Set()",
        size: `BigInt(${set}.size)`,
        has: `${set}.has(${x})`,
        insert: `new Set(${set}).add(${x})`,
        remove: `new Set([...${set}].filter((item) => item !== ${x}))`,
      }[e.op];
    }
    case "text": {
      const s = e.receiver ? expression(f, e.receiver) : "",
        [a, b] = e.args.map((x) => expression(f, x));
      // slice: code points, failing outside the String as a list slice does.
      if (e.op === "slice") {
        f.scope.helpers.add("pymthegSlice");
        return `pymthegSlice([...${s}], ${a}, ${b}).join("")`;
      }
      return {
        startsWith: `${s}.startsWith(${a})`,
        endsWith: `${s}.endsWith(${a})`,
        contains: `${s}.includes(${a})`,
      }[e.op];
    }
    case "index":
      if (f.state)
        return `${expression(f, e.base)}[Number(${expression(f, e.index)})]`;
      f.scope.helpers.add("pymthegAt");
      return `pymthegAt(${expression(f, e.base)}, ${expression(f, e.index)})`;
    case "slice":
      f.scope.helpers.add("pymthegSlice");
      return `pymthegSlice(${[
        expression(f, e.base),
        e.from ? expression(f, e.from) : "0n",
        ...(e.to ? [expression(f, e.to)] : []),
      ].join(", ")})`;
    case "call": {
      const callee = f.scope.callee(e.symbolId);
      if (!callee) throw new TypeScriptUnsupported("Unknown callee");
      const call = `${callee.name}${generic(f, e)}(${e.args.map((a) => expression(f, a)).join(", ")})`;
      if (!callee.async) return call;
      f.awaits = true;
      return `(await ${call})`;
    }
    case "implementation": {
      const adapter = f.scope.adapter(e.typeId, e.interfaceId);
      if (!adapter) throw new TypeScriptUnsupported("Unknown implementation");
      return `${adapter}(${expression(f, e.value)})`;
    }
    case "variant":
      return e.payload
        ? `{ tag: ${JSON.stringify(e.name)}, value: ${expression(f, e.payload)} }`
        : `{ tag: ${JSON.stringify(e.name)} }`;
    case "record":
      return `{ ${[
        ...(e.base ? [`...${expression(f, e.base)}`] : []),
        ...e.fields.map(
          (x) => `${objectKey(x.name)}: ${expression(f, x.value)}`,
        ),
      ].join(", ")} }`;
    case "list":
      return `[${e.items.map((x) => expression(f, x)).join(", ")}]`;
    case "unary":
      return `(${e.op}${expression(f, e.expr)})`;
    case "extreme": {
      const left = expression(f, e.left),
        right = expression(f, e.right);
      return `(${left} ${e.op === "min" ? "<=" : ">="} ${right} ? ${left} : ${right})`;
    }
    case "binary": {
      const left = expression(f, e.left),
        right = expression(f, e.right);
      if (e.structural) {
        f.scope.helpers.add("pymthegEqual");
        return `${e.op === "!=" ? "!" : ""}pymthegEqual(${left}, ${right})`;
      }
      if (e.listConcat) return `[...${left}, ...${right}]`;
      if (e.text) {
        f.scope.helpers.add("pymthegCompareText");
        return `(pymthegCompareText(${left}, ${right}) ${e.op} 0)`;
      }
      const op = e.op === "==" ? "===" : e.op === "!=" ? "!==" : e.op;
      return `(${left} ${op} ${right})`;
    }
    case "member": {
      const item = fresh(f, "item"),
        x = expression(f, e.item);
      if (!e.structural)
        return `${expression(f, e.list)}.some((${item}) => ${item} === ${x})`;
      f.scope.helpers.add("pymthegEqual");
      return `${expression(f, e.list)}.some((${item}) => pymthegEqual(${item}, ${x}))`;
    }
    case "quantifier": {
      const index = fresh(f, "index"),
        binder = local(f, e.binder);
      if (e.over === "list")
        return `${expression(f, e.size)}.${e.op === "all" ? "every" : "some"}((${binder}) => ${expression(f, e.body)})`;
      return `Array.from({ length: Number(${expression(f, e.size)}) }, (_, ${index}) => BigInt(${index})).${e.op === "all" ? "every" : "some"}((${binder}) => ${expression(f, e.body)})`;
    }
    case "unknown":
      f.scope.helpers.add("pymthegOpen");
      return `pymthegOpen(${JSON.stringify(e.reason)})`;
    case "if":
      return `(${expression(f, e.test)} ? ${expression(f, e.yes)} : ${expression(f, e.no)})`;
    case "match": {
      // An immediately called arrow whose switch returns the arm's value.
      const awaited = f.awaits;
      f.awaits = false;
      const subject = fresh(f, "matched"),
        arms = e.arms.map(
          (a) =>
            `case ${JSON.stringify(a.tag)}: { ${a.binding ? `const ${local(f, a.binding)} = ${subject}.value; ` : ""}return ${expression(f, a.value)}; }`,
        );
      if (f.awaits)
        throw new TypeScriptUnsupported(
          "A suspending call inside a match expression",
        );
      f.awaits = awaited;
      return `((${subject}): ${f.scope.type(e.type)} => { switch (${subject}.tag) { ${arms.join(" ")} } throw new Error("Unreachable: every outcome is matched"); })(${matched(f, e)})`;
    }
  }
}
/** What a generic call is made with. TypeScript reads it off how the first
 * argument is written, which can be less: one case of an outcome, one number. */
const generic = (f: Frame, { typeArgs }: { typeArgs?: ContractType[] }) =>
  typeArgs ? `<${typeArgs.map(f.scope.type).join(", ")}>` : "";
/** What is matched on. TypeScript finds out by itself which cases of a local
 * are left where it was given another value; it is asked for all of them. */
const matched = (
  f: Frame,
  { value, changing }: { value: ContractExpr; changing?: ContractType },
) =>
  `${expression(f, value)}${changing ? ` as ${f.scope.type(changing)}` : ""}`;
const returns = (body: ContractStatement[]) => {
  const last = body.at(-1);
  return last?.kind === "return" || last?.kind === "unknown";
};
function statements(
  f: Frame,
  body: ContractStatement[],
  indent: string,
  unit: boolean,
): string[] {
  const out: string[] = [];
  const nested = (b: ContractStatement[]) =>
    statements(f, b, indent + "  ", unit);
  for (const s of body)
    switch (s.kind) {
      case "let":
        out.push(
          `${indent}${s.mutable ? "let" : "const"} ${local(f, s.name)}: ${f.scope.type(s.type)} = ${expression(f, s.value)};`,
        );
        break;
      case "assign":
        out.push(`${indent}${local(f, s.name)} = ${expression(f, s.value)};`);
        break;
      case "call": {
        const callee = f.scope.callee(s.symbolId);
        if (!callee) throw new TypeScriptUnsupported("Unknown callee");
        if (callee.async) f.awaits = true;
        const target = s.receiver
          ? `${expression(f, s.receiver)}.${callee.name}`
          : callee.name + generic(f, s);
        const call = `${callee.async ? "await " : ""}${target}(${s.args.map((a) => expression(f, a)).join(", ")})`;
        const name = s.binding
          ? local(f, s.binding)
          : f.tracksTag && s.tagged
            ? fresh(f, "outcome")
            : null;
        out.push(
          name ? `${indent}const ${name} = ${call};` : indent + call + ";",
        );
        if (f.tracksTag)
          out.push(
            `${indent}lastTag = ${s.tagged && name ? name + ".tag" : "undefined"};`,
          );
        break;
      }
      case "channel":
        f.scope.helpers.add("pymthegChannel");
        out.push(
          `${indent}const ${local(f, s.name)}: PymthegChannel<${f.scope.type(s.element)}> = pymthegChannel(${expression(f, s.capacity)});`,
        );
        break;
      case "branches":
        // Each branch is an async function; the block ends when all have.
        f.awaits = true;
        out.push(`${indent}await Promise.all([`);
        for (const branch of s.branches)
          out.push(
            `${indent}  (async () => {`,
            ...statements(f, branch, indent + "    ", unit),
            `${indent}  })(),`,
          );
        out.push(`${indent}]);`);
        break;
      case "send":
        f.awaits = true;
        out.push(
          `${indent}await pymthegSend(${local(f, s.channel)}, ${expression(f, s.value)});`,
        );
        break;
      case "close":
        out.push(`${indent}pymthegClose(${local(f, s.channel)});`);
        break;
      case "recv":
        f.awaits = true;
        out.push(
          `${indent}const ${local(f, s.name)}: ${optionType(f, s)} = await pymthegRecv(${local(f, s.channel)});`,
        );
        break;
      case "select": {
        // The first arm that can go on runs; otherwise wait for a change.
        f.awaits = true;
        const label = fresh(f, "selecting"),
          channels = [...new Set(s.arms.map((a) => local(f, a.channel)))];
        out.push(`${indent}${label}: for (;;) {`);
        for (const arm of s.arms) {
          const channel = local(f, arm.channel);
          out.push(
            `${indent}  if (pymthegReady(${channel}, "${arm.op}")) {`,
            arm.op === "recv"
              ? `${indent}    const ${local(f, arm.name)}: ${optionType(f, arm)} = pymthegTake(${channel});`
              : `${indent}    pymthegPut(${channel}, ${expression(f, arm.value)});`,
            ...statements(f, arm.body, indent + "    ", unit),
            `${indent}    break ${label};`,
            `${indent}  }`,
          );
        }
        out.push(
          `${indent}  await pymthegWait([${channels.join(", ")}]);`,
          `${indent}}`,
        );
        break;
      }
      case "parallel": {
        if (f.tracksTag)
          throw new TypeScriptUnsupported(
            "A parallel block inside a retry is not emitted yet",
          );
        if (s.each) {
          out.push(...fanOut(f, s, s.each, indent));
          break;
        }
        // Arguments are evaluated before any result is bound.
        const branches = s.calls.map((c) => {
          const callee = f.scope.callee(c.symbolId);
          if (!callee) throw new TypeScriptUnsupported("Unknown callee");
          return {
            callee,
            binding: c.binding,
            call: `${callee.name}${generic(f, c)}(${c.args.map((a) => expression(f, a)).join(", ")})`,
          };
        });
        if (branches.some((b) => b.callee.async)) {
          f.awaits = true;
          const names = branches.map((b) =>
              b.binding ? local(f, b.binding) : "",
            ),
            all = `await Promise.all([${branches.map((b) => b.call).join(", ")}])`;
          out.push(
            names.some(Boolean)
              ? `${indent}const [${names.join(", ")}] = ${all};`
              : `${indent}${all};`,
          );
        } else {
          out.push(
            `${indent}// Parallel in the design: none of these calls suspends, so they run in turn.`,
          );
          for (const b of branches)
            out.push(
              b.binding
                ? `${indent}const ${local(f, b.binding)} = ${b.call};`
                : `${indent}${b.call};`,
            );
        }
        break;
      }
      case "if":
        out.push(
          `${indent}if (${expression(f, s.test)}) {`,
          ...nested(s.yes),
          ...(s.no.length ? [`${indent}} else {`, ...nested(s.no)] : []),
          `${indent}}`,
        );
        break;
      case "match": {
        let value = matched(f, s);
        if (s.value.kind !== "local" || s.changing) {
          const temp = fresh(f, "matched");
          out.push(`${indent}const ${temp} = ${value};`);
          value = temp;
        }
        out.push(`${indent}switch (${value}.tag) {`);
        for (const arm of s.arms)
          out.push(
            `${indent}  case ${JSON.stringify(arm.tag)}: {`,
            ...(arm.binding
              ? [
                  `${indent}    const ${local(f, arm.binding)} = ${value}.value;`,
                ]
              : []),
            ...statements(f, arm.body, indent + "    ", unit),
            ...(returns(arm.body) ? [] : [`${indent}    break;`]),
            `${indent}  }`,
          );
        out.push(`${indent}}`);
        break;
      }
      case "for": {
        if (s.over === "channel") {
          // Receives until the channel is closed and drained.
          f.awaits = true;
          const received = fresh(f, "received");
          out.push(
            `${indent}for (;;) {`,
            `${indent}  const ${received} = await pymthegRecv(${expression(f, s.source)});`,
            `${indent}  if (${received}.tag === "None") break;`,
            `${indent}  const ${local(f, s.name)} = ${received}.value;`,
            ...nested(s.body),
            `${indent}}`,
          );
          break;
        }
        // A loop's count or source is read once, before the loop.
        const name = local(f, s.name),
          source = expression(f, s.source),
          limit = s.over === "list" ? null : fresh(f, "limit");
        out.push(
          ...(limit ? [`${indent}const ${limit} = ${source};`] : []),
          limit
            ? `${indent}for (let ${name} = 0n; ${name} < ${limit}; ${name}++) {`
            : `${indent}for (const ${name} of ${source}) {`,
          ...nested(s.body),
          `${indent}}`,
        );
        break;
      }
      case "while": {
        const iterations = s.bound ? fresh(f, "iterations") : null,
          bound = s.bound ? fresh(f, "bound") : null;
        out.push(
          ...(iterations && bound && s.bound
            ? [
                `${indent}const ${bound} = ${expression(f, s.bound)};`,
                `${indent}let ${iterations} = 0n;`,
              ]
            : []),
          `${indent}while (${expression(f, s.test)}) {`,
          ...(iterations && bound
            ? [
                `${indent}  if (${iterations}++ >= ${bound}) throw new Error("While loop exceeded its bound");`,
              ]
            : []),
          ...nested(s.body),
          `${indent}}`,
        );
        break;
      }
      case "retry": {
        const attempt = fresh(f, "attempt"),
          attempts = fresh(f, "attempts"),
          started = s.within ? fresh(f, "started") : "",
          wait = s.backoff ? fresh(f, "wait") : "";
        // Durations are milliseconds; the wait is an awaited timer.
        if (s.backoff) f.awaits = true;
        const between = [
          ...(s.backoff
            ? [
                `${indent}    // Backoff: ${s.backoff.text}.`,
                `${indent}    await new Promise<void>((resolve) => setTimeout(resolve, ${wait}));`,
                s.backoff.cap
                  ? `${indent}    ${wait} = Math.min(${wait} * 2, ${expression(f, s.backoff.cap)});`
                  : `${indent}    ${wait} *= 2;`,
              ]
            : []),
          ...(s.within
            ? [
                `${indent}    // Start no attempt once ${s.within.text} have passed.`,
                `${indent}    if (Date.now() - ${started} >= ${expression(f, s.within.limit)}) break;`,
              ]
            : []),
        ];
        out.push(
          `${indent}const ${attempts} = ${expression(f, s.count)};`,
          ...(s.within ? [`${indent}const ${started} = Date.now();`] : []),
          ...(s.backoff
            ? [`${indent}let ${wait} = ${expression(f, s.backoff.base)};`]
            : []),
          `${indent}for (let ${attempt} = 1n; ${attempt} <= ${attempts}; ${attempt}++) {`,
          ...(between.length
            ? [`${indent}  if (${attempt} > 1n) {`, ...between, `${indent}  }`]
            : []),
          ...nested(s.body),
          `${indent}  if (lastTag !== ${JSON.stringify(s.outcome)}) break;`,
          `${indent}}`,
        );
        break;
      }
      case "return":
        out.push(
          unit
            ? `${indent}return;`
            : `${indent}return ${expression(f, s.value)};`,
        );
        break;
      case "assert":
        out.push(
          `${indent}if (!${expression(f, s.value)}) throw new Error("Assertion failed");`,
        );
        break;
      case "note":
        out.push(`${indent}// ${s.text}`);
        break;
      case "unknown":
        out.push(
          `${indent}throw new Error(${JSON.stringify("Open decision: " + s.reason)});`,
        );
        break;
      case "unreachable":
        out.push(`${indent}throw new Error(${JSON.stringify(s.reason)});`);
        break;
      default: {
        // A statement kind added later is withheld, never dropped.
        const unhandled: never = s;
        throw new TypeScriptUnsupported(
          `Statement ${(unhandled as ContractStatement).kind} is not emitted in TypeScript`,
        );
      }
    }
  return out;
}
const hasRetry = (body: ContractStatement[]): boolean =>
  body.some(
    (s) =>
      s.kind === "retry" ||
      (s.kind === "if" && (hasRetry(s.yes) || hasRetry(s.no))) ||
      (s.kind === "match" && s.arms.some((a) => hasRetry(a.body))) ||
      ((s.kind === "for" || s.kind === "while") && hasRetry(s.body)),
  );

/** Function body lines for a lowered flow or rule; throws TypeScriptUnsupported. */
export function typeScriptBody(
  scope: TypeScriptScope,
  body: ContractBody,
  params: [string, string][],
  async: boolean,
  unit: boolean,
): string[] {
  const f = frame(scope, async, params);
  f.tracksTag = hasRetry(body.statements);
  const lines = [
    ...(f.tracksTag ? ["  let lastTag: string | undefined;"] : []),
    ...statements(f, body.statements, "  ", unit),
    ...(unit || returns(body.statements)
      ? []
      : ['  throw new Error("Unreachable: every design path returns");']),
  ];
  if (body.cancel?.length) {
    const cancel = frame(scope, async, params);
    cancel.tracksTag = hasRetry(body.cancel);
    lines.push(
      "  // On cancel the design runs this cleanup (not wired to a cancellation mechanism):",
      ...statements(cancel, body.cancel, "  ", unit).map(
        (l) => "  //" + l.slice(1),
      ),
    );
  }
  if (f.awaits && !async)
    throw new TypeScriptUnsupported(
      "The body awaits a suspending call but its own signature is synchronous",
    );
  return lines;
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A machine as a state record plus plain functions; throws TypeScriptUnsupported. */
export function typeScriptMachine(
  scope: TypeScriptScope,
  m: ContractMachine,
  allocate: (name: string) => string,
): string[] {
  const stateType = allocate(upper(m.name) + "State"),
    base = m.name.charAt(0).toLowerCase() + m.name.slice(1),
    member = (name: string) => upper(machineIdentifier(name)),
    fields = machineFields(m.states, (n) => n),
    field = (name: string) => fields.get(name)!,
    element = (s: ContractMachine["states"][number]) =>
      s.type === "Bool"
        ? "boolean"
        : s.type === "Enum"
          ? (s.values ?? []).map((v) => JSON.stringify(v)).join(" | ")
          : "bigint";
  const fn = (
    name: string,
    params: { name: string; size: string }[],
    result: string,
    body: (f: Frame, state: string) => string[],
  ) => {
    const f = frame(scope, false);
    const ps = params.map((p) => `${local(f, p.name)}: bigint`);
    const state = unique(f, "state");
    f.state = state;
    f.stateFields = fields;
    return [
      `export function ${name}(${[`${state}: ${stateType}`, ...ps].join(", ")}): ${result} {`,
      ...body(f, state),
      "}",
    ];
  };
  const lines = [
    `// Machine ${m.name}: one state record and plain functions. A step requires its event to be enabled.`,
    ...(m.clock
      ? [
          `// Time is injected: call ${base + member(m.clock.event)} once per clock step of ${m.clock.stepMs} ms; it advances every timer. Durations and timers count steps; the machine reads no clock.`,
          `export const ${allocate(base + "ClockStepMs")} = ${m.clock.stepMs};`,
        ]
      : []),
    `export interface ${stateType} {`,
    ...m.states.map(
      (s) =>
        `  ${field(s.name)}: ${s.size ? `(${element(s)})[]` : element(s)};`,
    ),
    "}",
    `export function ${allocate(base + "Initial")}(): ${stateType} {`,
    `  return { ${m.states
      .map((s) => {
        const init = expression(frame(scope, false), s.init);
        return `${field(s.name) === "__proto__" ? objectKey(field(s.name)) : field(s.name)}: ${s.size ? `Array.from({ length: ${s.size} }, () => ${init})` : init}`;
      })
      .join(", ")} };`,
    "}",
  ];
  for (const e of m.events) {
    const enabled = allocate(base + member(e.name) + "Enabled");
    lines.push(
      ...fn(enabled, e.params, "boolean", (f) => [
        `  return ${expression(f, e.guard)};`,
      ]),
      ...fn(
        allocate(base + member(e.name)),
        e.params,
        stateType,
        (f, state) => {
          const args = [state, ...e.params.map((p) => local(f, p.name))];
          const arrays = [
            ...new Set(
              e.updates.filter((u) => u.index).map((u) => field(u.name)),
            ),
          ];
          const next = unique(f, "next");
          return [
            `  if (!${enabled}(${args.join(", ")})) throw new Error(${JSON.stringify(`Event ${e.name} is not enabled`)});`,
            `  const ${next}: ${stateType} = { ...${state}${arrays.map((a) => `, ${a}: [...${state}.${a}]`).join("")} };`,
            ...e.updates.map(
              (u) =>
                `  ${next}.${field(u.name)}${u.index ? `[Number(${expression(f, u.index)})]` : ""} = ${expression(f, u.value)};`,
            ),
            `  return ${next};`,
          ];
        },
      ),
    );
  }
  for (const i of m.invariants)
    lines.push(
      ...fn(allocate(base + member(i.name)), i.params, "boolean", (f) => [
        `  return ${expression(f, i.value)};`,
      ]),
    );
  return lines;
}
/**
 * `parallel for`: the list is read once and every call starts at once. The
 * first failing outcome is the result. Scaffold signatures carry no abort
 * signal, so calls still running are not stopped; the design allows that
 * (it lets the remaining calls be stopped, not requires it).
 */
function fanOut(
  f: Frame,
  s: Extract<ContractStatement, { kind: "parallel" }>,
  each: NonNullable<Extract<ContractStatement, { kind: "parallel" }>["each"]>,
  indent: string,
): string[] {
  const c = s.calls[0]!,
    callee = f.scope.callee(c.symbolId);
  if (!callee) throw new TypeScriptUnsupported("Unknown callee");
  const items = fresh(f, "items"),
    source = expression(f, each.source),
    element = local(f, each.name),
    call = `${callee.name}${generic(f, c)}(${c.args.map((a) => expression(f, a)).join(", ")})`;
  if (callee.async) f.awaits = true;
  const all = callee.async
    ? `await Promise.all(${items}.map((${element}) => ${call}))`
    : `${items}.map((${element}) => ${call})`;
  const out = [
    `${indent}const ${items} = ${each.over === "list" ? source : `Array.from({ length: Number(${source}) }, (_, index) => BigInt(index))`};`,
    `${indent}// Every call starts at once; calls still running when one fails are not stopped (no abort signal in these signatures).`,
  ];
  // A Unit call's binding is unit once every call has finished.
  if (!c.binding || !c.tagged)
    return [
      ...out,
      `${indent}${all};`,
      ...(c.binding
        ? [`${indent}const ${local(f, c.binding)} = undefined;`]
        : []),
    ];
  const outcomes = fresh(f, "outcomes");
  return [
    ...out,
    `${indent}const ${outcomes} = ${all};`,
    `${indent}const ${local(f, c.binding)} = ${outcomes}.find((o) => o.tag !== "Ok") ?? { tag: "Ok" as const, value: undefined };`,
  ];
}

/** The TypeScript type of a receive's Option local. */
function optionType(f: Frame, r: ChannelReceive): string {
  return f.scope.type({
    kind: "named",
    symbolId: r.option.unionId,
    ...(r.option.unionArgs ? { args: r.option.unionArgs } : {}),
  });
}
