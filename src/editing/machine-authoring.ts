// SPDX-License-Identifier: MIT
import { authoringExpression as expression } from "./authoring-expression.js";
import { validateNumericRange } from "./numeric-range.js";
import { checkSourceName } from "./signature-source.js";
import { machineDefinitionSchema } from "./machine-data.js";

/** Create finite-machine syntax only. The canonical checker owns its meaning. */
export function machineDefinitionSource(value: unknown): string {
  const item = machineDefinitionSchema.parse(value);
  checkSourceName(item.name, "Event model");
  const sizeNames = new Set<string>();
  const sizes = (item.sizes ?? []).map((size) => {
    checkSourceName(size.name, "Size");
    if (sizeNames.has(size.name))
      throw Error(`Size names must be distinct: ${size.name}`);
    sizeNames.add(size.name);
    if (!/^\d{1,6}$/.test(size.value.trim()))
      throw Error(`Size ${size.name}: enter a whole number, such as 3.`);
    return `${size.name}: Nat = ${size.value.trim()}`;
  });
  // A size is a declared size name or a whole number.
  const sizeOf = (size: string, label: string): string => {
    const v = size.trim();
    if (!sizeNames.has(v) && !/^\d{1,6}$/.test(v))
      throw Error(`${label}: choose a declared size or enter a whole number.`);
    return v;
  };
  const binders = (
    list: { name: string; size: string }[] | undefined,
    label: string,
  ): string => {
    if (!list?.length) return "";
    const seen = new Set<string>();
    return `(${list
      .map((b) => {
        names(b.name, `${label} index`, seen);
        return `${b.name} in ${sizeOf(b.size, `${label} index ${b.name}`)}`;
      })
      .join(", ")})`;
  };
  const stateNames = new Set<string>();
  const sized = new Set<string>();
  const names = (name: string, kind: string, seen: Set<string>) => {
    checkSourceName(name, kind);
    if (seen.has(name)) throw Error(`${kind} names must be distinct: ${name}`);
    seen.add(name);
  };
  const states = item.states.map((state) => {
    names(state.name, "State", stateNames);
    let range = "";
    if (state.type === "Duration")
      range = ` in ${duration(state.min, `State ${state.name} smallest value`)}..${duration(state.max, `State ${state.name} largest value`)}`;
    else if (state.type !== "Bool") {
      const { min, max } = validateNumericRange(
        state.min,
        state.max,
        state.type,
        `State ${state.name}`,
      );
      range = ` in ${min}..${max}`;
    }
    const size = state.size?.trim()
      ? `[${sizeOf(state.size, `State ${state.name} size`)}]`
      : "";
    if (size) sized.add(state.name);
    return `  state ${state.name}${size}: ${state.type}${range} = ${expression(state.initial, "Starting value for " + state.name)};`;
  });
  const timers = (item.timers ?? []).map((timer) => {
    names(timer.name, "State", stateNames);
    const start = timer.initial.trim()
      ? ` = ${duration(timer.initial, `Timer ${timer.name} starting value`)}`
      : "";
    return `  timer ${timer.name} upto ${duration(timer.upto, `Timer ${timer.name} limit`)}${start};`;
  });
  const eventNames = new Set<string>();
  const events = item.events.map((event) => {
    names(event.name, "Event", eventNames);
    const assigned = new Set<string>();
    const updates = event.updates.map((update) => {
      if (!stateNames.has(update.state))
        throw Error(`Event ${event.name}: choose a declared state to update.`);
      const index = sized.has(update.state)
        ? `[${expression(update.index ?? "", `Which ${update.state} event ${event.name} changes`, "w")}]`
        : "";
      if (!index && update.index?.trim())
        throw Error(
          `Event ${event.name}: ${update.state} holds one value; remove the index.`,
        );
      const key = JSON.stringify([update.state, update.index?.trim() ?? ""]);
      if (assigned.has(key))
        throw Error(`Event ${event.name}: assign ${update.state} only once.`);
      assigned.add(key);
      return `    ${update.state}${index} = ${expression(update.value, "New value for " + update.state)};`;
    });
    return `  ${event.fair ? "fair " : ""}event ${event.name}${binders(event.forEach, `Event ${event.name}`)} when ${expression(event.guard, "When " + event.name + " may happen")} {\n${updates.join("\n")}\n  }`;
  });
  const invariantNames = new Set<string>();
  const invariants = item.invariants.map((rule) => {
    names(rule.name, "Safety rule", invariantNames);
    return `  invariant ${rule.name}${binders(rule.forEach, `Safety rule ${rule.name}`)} = ${expression(rule.expression, "Safety rule " + rule.name)};`;
  });
  const clock = item.clock
    ? [
        `  clock ${duration(item.clock.step, "Clock step")}${item.clock.guard?.trim() ? ` when ${expression(item.clock.guard, "When time may pass")}` : ""};`,
      ]
    : [];
  const liveNames = new Set(invariantNames);
  const eventually = (item.eventually ?? []).map((rule) => {
    names(rule.name, "Eventually rule", liveNames);
    const after = rule.after?.trim()
      ? ` after ${expression(rule.after, `When ${rule.name} starts waiting`)}`
      : "";
    return `  eventually ${rule.name}${binders(rule.forEach, `Eventually rule ${rule.name}`)}${after} = ${expression(rule.expression, "Eventually rule " + rule.name)};`;
  });
  const source = `machine ${item.name}${sizes.length ? `(${sizes.join(", ")})` : ""} {\n${[...states, ...timers, ...clock, ...events, ...invariants, ...eventually].join("\n")}\n}\n`;
  if (Buffer.byteLength(source) > 256 * 1024)
    throw Error(
      "This event model exceeds the 256 KiB authoring limit. Split it into smaller models.",
    );
  return source;
}
/** A duration literal such as `30min`, as the language writes it. */
function duration(value: string, label: string): string {
  const v = value.trim();
  if (!/^\d{1,9}(ms|s|min|h|d)$/.test(v))
    throw Error(`${label}: enter a duration such as 30s, 5min or 2h.`);
  return v;
}
