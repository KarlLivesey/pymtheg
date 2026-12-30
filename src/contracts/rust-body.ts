// SPDX-License-Identifier: MIT
/**
 * Rust source for lowered flow and rule bodies and for machines, in the
 * shapes of the Rust scaffold: std Result, unions as enums, Nat/Int as
 * num-bigint values (a bounded Nat parameter is u64). Values are cloned
 * where they are read, so moves never conflict. Integer arithmetic runs in
 * BigInt and converts to the target type where the value is used. Machines
 * use plain i64 and bool state.
 */
import {
  durationRangeProblem,
  machineFields,
  machineIdentifier,
  machineInt64Problem,
} from "./body.js";
import type {
  ContractBody,
  ContractExpr,
  ContractMachine,
  ContractStatement,
  ChannelReceive,
} from "./body.js";
import type { ContractType } from "./document.js";

export interface RustCallee {
  name: string;
  async: boolean;
  /** The recursive call cycle it is on (`ContractCallable.cycle`). */
  cycle?: string;
  params: { mode: string; type: ContractType; native?: string }[];
  result: ContractType;
}
export interface RustScope {
  callee: (symbolId: string) => RustCallee | undefined;
  type: (t: ContractType) => string;
  /** `Union::Variant` path, payload type and whether the payload is boxed. */
  variant: (
    unionId: string,
    name: string,
  ) =>
    | { path: string; payload: ContractType | null; boxed: boolean }
    | undefined;
  variants: (unionId: string) => { name: string; path: string }[];
  record: (symbolId: string) => string | undefined;
  /** Rust field name, type and whether it is boxed. */
  field: (
    recordId: string,
    name: string,
  ) => { name: string; type: ContractType; boxed: boolean } | undefined;
  reserved: ReadonlySet<string>;
  /** Set when emitted code uses num-bigint, the async backoff sleep or
   * channels. */
  usage: {
    bigint: boolean;
    sleep?: boolean;
    channel?: boolean;
    range?: boolean;
  };
}
export class RustUnsupported extends Error {}

interface Local {
  rust: string;
  type?: ContractType;
  /** A borrowed parameter: `&` or `&mut`. */
  reference?: "&" | "&mut";
}
interface Frame {
  scope: RustScope;
  locals: Map<string, Local>;
  used: Set<string>;
  async: boolean;
  /** The recursive call cycle the function is on, if any. */
  cycle?: string;
  result: ContractType;
  /** Machine functions: integers are i64 and state is this variable. */
  machine?: string;
  stateFields?: ReadonlyMap<string, string>;
  tracksTag: boolean;
  /** Channel locals, by design name, with their element types. */
  channels?: Map<string, ContractType>;
}
const BIG = "num_bigint::BigInt";
/** The scaffold's runtime-neutral async sleep (see rustSleepHelper). */
export const SLEEP = "pymtheg_sleep";
/** An async sleep that assumes no runtime: a helper thread wakes the task
 * once the duration has passed. Emitted once when an async body backs off. */
/** A ranged integer (`type U8 = Nat in 0..255;`) panics before any later
 * step when it leaves its range; any integer the body holds converts. */
export const rustRangeHelper = [
  "fn pymtheg_in_range<T: Clone + Into<num_bigint::BigInt>>(value: T, min: &str, max: &str, what: &str) -> T {",
  "    let v: num_bigint::BigInt = value.clone().into();",
  "    if v < min.parse::<num_bigint::BigInt>().unwrap() || v > max.parse::<num_bigint::BigInt>().unwrap() {",
  '        panic!("{} is {}, outside {}..{}", what, v, min, max);',
  "    }",
  "    value",
  "}",
];
export const rustSleepHelper = [
  "/// Waits for `duration` without assuming an async runtime: a helper thread",
  "/// wakes the task when the time has passed.",
  `async fn ${SLEEP}(duration: std::time::Duration) {`,
  "    use std::sync::{Arc, Mutex};",
  "    use std::task::{Poll, Waker};",
  "    struct Sleep {",
  "        until: std::time::Instant,",
  "        waker: Option<Arc<Mutex<Waker>>>,",
  "    }",
  "    impl std::future::Future for Sleep {",
  "        type Output = ();",
  "        fn poll(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> Poll<()> {",
  "            let now = std::time::Instant::now();",
  "            if now >= self.until {",
  "                return Poll::Ready(());",
  "            }",
  "            match &self.waker {",
  "                Some(shared) => *shared.lock().unwrap() = cx.waker().clone(),",
  "                None => {",
  "                    let shared = Arc::new(Mutex::new(cx.waker().clone()));",
  "                    let (wait, wake) = (self.until - now, Arc::clone(&shared));",
  "                    std::thread::spawn(move || {",
  "                        std::thread::sleep(wait);",
  "                        wake.lock().unwrap().wake_by_ref();",
  "                    });",
  "                    self.waker = Some(shared);",
  "                }",
  "            }",
  "            Poll::Pending",
  "        }",
  "    }",
  "    Sleep { until: std::time::Instant::now() + duration, waker: None }.await",
  "}",
];
/** The names the channel helper defines. */
export const rustChannelNames = [
  "PymthegChannel",
  "PYMTHEG_CHANGED",
  "pymtheg_channel",
  "pymtheg_changed",
  "pymtheg_until",
  "pymtheg_try_recv",
  "pymtheg_try_send",
  "pymtheg_close",
];
/** A flow's bounded channel and its operations, emitted once when a body
 * uses channels. */
export const rustChannelHelper = [
  "/// A flow's bounded channel. A change to any channel wakes every waiter, so a",
  "/// select can wait on several at once.",
  "struct PymthegChannel<T> {",
  "    queue: std::sync::Mutex<(std::collections::VecDeque<T>, bool)>,",
  "    capacity: usize,",
  "}",
  "static PYMTHEG_CHANGED: (std::sync::Mutex<u64>, std::sync::Condvar) =",
  "    (std::sync::Mutex::new(0), std::sync::Condvar::new());",
  "fn pymtheg_channel<T>(capacity: usize) -> PymthegChannel<T> {",
  "    PymthegChannel { queue: std::sync::Mutex::new((std::collections::VecDeque::new(), false)), capacity }",
  "}",
  "fn pymtheg_changed() {",
  "    *PYMTHEG_CHANGED.0.lock().unwrap() += 1;",
  "    PYMTHEG_CHANGED.1.notify_all();",
  "}",
  "/// Runs `attempt` until it can go on, waiting for a change to any channel between tries.",
  "fn pymtheg_until<R>(mut attempt: impl FnMut() -> std::option::Option<R>) -> R {",
  "    loop {",
  "        let seen = *PYMTHEG_CHANGED.0.lock().unwrap();",
  "        if let std::option::Option::Some(done) = attempt() {",
  "            pymtheg_changed();",
  "            return done;",
  "        }",
  "        let mut now = PYMTHEG_CHANGED.0.lock().unwrap();",
  "        while *now == seen {",
  "            now = PYMTHEG_CHANGED.1.wait(now).unwrap();",
  "        }",
  "    }",
  "}",
  "/// A value, or None once closed and drained; not ready (the outer None) while empty and open.",
  "fn pymtheg_try_recv<T>(c: &PymthegChannel<T>) -> std::option::Option<std::option::Option<T>> {",
  "    let mut queue = c.queue.lock().unwrap();",
  "    match queue.0.pop_front() {",
  "        std::option::Option::Some(value) => std::option::Option::Some(std::option::Option::Some(value)),",
  "        std::option::Option::None if queue.1 => std::option::Option::Some(std::option::Option::None),",
  "        std::option::Option::None => std::option::Option::None,",
  "    }",
  "}",
  "fn pymtheg_try_send<T: Clone>(c: &PymthegChannel<T>, value: &T) -> std::option::Option<()> {",
  "    let mut queue = c.queue.lock().unwrap();",
  "    if queue.1 {",
  '        panic!("Send on a closed channel");',
  "    }",
  "    if queue.0.len() >= c.capacity {",
  "        return std::option::Option::None;",
  "    }",
  "    queue.0.push_back(value.clone());",
  "    std::option::Option::Some(())",
  "}",
  "fn pymtheg_close<T>(c: &PymthegChannel<T>) {",
  "    let mut queue = c.queue.lock().unwrap();",
  "    if queue.1 {",
  '        panic!("A channel is closed twice");',
  "    }",
  "    queue.1 = true;",
  "    drop(queue);",
  "    pymtheg_changed();",
  "}",
];
const isUnit = (t: ContractType | undefined) =>
  t?.kind === "primitive" && t.name === "Unit";
export const snake = (name: string) =>
  name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
/** A Rust string literal (Rust escapes differ from JSON for control characters). */
export function rustString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    out +=
      ch === "\\"
        ? "\\\\"
        : ch === '"'
          ? '\\"'
          : ch === "\n"
            ? "\\n"
            : ch === "\r"
              ? "\\r"
              : ch === "\t"
                ? "\\t"
                : code < 0x20 || code === 0x7f
                  ? `\\u{${code.toString(16)}}`
                  : ch;
  }
  return out + '"';
}
function unique(f: Frame, base: string): string {
  let out = f.scope.reserved.has(base) ? base + "_value" : base;
  const start = out;
  for (let n = 2; f.used.has(out); n++) out = start + n;
  f.used.add(out);
  return out;
}
function declare(f: Frame, name: string, local: Omit<Local, "rust">): string {
  const rust = unique(f, name);
  f.locals.set(name, { ...local, rust });
  return rust;
}
function lookup(f: Frame, name: string): Local {
  const local = f.locals.get(name);
  if (!local) throw new RustUnsupported(`Unknown local ${name}`);
  return local;
}
function big(f: Frame, code: string): string {
  f.scope.usage.bigint = true;
  return `${BIG}::from(${code})`;
}
function integer(f: Frame, value: string): string {
  if (f.machine) return value;
  f.scope.usage.bigint = true;
  return BigInt(value) < 2n ** 64n
    ? `${BIG}::from(${value}u64)`
    : `${rustString(value)}.parse::<${BIG}>().unwrap()`;
}
/** A Nat as a usize, panicking when it does not fit. */
function usize(f: Frame, code: string): string {
  return `usize::try_from(${big(f, code)}).unwrap()`;
}
/** A place expression (no clone) for locals and field chains. */
function place(f: Frame, e: ContractExpr): string {
  if (e.kind === "local") return lookup(f, e.name).rust;
  if (e.kind === "field") {
    const field = e.recordId && f.scope.field(e.recordId, e.name);
    if (!field) throw new RustUnsupported(`Field ${e.name} of a non-record`);
    return `${place(f, e.base)}.${field.name}`;
  }
  return `(${expression(f, e)})`;
}
/** `e` written as `target`. A whole number is a BigUint where a Nat is asked
 * for and a BigInt where an Int is: this alone decides which, so what stands
 * where a type is asked for, or beside a value of one, is written by it.
 * Numbers that are reckoned with or compared by themselves go through `big`. */
function value(
  f: Frame,
  e: ContractExpr,
  target: ContractType | undefined,
  native?: string,
): string {
  if (e.kind === "variant") return variant(f, e, target);
  if (e.kind === "list" && target?.kind === "list")
    return `vec![${e.items.map((x) => value(f, x, target.element)).join(", ")}]`;
  const code = expression(f, e);
  if (f.machine) return code;
  if (native) return `${native}::try_from(${big(f, code)}).unwrap()`;
  if (target?.kind === "primitive" && target.name === "Nat")
    return `${big(f, code)}.to_biguint().unwrap()`;
  if (target?.kind === "primitive" && target.name === "Int")
    return big(f, code);
  return code;
}
/** The same where the place itself does not say of what a list is, as in a
 * call of something generic: one of nothing says it. */
const asked = (f: Frame, e: ContractExpr, type: ContractType): string =>
  e.kind === "list" && type.kind === "list"
    ? expression(f, { ...e, type })
    : value(f, e, type);
function variant(
  f: Frame,
  e: Extract<ContractExpr, { kind: "variant" }>,
  target: ContractType | undefined,
): string {
  if (e.name === "Ok" && !e.unionId) {
    const ok = target?.kind === "result" ? target.ok : undefined;
    return `Ok(${e.payload ? value(f, e.payload, ok) : "()"})`;
  }
  const v = e.unionId && f.scope.variant(e.unionId, e.name);
  if (!v) throw new RustUnsupported(`Unresolved variant ${e.name}`);
  let payload = e.payload
    ? e.payloadType
      ? asked(f, e.payload, e.payloadType)
      : value(f, e.payload, v.payload ?? undefined)
    : "";
  if (payload && v.boxed) payload = `std::boxed::Box::new(${payload})`;
  const made = payload ? `${v.path}(${payload})` : v.path;
  return e.result ? `Err(${made})` : made;
}
/** A built-in Map operation on a BTreeMap. insert and remove change a copy,
 * since a design's map values never change in place. */
function mapOperation(
  f: Frame,
  e: Extract<ContractExpr, { kind: "map" }>,
): string {
  const map = e.map;
  if (!map) throw new RustUnsupported("Untyped map");
  const [k, v] = e.args,
    key = k ? value(f, k, map.key) : "";
  switch (e.op) {
    case "empty":
      return "std::collections::BTreeMap::new()";
    case "size":
      return big(f, `${place(f, e.receiver!)}.len()`);
    case "insert":
      return `{ let mut next = ${expression(f, e.receiver!)}; next.insert(${key}, ${value(f, v!, map.value)}); next }`;
    case "remove":
      return `{ let mut next = ${expression(f, e.receiver!)}; next.remove(&${key}); next }`;
    case "get": {
      const some = e.option && f.scope.variant(e.option.unionId, "Some"),
        none = e.option && f.scope.variant(e.option.unionId, "None");
      if (!some || !none)
        throw new RustUnsupported("Map lookup needs the built-in Option");
      const found = some.boxed
        ? "std::boxed::Box::new(found.clone())"
        : "found.clone()";
      // The design's Option shadows std's, so std's is named in full.
      return `match ${place(f, e.receiver!)}.get(&${key}) { std::option::Option::Some(found) => ${some.path}(${found}), std::option::Option::None => ${none.path} }`;
    }
  }
}
/** A Set operation; insert and remove make new sets, as the design's do. */
function setOperation(
  f: Frame,
  e: Extract<ContractExpr, { kind: "set" }>,
): string {
  if (!e.element) throw new RustUnsupported("Untyped set");
  const [x] = e.args,
    key = x ? value(f, x, e.element) : "";
  switch (e.op) {
    case "empty":
      return "std::collections::BTreeSet::new()";
    case "size":
      return big(f, `${place(f, e.receiver!)}.len()`);
    case "has":
      return `${place(f, e.receiver!)}.contains(&${key})`;
    case "insert":
      return `{ let mut next = ${expression(f, e.receiver!)}; next.insert(${key}); next }`;
    case "remove":
      return `{ let mut next = ${expression(f, e.receiver!)}; next.remove(&${key}); next }`;
  }
}
/**
 * `all`/`any` in a flow or rule: over a list's elements, or over the indices
 * below a Nat. Stops at the first element deciding it; `all` of nothing is
 * true and `any` of nothing false, as checking has it.
 */
function quantifier(
  f: Frame,
  e: Extract<ContractExpr, { kind: "quantifier" }>,
): string {
  const outer = f.locals.get(e.binder),
    source = expression(f, e.size);
  let code: string;
  if (e.over === "list") {
    const binder = declare(f, e.binder, e.element ? { type: e.element } : {});
    code = `${source}.into_iter().${e.op}(|${binder}| ${expression(f, e.body)})`;
  } else {
    const limit = unique(f, "limit"),
      holds = unique(f, "holds"),
      binder = declare(f, e.binder, {
        type: { kind: "primitive", name: "Int" },
      }),
      undecided = e.op === "all" ? holds : `!${holds}`;
    code = `{ let ${limit} = ${big(f, source)}; let mut ${binder} = ${BIG}::from(0u8); let mut ${holds} = ${e.op === "all"}; while ${undecided} && ${binder} < ${limit} { ${holds} = ${expression(f, e.body)}; ${binder} += 1u8; } ${holds} }`;
  }
  // The binder is visible only in the body.
  if (outer) f.locals.set(e.binder, outer);
  else f.locals.delete(e.binder);
  return code;
}
function expression(f: Frame, e: ContractExpr): string {
  switch (e.kind) {
    case "inRange":
      f.scope.usage.range = true;
      f.scope.usage.bigint = true;
      return `pymtheg_in_range(${expression(f, e.value)}, ${rustString(e.min)}, ${rustString(e.max)}, ${rustString(e.what)})`;
    case "literal":
      return e.value === null
        ? "()"
        : typeof e.value === "string"
          ? f.machine
            ? rustString(e.value)
            : `${rustString(e.value)}.to_string()`
          : String(e.value);
    case "integer":
      return integer(f, e.value);
    case "duration": {
      // Duration::from_millis takes a u64.
      const problem = durationRangeProblem(
        e.ms,
        2n ** 64n - 1n,
        "Duration::from_millis",
      );
      if (problem) throw new RustUnsupported(problem);
      return `std::time::Duration::from_millis(${e.ms})`;
    }
    case "local":
      return `${lookup(f, e.name).rust}.clone()`;
    case "state": {
      const field = f.stateFields?.get(e.name);
      if (!f.machine || !field)
        throw new RustUnsupported("State outside a machine");
      return `${f.machine}.${field}`;
    }
    case "field": {
      const field = e.recordId ? f.scope.field(e.recordId, e.name) : undefined;
      if (field?.boxed) return `(*${place(f, e)}).clone()`;
      return `${place(f, e)}.clone()`;
    }
    case "map":
      return mapOperation(f, e);
    case "set":
      return setOperation(f, e);
    case "text": {
      if (!e.receiver)
        throw new RustUnsupported("A String operation needs a String");
      const s = place(f, e.receiver),
        [a, b] = e.args.map((x) => expression(f, x));
      // slice: chars() are code points; range indexing panics outside the
      // String, as a list slice does.
      if (e.op === "slice")
        return `${s}.chars().collect::<Vec<char>>()[${usize(f, a!)}..${usize(f, b!)}].iter().collect::<String>()`;
      return {
        startsWith: `${s}.starts_with((${a}).as_str())`,
        endsWith: `${s}.ends_with((${a}).as_str())`,
        contains: `${s}.contains((${a}).as_str())`,
      }[e.op];
    }
    case "count":
      return big(f, `${place(f, e.base)}.len()`);
    case "length":
      // chars() yields Unicode scalar values: the code-point length.
      return big(f, `${place(f, e.base)}.chars().count()`);
    case "index":
      return f.machine
        ? `${expression(f, e.base)}[(${expression(f, e.index)}) as usize]`
        : `${place(f, e.base)}[${usize(f, expression(f, e.index))}].clone()`;
    case "slice":
      // Rust's range indexing panics outside the list, as the design fails.
      return `${place(f, e.base)}[${e.from ? usize(f, expression(f, e.from)) : ""}..${e.to ? usize(f, expression(f, e.to)) : ""}].to_vec()`;
    case "call": {
      const callee = f.scope.callee(e.symbolId);
      if (!callee) throw new RustUnsupported("Unknown callee");
      if (callee.async)
        throw new RustUnsupported("A suspending call inside an expression");
      return `${callee.name}(${callArgs(f, callee, e)})`;
    }
    case "implementation":
      // A shared trait object of the implementing value.
      return `(std::sync::Arc::new(${value(f, e.value, { kind: "named", symbolId: e.typeId })}) as ${f.scope.type({ kind: "named", symbolId: e.interfaceId })})`;
    case "variant":
      return variant(f, e, undefined);
    case "record": {
      const path = f.scope.record(e.symbolId);
      if (!path) throw new RustUnsupported("Unknown record");
      const fields = e.fields.map((x) => {
        const field = f.scope.field(e.symbolId, x.name);
        if (!field) throw new RustUnsupported(`Unknown field ${x.name}`);
        const v = x.type
          ? asked(f, x.value, x.type)
          : value(f, x.value, field.type);
        return `${field.name}: ${field.boxed ? `std::boxed::Box::new(${v})` : v}`;
      });
      if (e.base) fields.push(`..${expression(f, e.base)}`);
      return `${path} { ${fields.join(", ")} }`;
    }
    case "list":
      // Beside `==` nothing else says to Rust of what it is.
      if (!e.items.length && e.type?.kind === "list")
        return `Vec::<${f.scope.type(e.type.element)}>::new()`;
      return `vec![${e.items
        .map((x) =>
          x.kind === "list" && !x.items.length
            ? expression(f, x)
            : value(f, x, e.type?.kind === "list" ? e.type.element : undefined),
        )
        .join(", ")}]`;
    case "extreme":
      // Machine integers are i64.
      if (!f.machine)
        throw new RustUnsupported("min and max outside a machine");
      return `std::cmp::${e.op}(${expression(f, e.left)}, ${expression(f, e.right)})`;
    case "unary":
      if (e.op === "!") return `!(${expression(f, e.expr)})`;
      return f.machine
        ? `-(${expression(f, e.expr)})`
        : `-(${big(f, expression(f, e.expr))})`;
    case "binary": {
      // std::time::Duration is unsigned and panics on a negative difference;
      // the design allows one, so the body is withheld rather than emitted.
      if (e.duration && e.op === "-")
        throw new RustUnsupported(
          "a Duration difference can be negative, which std::time::Duration cannot hold",
        );
      const left = expression(f, e.left),
        right = expression(f, e.right);
      // num-bigint shifts by a native count; a Nat beyond usize panics.
      if (e.numeric && !f.machine && (e.op === "<<" || e.op === ">>"))
        return `(${big(f, left)} ${e.op} ${usize(f, right)})`;
      if (e.numeric && !f.machine)
        return `(${big(f, left)} ${e.op} ${big(f, right)})`;
      if (e.concat) return `format!("{}{}", ${left}, ${right})`;
      if (e.listConcat) return `[&${left}[..], &${right}[..]].concat()`;
      return `(${left} ${e.op} ${right})`;
    }
    case "member":
      return `${place(f, e.list)}.contains(&${value(f, e.item, e.element)})`;
    case "quantifier": {
      if (!f.machine) return quantifier(f, e);
      const binder = declare(f, e.binder, {});
      return `(0..${expression(f, e.size)}i64).${e.op}(|${binder}: i64| ${expression(f, e.body)})`;
    }
    case "unknown":
      return `unimplemented!(${rustString("Open decision: " + e.reason)})`;
    // `if` and `match` are expressions in Rust; each branch converts its
    // value to the expression's type.
    case "if":
      return `(if ${expression(f, e.test)} { ${value(f, e.yes, e.type)} } else { ${value(f, e.no, e.type)} })`;
    case "match": {
      const arms = e.arms.map((arm) => {
        const { pattern, unbox } = armPattern(f, arm, e.result);
        return `${pattern} => { ${unbox ? unbox + " " : ""}${value(f, arm.value, e.type)} }`;
      });
      return `(match ${expression(f, e.value)} { ${arms.join(" ")} })`;
    }
  }
}
/** A match arm's pattern, binding its payload; a boxed payload is unboxed. */
function armPattern(
  f: Frame,
  arm: {
    tag: string;
    binding: string | null;
    unionId?: string;
    payload?: ContractType;
  },
  result: true | undefined,
): { pattern: string; unbox?: string } {
  const binding = arm.binding
    ? declare(f, arm.binding, { ...(arm.payload ? { type: arm.payload } : {}) })
    : null;
  if (arm.tag === "Ok" && !arm.unionId)
    return { pattern: `Ok(${binding ? "mut " + binding : "_"})` };
  const v = arm.unionId && f.scope.variant(arm.unionId, arm.tag);
  if (!v) throw new RustUnsupported(`Unresolved arm ${arm.tag}`);
  const inside = v.payload ? `(${binding ? "mut " + binding : "_"})` : "";
  return {
    pattern: result ? `Err(${v.path}${inside})` : v.path + inside,
    ...(binding && v.boxed
      ? { unbox: `let mut ${binding} = *${binding};` }
      : {}),
  };
}
function callArgs(
  f: Frame,
  callee: RustCallee,
  { args, argTypes }: { args: ContractExpr[]; argTypes?: ContractType[] },
): string {
  return args
    .map((a, i) => {
      const p = callee.params[i];
      if (!p) throw new RustUnsupported("Argument count mismatch");
      if (p.mode === "borrow" || p.mode === "borrow mut") {
        const mutable = p.mode === "borrow mut";
        if (a.kind === "local" && lookup(f, a.name).reference) {
          const local = lookup(f, a.name);
          if (mutable && local.reference !== "&mut")
            throw new RustUnsupported(
              `${a.name} is a shared borrow passed as a mutable one`,
            );
          return `${mutable ? "&mut " : "&"}*${local.rust}`;
        }
        return `${mutable ? "&mut " : "&"}${place(f, a)}`;
      }
      const type = argTypes?.[i];
      return type && !p.native
        ? asked(f, a, type)
        : value(f, a, p.type, p.native);
    })
    .join(", ");
}
/** Code that sets last_tag from a call's outcome. */
function tagOf(f: Frame, subject: string, t: ContractType): string {
  const union =
    t.kind === "result"
      ? t.error.kind === "named"
        ? t.error.symbolId
        : undefined
      : t.kind === "named"
        ? t.symbolId
        : undefined;
  const arms = (union ? f.scope.variants(union) : []).map(
    (v) =>
      `${t.kind === "result" ? `Err(${v.path} { .. })` : `${v.path} { .. }`} => ${rustString(v.name)},`,
  );
  if (t.kind === "result")
    arms.unshift('Ok(_) => "Ok",', ...(union ? [] : ['Err(_) => "",']));
  return arms.length
    ? `last_tag = match &${subject} { ${arms.join(" ")} };`
    : 'last_tag = "";';
}
const terminates = (body: ContractStatement[]): boolean => {
  const last = body.at(-1);
  if (!last) return false;
  if (last.kind === "return" || last.kind === "unknown") return true;
  if (last.kind === "if")
    return last.no.length > 0 && terminates(last.yes) && terminates(last.no);
  if (last.kind === "match") return last.arms.every((a) => terminates(a.body));
  return false;
};
function statements(
  f: Frame,
  body: ContractStatement[],
  indent: string,
): string[] {
  const out: string[] = [];
  const nested = (b: ContractStatement[]) => statements(f, b, indent + "    ");
  for (const s of body)
    switch (s.kind) {
      case "let": {
        const v = value(f, s.value, s.type);
        const rust = declare(f, s.name, { type: s.type });
        out.push(`${indent}let mut ${rust}: ${f.scope.type(s.type)} = ${v};`);
        break;
      }
      case "assign": {
        const local = lookup(f, s.name);
        out.push(`${indent}${local.rust} = ${value(f, s.value, local.type)};`);
        break;
      }
      case "while": {
        // Past `bound` iterations the loop fails, as in the other targets;
        // the bound is read once, before the loop.
        const iterations = s.bound ? unique(f, "iterations") : null,
          bound = s.bound ? unique(f, "bound") : null;
        out.push(
          ...(iterations && bound && s.bound
            ? [
                `${indent}let ${bound} = ${big(f, expression(f, s.bound))};`,
                `${indent}let mut ${iterations} = ${BIG}::from(0u8);`,
              ]
            : []),
          `${indent}while ${expression(f, s.test)} {`,
          ...(iterations && bound
            ? [
                `${indent}    if ${iterations} >= ${bound} {`,
                `${indent}        panic!("while loop exceeded its bound");`,
                `${indent}    }`,
                `${indent}    ${iterations} += 1u8;`,
              ]
            : []),
          ...nested(s.body),
          `${indent}}`,
        );
        if (iterations) f.scope.usage.bigint = true;
        break;
      }
      case "call": {
        const callee = f.scope.callee(s.symbolId);
        if (!callee) throw new RustUnsupported("Unknown callee");
        if (callee.async && !f.async)
          throw new RustUnsupported(
            "The body awaits a suspending call but its own signature is synchronous",
          );
        const target = s.receiver
          ? `${s.receiver.kind === "local" ? place(f, s.receiver) : `(${expression(f, s.receiver)})`}.${callee.name}`
          : callee.name;
        // An async call back round the function's own recursive cycle is
        // boxed: a recursive async fn's future needs indirection (E0733).
        const invoked = `${target}(${callArgs(f, callee, s)})`;
        const call = !callee.async
          ? invoked
          : f.cycle !== undefined && callee.cycle === f.cycle
            ? `Box::pin(${invoked}).await`
            : `${invoked}.await`;
        const tagged = f.tracksTag && s.tagged;
        const name = s.binding
          ? declare(f, s.binding, { type: callee.result })
          : tagged
            ? unique(f, "outcome")
            : null;
        out.push(
          name
            ? `${indent}let mut ${name} = ${call};`
            : isUnit(callee.result)
              ? `${indent}${call};`
              : `${indent}let _ = ${call};`,
        );
        if (f.tracksTag)
          out.push(
            indent +
              (name && s.tagged
                ? tagOf(f, name, callee.result)
                : 'last_tag = "";'),
          );
        break;
      }
      case "channel": {
        f.scope.usage.channel = true;
        const rust = declare(f, s.name, {});
        (f.channels ??= new Map()).set(s.name, s.element);
        out.push(
          `${indent}let ${rust}: PymthegChannel<${f.scope.type(s.element)}> = pymtheg_channel(${s.capacity.kind === "integer" ? s.capacity.value + "usize" : usize(f, expression(f, s.capacity))});`,
        );
        break;
      }
      case "branches":
        // Scoped threads run the branches at once; each borrows the channels.
        // A thread cannot await, so a branch calling a suspending
        // operation needs an async runtime, which the scaffold does not choose.
        if (s.branches.some((b) => awaitsIn(f, b)))
          throw new RustUnsupported(
            "A branch calling a suspending operation needs an async runtime, which the scaffold does not choose",
          );
        out.push(`${indent}std::thread::scope(|scope| {`);
        for (const branch of s.branches)
          out.push(
            `${indent}    scope.spawn(|| {`,
            ...statements(f, branch, indent + "        "),
            `${indent}    });`,
          );
        out.push(`${indent}});`);
        break;
      case "send": {
        const sent = unique(f, "sent");
        out.push(
          `${indent}let ${sent} = ${value(f, s.value, channelElement(f, s.channel))};`,
          `${indent}pymtheg_until(|| pymtheg_try_send(&${lookup(f, s.channel).rust}, &${sent}));`,
        );
        break;
      }
      case "close":
        out.push(`${indent}pymtheg_close(&${lookup(f, s.channel).rust});`);
        break;
      case "recv": {
        const received = `pymtheg_until(|| pymtheg_try_recv(&${lookup(f, s.channel).rust}))`;
        out.push(...receivedOption(f, s, received, indent));
        break;
      }
      case "select": {
        // Each try takes the first arm that can go on; the chosen arm runs.
        const chosen = unique(f, "chosen"),
          tries: string[] = [],
          arms: string[] = [];
        for (const [i, arm] of s.arms.entries()) {
          const channel = lookup(f, arm.channel).rust;
          if (arm.op === "recv") {
            const held = unique(f, arm.name + "_received");
            out.push(
              `${indent}let mut ${held}: std::option::Option<std::option::Option<${f.scope.type(arm.element)}>> = std::option::Option::None;`,
            );
            tries.push(
              `${indent}    if let std::option::Option::Some(r) = pymtheg_try_recv(&${channel}) { ${held} = std::option::Option::Some(r); return std::option::Option::Some(${i}usize); }`,
            );
            arms.push(
              `${indent}    ${i} => {`,
              ...receivedOption(
                f,
                arm,
                `${held}.take().unwrap()`,
                indent + "        ",
              ),
              ...statements(f, arm.body, indent + "        "),
              `${indent}    }`,
            );
          } else {
            const sent = unique(f, "sent");
            out.push(
              `${indent}let ${sent} = ${value(f, arm.value, channelElement(f, arm.channel))};`,
            );
            tries.push(
              `${indent}    if pymtheg_try_send(&${channel}, &${sent}).is_some() { return std::option::Option::Some(${i}usize); }`,
            );
            arms.push(
              `${indent}    ${i} => {`,
              ...statements(f, arm.body, indent + "        "),
              `${indent}    }`,
            );
          }
        }
        out.push(
          `${indent}let ${chosen} = pymtheg_until(|| {`,
          ...tries,
          `${indent}    std::option::Option::None`,
          `${indent}});`,
          `${indent}match ${chosen} {`,
          ...arms,
          `${indent}    _ => unreachable!("a select runs one of its arms"),`,
          `${indent}}`,
        );
        break;
      }
      case "parallel": {
        if (f.tracksTag)
          throw new RustUnsupported(
            "A parallel block inside a retry is not emitted yet",
          );
        if (s.each) {
          out.push(...fanOut(f, s, s.each, indent));
          break;
        }
        // Scoped threads run the calls at once and may borrow locals.
        const branches = s.calls.map((c) => {
          const callee = f.scope.callee(c.symbolId);
          if (!callee) throw new RustUnsupported("Unknown callee");
          if (callee.async)
            throw new RustUnsupported(
              "Parallel calls to suspending operations need an async runtime's join, which the scaffold does not choose",
            );
          return {
            callee,
            binding: c.binding,
            call: `${callee.name}(${callArgs(f, callee, c)})`,
          };
        });
        const handles = branches.map(() => unique(f, "branch")),
          results = branches.map((b) =>
            b.binding
              ? "mut " + declare(f, b.binding, { type: b.callee.result })
              : "_",
          ),
          single = branches.length === 1 ? "," : "";
        out.push(
          `${indent}let (${results.join(", ")}${single}) = std::thread::scope(|scope| {`,
          ...branches.map(
            (b, i) =>
              `${indent}    let ${handles[i]} = scope.spawn(|| ${b.call});`,
          ),
          `${indent}    (${handles.map((h) => `${h}.join().expect("parallel branch panicked")`).join(", ")}${single})`,
          `${indent}});`,
        );
        break;
      }
      case "if":
        out.push(
          `${indent}if ${expression(f, s.test)} {`,
          ...nested(s.yes),
          ...(s.no.length ? [`${indent}} else {`, ...nested(s.no)] : []),
          `${indent}}`,
        );
        break;
      case "match": {
        out.push(`${indent}match ${expression(f, s.value)} {`);
        for (const arm of s.arms) {
          const inner = indent + "        ",
            { pattern, unbox } = armPattern(f, arm, s.result);
          out.push(
            `${indent}    ${pattern} => {`,
            ...(unbox ? [inner + unbox] : []),
            ...statements(f, arm.body, inner),
            `${indent}    }`,
          );
        }
        out.push(`${indent}}`);
        break;
      }
      case "for": {
        if (s.over === "channel") {
          // Receives until the channel is closed and drained.
          if (s.source.kind !== "local")
            throw new RustUnsupported("A receive from a channel names it");
          const channel = lookup(f, s.source.name).rust,
            rust = declare(f, s.name, s.element ? { type: s.element } : {});
          out.push(
            `${indent}loop {`,
            `${indent}    let mut ${rust} = match pymtheg_until(|| pymtheg_try_recv(&${channel})) {`,
            `${indent}        std::option::Option::Some(value) => value,`,
            `${indent}        std::option::Option::None => break,`,
            `${indent}    };`,
            ...nested(s.body),
            `${indent}}`,
          );
          break;
        }
        if (s.over === "list") {
          const source = expression(f, s.source);
          const rust = declare(f, s.name, {
            ...(s.element ? { type: s.element } : {}),
          });
          out.push(
            `${indent}for mut ${rust} in ${source} {`,
            ...nested(s.body),
            `${indent}}`,
          );
        } else {
          const limit = unique(f, "limit"),
            rust = declare(f, s.name, {
              type: { kind: "primitive", name: "Int" },
            });
          out.push(
            `${indent}let ${limit} = ${big(f, expression(f, s.source))};`,
            `${indent}let mut ${rust} = ${BIG}::from(0u8);`,
            `${indent}while ${rust} < ${limit} {`,
            ...nested(s.body),
            `${indent}    ${rust} += 1u8;`,
            `${indent}}`,
          );
        }
        break;
      }
      case "retry": {
        const limit = unique(f, "attempts"),
          attempt = unique(f, "attempt"),
          started = s.within ? unique(f, "started") : "",
          wait = s.backoff ? unique(f, "wait") : "";
        // A backoff makes its flow suspend (async); it waits on the
        // scaffold's runtime-neutral sleep.
        if (s.backoff && !f.async)
          throw new RustUnsupported("A backoff wait needs an async body");
        if (s.backoff) f.scope.usage.sleep = true;
        const between = [
          ...(s.backoff
            ? [
                `${indent}        // Backoff: ${s.backoff.text}.`,
                `${indent}        ${SLEEP}(${wait}).await;`,
                s.backoff.cap
                  ? `${indent}        ${wait} = std::cmp::min(${wait} * 2, ${expression(f, s.backoff.cap)});`
                  : `${indent}        ${wait} *= 2;`,
              ]
            : []),
          ...(s.within
            ? [
                `${indent}        // Start no attempt once ${s.within.text} have passed.`,
                `${indent}        if ${started}.elapsed() >= ${expression(f, s.within.limit)} {`,
                `${indent}            break;`,
                `${indent}        }`,
              ]
            : []),
        ];
        out.push(
          `${indent}let ${limit} = ${big(f, expression(f, s.count))};`,
          ...(s.within
            ? [`${indent}let ${started} = std::time::Instant::now();`]
            : []),
          ...(s.backoff
            ? [`${indent}let mut ${wait} = ${expression(f, s.backoff.base)};`]
            : []),
          `${indent}let mut ${attempt} = ${BIG}::from(1u8);`,
          `${indent}while ${attempt} <= ${limit} {`,
          ...(between.length
            ? [
                `${indent}    if ${attempt} > ${BIG}::from(1u8) {`,
                ...between,
                `${indent}    }`,
              ]
            : []),
          ...nested(s.body),
          `${indent}    if last_tag != ${rustString(s.outcome)} {`,
          `${indent}        break;`,
          `${indent}    }`,
          `${indent}    ${attempt} += 1u8;`,
          `${indent}}`,
        );
        break;
      }
      case "return":
        out.push(
          isUnit(f.result)
            ? `${indent}return;`
            : `${indent}return ${value(f, s.value, f.result)};`,
        );
        break;
      case "assert":
        out.push(
          `${indent}assert!(${expression(f, s.value)}, "assertion failed");`,
        );
        break;
      case "note":
        out.push(`${indent}// ${s.text}`);
        break;
      case "unknown":
        out.push(
          `${indent}unimplemented!(${rustString("Open decision: " + s.reason)});`,
        );
        break;
      case "unreachable":
        out.push(`${indent}unreachable!(${rustString(s.reason)});`);
        break;
      default: {
        // A statement kind added later is withheld, never dropped.
        const unhandled: never = s;
        throw new RustUnsupported(
          `Statement ${(unhandled as ContractStatement).kind} is not emitted in Rust`,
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
/** Lints a generated body may trip without being wrong. */
export const rustBodyAllow =
  "#[allow(unused_variables, unused_mut, unused_assignments, unused_parens, unreachable_code, non_snake_case)]";

/** Function body lines for a lowered flow or rule; throws RustUnsupported. */
export function rustBody(
  scope: RustScope,
  body: ContractBody,
  params: { name: string; rust: string; type: ContractType; mode: string }[],
  async: boolean,
  result: ContractType,
  /** The recursive call cycle the function is on, if any. */
  cycle?: string,
): string[] {
  const f: Frame = {
    scope,
    locals: new Map(
      params.map((p) => [
        p.name,
        {
          rust: p.rust,
          type: p.type,
          ...(p.mode === "borrow"
            ? { reference: "&" as const }
            : p.mode === "borrow mut"
              ? { reference: "&mut" as const }
              : {}),
        },
      ]),
    ),
    used: new Set([
      ...scope.reserved,
      "last_tag",
      ...params.map((p) => p.rust),
    ]),
    async,
    ...(cycle === undefined ? {} : { cycle }),
    result,
    tracksTag: hasRetry(body.statements),
  };
  const lines = [
    ...(f.tracksTag ? ['    let mut last_tag: &str = "";'] : []),
    ...statements(f, body.statements, "    "),
  ];
  if (!isUnit(result) && !terminates(body.statements))
    lines.push('    unreachable!("every design path returns")');
  if (body.cancel?.length)
    lines.push(
      "    // On cancel the design runs cleanup; see the design's on cancel block.",
    );
  return lines;
}

/** A machine as a state struct plus plain functions; throws RustUnsupported. */
export function rustMachine(
  scope: RustScope,
  m: ContractMachine,
  allocate: (name: string) => string,
): string[] {
  const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const stateType = allocate(upper(m.name) + "State"),
    base = snake(m.name),
    member = (name: string) => snake(machineIdentifier(name)),
    element = (t: string) =>
      t === "Bool" ? "bool" : t === "Enum" ? "&'static str" : "i64";
  const stateFields = machineFields(m.states, snake, scope.reserved);
  // Machine integers are i64; a wider range or literal is not narrowed.
  const wide = machineInt64Problem(m);
  if (wide) throw new RustUnsupported(wide);
  const frame = (): Frame => ({
    scope,
    locals: new Map(),
    used: new Set(scope.reserved),
    async: false,
    result: { kind: "primitive", name: "Unit" },
    machine: "state",
    stateFields,
    tracksTag: false,
  });
  const fn = (
    name: string,
    params: { name: string; size: string }[],
    result: string,
    body: (f: Frame) => string[],
  ) => {
    const f = frame();
    const ps = params.map((p) => `${declare(f, p.name, {})}: i64`);
    f.machine = unique(f, "state");
    return [
      "#[allow(unused_variables, unused_parens, non_snake_case)]",
      `pub fn ${name}(${[`${f.machine}: &${stateType}`, ...ps].join(", ")}) -> ${result} {`,
      ...body(f),
      "}",
    ];
  };
  const init = frame();
  const lines = [
    `// Machine ${m.name}: one state struct and plain functions. A step requires its event to be enabled.`,
    ...(m.clock
      ? [
          `// Time is injected: call ${base}_${member(m.clock.event)} once per clock step of ${m.clock.stepMs} ms; it advances every timer. Durations and timers count steps; the machine reads no clock.`,
          `pub const ${allocate(base.toUpperCase() + "_CLOCK_STEP_MS")}: u64 = ${m.clock.stepMs};`,
        ]
      : []),
    "#[derive(Debug, Clone, PartialEq)]",
    `pub struct ${stateType} {`,
    ...m.states.map(
      (s) =>
        `    pub ${stateFields.get(s.name)}: ${s.size ? `std::vec::Vec<${element(s.type)}>` : element(s.type)},`,
    ),
    "}",
    `pub fn ${allocate(base + "_initial")}() -> ${stateType} {`,
    `    ${stateType} { ${m.states
      .map((s) => {
        const v = expression(init, s.init);
        return `${stateFields.get(s.name)}: ${s.size ? `vec![${v}; ${s.size}]` : v}`;
      })
      .join(", ")} }`,
    "}",
  ];
  for (const e of m.events) {
    const enabled = allocate(`${base}_${member(e.name)}_enabled`);
    lines.push(
      ...fn(enabled, e.params, "bool", (f) => [
        `    ${expression(f, e.guard)}`,
      ]),
      ...fn(allocate(`${base}_${member(e.name)}`), e.params, stateType, (f) => {
        const state = f.machine!,
          args = [state, ...e.params.map((p) => lookup(f, p.name).rust)],
          next = unique(f, "next");
        return [
          `    assert!(${enabled}(${args.join(", ")}), ${rustString(`event ${e.name} is not enabled`)});`,
          `    let mut ${next} = ${state}.clone();`,
          ...e.updates.map((u) => {
            const field = stateFields.get(u.name);
            if (!field) throw new RustUnsupported(`Unknown state ${u.name}`);
            return `    ${next}.${field}${u.index ? `[(${expression(f, u.index)}) as usize]` : ""} = ${expression(f, u.value)};`;
          }),
          `    ${next}`,
        ];
      }),
    );
  }
  for (const i of m.invariants)
    lines.push(
      ...fn(allocate(`${base}_${member(i.name)}`), i.params, "bool", (f) => [
        `    ${expression(f, i.value)}`,
      ]),
    );
  return lines;
}
/**
 * `parallel for` on scoped threads: the list is read once, every call runs
 * at once, and the first error is the result. Synchronous calls cannot be
 * interrupted, so the others run to their end, which the design allows.
 */
function fanOut(
  f: Frame,
  s: Extract<ContractStatement, { kind: "parallel" }>,
  each: NonNullable<Extract<ContractStatement, { kind: "parallel" }>["each"]>,
  indent: string,
): string[] {
  const c = s.calls[0]!,
    callee = f.scope.callee(c.symbolId);
  if (!callee) throw new RustUnsupported("Unknown callee");
  if (callee.async)
    throw new RustUnsupported(
      "Parallel calls to suspending operations need an async runtime's join, which the scaffold does not choose",
    );
  const items = unique(f, "items"),
    handles = unique(f, "handles"),
    first = unique(f, "first");
  const source =
    each.over === "list"
      ? expression(f, each.source)
      : (() => {
          const limit = big(f, expression(f, each.source));
          return `{ let limit = ${limit}; let mut items = Vec::new(); let mut index = ${BIG}::from(0u8); while index < limit { items.push(index.clone()); index += 1u8; } items }`;
        })();
  const element = declare(f, each.name, {
    ...(each.element && each.over === "list"
      ? { type: each.element }
      : { type: { kind: "primitive", name: "Int" } }),
  });
  const call = `${callee.name}(${callArgs(f, callee, c)})`;
  // Each thread's closure moves its element; the other locals the call
  // reads are shared by reference (each call clones or borrows its own),
  // so the per-element closure moves nothing out of them.
  const shared = [...new Set(argumentLocals(c.args))]
    .filter((name) => name !== each.name)
    .map((name) => lookup(f, name).rust)
    .map((rust) => `let ${rust} = &${rust}; `)
    .join("");
  const result = isUnit(callee.result);
  const out = [
    `${indent}let ${items} = ${source};`,
    `${indent}let ${result ? "_" : first} = std::thread::scope(|scope| {`,
    `${indent}    let ${handles}: Vec<_> = ${items}.iter().map(|${element}| { ${shared}scope.spawn(move || { let mut ${element} = ${element}.clone(); ${call} }) }).collect();`,
    ...(result
      ? [
          `${indent}    for handle in ${handles} { handle.join().expect("parallel call panicked"); }`,
        ]
      : [
          `${indent}    let mut ${first} = Ok(());`,
          `${indent}    for handle in ${handles} {`,
          `${indent}        let outcome = handle.join().expect("parallel call panicked");`,
          `${indent}        if ${first}.is_ok() { ${first} = outcome; }`,
          `${indent}    }`,
          `${indent}    ${first}`,
        ]),
    `${indent}});`,
  ];
  if (c.binding) {
    const name = declare(f, c.binding, { type: callee.result });
    out.push(`${indent}let mut ${name} = ${result ? "()" : first};`);
  }
  return out;
}
/** The design locals an argument expression reads. */
function argumentLocals(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(argumentLocals);
  if (!value || typeof value !== "object") return [];
  const node = value as { kind?: unknown; name?: unknown };
  return [
    ...(node.kind === "local" && typeof node.name === "string"
      ? [node.name]
      : []),
    ...Object.values(value).flatMap(argumentLocals),
  ];
}

/** The element type of the channel local `name`. */
function channelElement(f: Frame, name: string): ContractType | undefined {
  return f.channels?.get(name);
}
/** A received std Option (`received`) as the design's Option local. */
function receivedOption(
  f: Frame,
  r: ChannelReceive,
  received: string,
  indent: string,
): string[] {
  const option: ContractType = {
    kind: "named",
    symbolId: r.option.unionId,
    ...(r.option.unionArgs ? { args: r.option.unionArgs } : {}),
  };
  const some = f.scope.variant(r.option.unionId, "Some"),
    none = f.scope.variant(r.option.unionId, "None");
  if (!some || !none) throw new RustUnsupported("Unresolved Option");
  const rust = declare(f, r.name, { type: option });
  return [
    `${indent}let mut ${rust}: ${f.scope.type(option)} = match ${received} {`,
    `${indent}    std::option::Option::Some(value) => ${some.path}(${some.boxed ? "Box::new(value)" : "value"}),`,
    `${indent}    std::option::Option::None => ${none.path},`,
    `${indent}};`,
  ];
}

/** Whether `body` calls a suspending operation, at any depth. */
function awaitsIn(f: Frame, body: ContractStatement[]): boolean {
  return body.some((s) => {
    switch (s.kind) {
      case "call":
        return !!f.scope.callee(s.symbolId)?.async;
      case "parallel":
        return s.calls.some((c) => !!f.scope.callee(c.symbolId)?.async);
      case "if":
        return awaitsIn(f, s.yes) || awaitsIn(f, s.no);
      case "match":
      case "select":
        return s.arms.some((a) => awaitsIn(f, a.body));
      case "for":
      case "while":
      case "retry":
        return awaitsIn(f, s.body);
      case "branches":
        return s.branches.some((b) => awaitsIn(f, b));
      default:
        return false;
    }
  });
}
