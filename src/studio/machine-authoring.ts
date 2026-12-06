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
    if (state.type !== "Bool") {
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
    return `  event ${event.name}${binders(event.forEach, `Event ${event.name}`)} when ${expression(event.guard, "When " + event.name + " may happen")} {\n${updates.join("\n")}\n  }`;
  });
  const invariantNames = new Set<string>();
  const invariants = item.invariants.map((rule) => {
    names(rule.name, "Safety rule", invariantNames);
    return `  invariant ${rule.name}${binders(rule.forEach, `Safety rule ${rule.name}`)} = ${expression(rule.expression, "Safety rule " + rule.name)};`;
  });
  const source = `machine ${item.name}${sizes.length ? `(${sizes.join(", ")})` : ""} {\n${[...states, ...events, ...invariants].join("\n")}\n}\n`;
  if (Buffer.byteLength(source) > 256 * 1024)
    throw Error(
      "This event model exceeds the 256 KiB authoring limit. Split it into smaller models.",
    );
  return source;
}
