// SPDX-License-Identifier: MIT
/** The values of a machine's states as its design writes them, for what is said
 * of a broken rule; a report keeps those of the engines, to be replayed. The engines check scalars: a list is its
 * places and their count (machine-lists.ts), a duration the number of clock
 * steps (machine-time.ts). */
import type { Machine } from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import type { Scalar } from "../shared/operators.js";
import type { FlowState, LocalName } from "./flow-program.js";
import { isMap } from "./map-values.js";
import { isSet } from "./set-values.js";
import type { Value } from "./values.js";

type Values = Record<string, Scalar>;

/** `declared` is the machine with what it is composed of, not lowered yet. */
export function valuesAsWritten(declared: Machine, values: Values): Values {
  const states = new Map(declared.states.map((s) => [s.name, s]));
  const written: Values = {};
  for (const [name, value] of Object.entries(values)) {
    const whole = name.replace(/(\[[^\]]*\]|\.count)$/, "");
    const state = states.get(name) ?? states.get(whole);
    if (state?.length) {
      const count = Number(values[`${whole}.count`]);
      written[whole] ??=
        `[${Array.from({ length: count }, (_, i) => String(values[`${whole}[${i}]`])).join(", ")}]`;
    } else if (
      state?.type.name === "Duration" &&
      declared.clock &&
      typeof value === "bigint"
    ) {
      const time = value * declared.clock.step;
      written[name] =
        state.timer && state.max !== null && time > state.max
          ? `more than ${formatDuration(state.max)}`
          : time === 0n
            ? "0s"
            : formatDuration(time);
    } else written[name] = value;
  }
  return written;
}

/** A value of a flow as its design writes it: "Ok(3)", "Pair { a: 1 }". A text
 * is in quotation marks, so that no two values are written alike. */
function inWords(value: Value): string {
  if (value === null) return "unit";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `[${value.map(inWords).join(", ")}]`;
  if ("tag" in value)
    return value.value === null
      ? value.tag
      : `${value.tag}(${inWords(value.value)})`;
  if ("record" in value) {
    const fields = Object.entries(value.fields).map(
      ([name, one]) => `${name}: ${inWords(one)}`,
    );
    return fields.length
      ? `${value.record} { ${fields.join(", ")} }`
      : value.record;
  }
  if (isMap(value))
    return `{${value.map.map((pair) => pair.map(inWords).join(": ")).join(", ")}}`;
  if (isSet(value)) return `{${value.set.map(inWords).join(", ")}}`;
  return value.resource;
}

const shortName = (id: string) => id.split("#").at(-1)!;
/** Every local of a state with who has it. Within a parallel block those from
 * before it are the flow's, and what a branch has made is the branch's. */
function* localsOf(
  { frames }: FlowState,
  channelsOf: (flow: string) => ReadonlySet<string>,
): Iterable<[LocalName, Value]> {
  for (const { flow, env, threads } of frames) {
    const block = Object.values(threads ?? {})[0],
      outer = block?.outer ?? env;
    // A channel is a local too, and what is known of it is only its key.
    const channels = channelsOf(flow);
    for (const [name, value] of Object.entries(outer))
      if (!channels.has(name)) yield [{ flow, name }, value];
    for (const [branch, kept] of block?.envs.entries() ?? [])
      for (const [name, value] of Object.entries(
        branch === block!.active ? env : kept,
      ))
        if (!Object.hasOwn(outer, name) && !channels.has(name))
          yield [{ flow, branch, name }, value];
  }
}
/** What stands in a flow at each step of a trace, as its design writes it, and
 * the name each local has there: its own, and where another one is called the
 * same, with its flow or its branch before it. */
export function flowAsWritten(
  channelsOf: (flow: string) => ReadonlySet<string>,
  steps: readonly (FlowState | undefined)[],
) {
  const key = ({ flow, branch, name }: LocalName) =>
    JSON.stringify([flow, branch, name]);
  const owners = new Map<string, Map<string, LocalName>>();
  for (const state of steps)
    for (const [local] of state ? localsOf(state, channelsOf) : []) {
      const all = owners.get(local.name) ?? new Map<string, LocalName>();
      owners.set(local.name, all.set(key(local), local));
    }
  const label = (local: LocalName) => {
    const all = [...(owners.get(local.name)?.values() ?? [])];
    if (all.length < 2) return local.name;
    const flows = new Set(all.map(({ flow }) => flow)),
      inFlow = all.filter(({ flow }) => flow === local.flow);
    return [
      ...(flows.size > 1 ? [shortName(local.flow)] : []),
      ...(inFlow.length > 1 && local.branch !== undefined
        ? [`branch ${local.branch + 1}`]
        : []),
      local.name,
    ].join(", ");
  };
  const written = steps.map((state) => {
    const values: Record<string, string | boolean> = {};
    if (!state) return values;
    const set = (name: string, value: Value) => {
      values[name] = typeof value === "boolean" ? value : inWords(value);
    };
    for (const [id, env] of Object.entries(state.protocols))
      for (const [name, value] of Object.entries(env))
        set(`${shortName(id)}.${name}`, value);
    for (const [id, { type, settled, state: at, owner }] of Object.entries(
      state.resources,
    ))
      values[`${shortName(type)} ${id}`] = settled
        ? "settled by contract"
        : owner < 0
          ? `${at}, handed on`
          : at;
    for (const [local, value] of localsOf(state, channelsOf))
      set(label(local), value);
    if (state.status !== "running" && state.result !== null)
      set("result", state.result);
    return values;
  });
  return { written, label };
}
