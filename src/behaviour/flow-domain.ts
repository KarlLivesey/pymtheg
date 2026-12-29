// SPDX-License-Identifier: MIT
// Finite value domains for flow inputs and abstract operation results,
// decoded from the user's scope or enumerated from declared types.
import { memberType, typeKey, type Type } from "../semantic/core.js";
import { fieldPathType, inIntegerRange } from "../semantic/core-types.js";
import { mapOf } from "./map-values.js";
import { mapInputEntries } from "./map-input.js";
import { integerDomain } from "./integer-domain.js";
import { setOf } from "./set-values.js";
import type { Untried, Widest } from "../shared/finding.js";
import { valueKey } from "./value-identity.js";
import {
  exceedsBound,
  fieldValue,
  type Value,
  type Environment,
} from "./values.js";
import { FlowUnsupported, type FlowProgram } from "./flow-program.js";
// Follow the one-based example and row labels in the Scenario editor.
function decode(
  plan: FlowProgram,
  raw: unknown,
  type: Type,
  path: string,
): Value {
  switch (type.kind) {
    case "error":
      throw new FlowUnsupported(`Unresolved value type (${path})`);
    // A generic flow runs only as a call that fixes its type arguments.
    case "param":
      throw new FlowUnsupported(
        `A value of type parameter ${type.name} has no type to decode (${path}); try a flow that calls this one with concrete types`,
      );
    case "primitive":
      switch (type.name) {
        case "Unit":
          if (raw === null) return null;
          break;
        case "Bool":
          if (typeof raw === "boolean") return raw;
          break;
        case "String":
          if (typeof raw === "string") return raw;
          break;
        case "Int":
        case "Nat": {
          if (
            (typeof raw === "string" && /^-?\d+$/.test(raw)) ||
            (typeof raw === "number" && Number.isSafeInteger(raw))
          ) {
            const n = BigInt(raw);
            if (type.range && !inIntegerRange(n, type.range))
              throw new FlowUnsupported(
                `Value ${n} is outside ${type.range.name}'s range ${type.range.min}..${type.range.max} (${path})`,
              );
            if (type.name === "Int" || n >= 0n) return n;
          }
          break;
        }
      }
      break;
    case "list":
      if (Array.isArray(raw))
        return raw.map((x, i) =>
          decode(plan, x, type.element, `${path} / item ${i + 1}`),
        );
      break;
    // A map is a list of [key, value] pairs, or an object for String keys.
    case "map": {
      const pairs = mapInputEntries(raw, typeKey(type.key) === "String");
      if (!pairs) break;
      // Keys are compared after decoding, so 1 and "1" for a Nat are one key.
      const entries = pairs.map(([k, v], i): [Value, Value] => [
        decode(plan, k, type.key, `${path} / entry ${i + 1} / key`),
        decode(plan, v, type.value, `${path} / entry ${i + 1} / value`),
      ]);
      const seen = new Map<string, unknown>();
      for (const [i, [key]] of entries.entries()) {
        const id = valueKey(key),
          raw = pairs[i]![0];
        if (seen.has(id))
          throw new FlowUnsupported(
            `Map input keys ${JSON.stringify(seen.get(id))} and ${JSON.stringify(raw)} are the same key. Give each key once (${path} / entry ${i + 1} / key)`,
          );
        seen.set(id, raw);
      }
      return mapOf(entries);
    }
    // A set is a list of distinct elements, compared after decoding (as
    // a map's keys are).
    case "set": {
      if (!Array.isArray(raw)) break;
      const elements = raw.map((x, i) =>
        decode(plan, x, type.element, `${path} / element ${i + 1}`),
      );
      const seen = new Map<string, unknown>();
      for (const [i, element] of elements.entries()) {
        const id = valueKey(element);
        if (seen.has(id))
          throw new FlowUnsupported(
            `Set input elements ${JSON.stringify(seen.get(id))} and ${JSON.stringify(raw[i])} are the same element. Give each element once (${path} / element ${i + 1})`,
          );
        seen.set(id, raw[i]);
      }
      return setOf(elements);
    }
    case "result":
      if (
        raw &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        "tag" in raw
      ) {
        const v = raw as { tag: unknown; value?: unknown };
        if (v.tag === "Ok")
          return {
            tag: "Ok",
            value: decode(plan, v.value ?? null, type.ok, path + " / Ok"),
          };
        return decode(plan, raw, type.error, path);
      }
      break;
    case "nominal": {
      const d = plan.ir.symbols.get(type.id);
      if (d?.kind === "resource") return { resource: "@new:" + d.id };
      if (d?.kind === "interface") return someImplementation(d.name);
      if (d?.kind === "type") {
        if (
          d.fields !== null &&
          raw &&
          typeof raw === "object" &&
          !Array.isArray(raw)
        ) {
          if (
            Object.keys(raw).some(
              (key) => !d.fields!.some((f) => f.name === key),
            )
          )
            throw new FlowUnsupported(
              `Unknown field in ${d.name} scope value (${path})`,
            );
          const fields: Environment = Object.create(null) as Environment;
          for (const f of d.fields)
            fields[f.name] = decode(
              plan,
              (raw as Record<string, unknown>)[f.name],
              memberType(plan.ir, type, f.type),
              path + " / " + f.name,
            );
          return { record: d.name, fields };
        }
        if (d.fields === null) {
          const tag =
              typeof raw === "string"
                ? raw
                : raw && typeof raw === "object" && "tag" in raw
                  ? String(raw.tag)
                  : "",
            variant = d.variants.find((v) => v.name === tag);
          if (variant)
            return {
              tag,
              value: variant.payload
                ? decode(
                    plan,
                    typeof raw === "object" && raw && "value" in raw
                      ? raw.value
                      : undefined,
                    memberType(plan.ir, type, variant.payload),
                    path + " / " + tag,
                  )
                : null,
            };
        }
      }
      break;
    }
  }
  throw new FlowUnsupported(
    `Value ${JSON.stringify(raw)} is outside its declared type (${path})`,
  );
}
/** A value of an interface type: flows reach it only through the interface's
 * operations, whose contracts hold for every implementation, so one opaque
 * value stands for all of them. */
export const someImplementation = (name: string): Value => ({
  record: name,
  fields: Object.create(null) as Record<string, Value>,
});
/** The one with the most values, where one has more than one. */
export function widestOf(all: Widest[]): { widest?: Widest } {
  const widest = all.reduce<Widest | undefined>(
    (most, one) => (one.values > (most?.values ?? 1) ? one : most),
    undefined,
  );
  return widest ? { widest } : {};
}
const mostRows = 10000;
/** Every way to put them together; `why` says of what they are too many. */
export function product(
  parts: Value[][],
  why: (limit: number) => Untried,
): Value[][] {
  let count = 1;
  for (const values of parts) {
    count *= values.length;
    if (count > mostRows)
      throw new FlowUnsupported(
        "Finite input product exceeds 10000 combinations",
        why(mostRows),
      );
  }
  // Build each row once. The last input varies fastest, as in nested loops.
  const rows: Value[][] = [];
  for (let i = 0; i < count; i++) {
    const row = new Array<Value>(parts.length);
    let index = i;
    for (let j = parts.length - 1; j >= 0; j--) {
      const values = parts[j]!;
      row[j] = values[index % values.length]!;
      index = Math.floor(index / values.length);
    }
    rows.push(row);
  }
  return rows;
}
export function unusedScopeKeys(
  plan: FlowProgram,
  origin: "inputs" | "results",
) {
  return Object.keys(plan.scope[origin] ?? {}).filter(
    (key) => !plan.usedScope.has(origin + ":" + key),
  );
}
export function domain(
  plan: FlowProgram,
  type: Type,
  key: string,
  bound?: bigint,
  origin: "inputs" | "results" = "results",
  /** The input or the operation that `key` is a part of. */
  of = key,
): Value[] {
  const supplied = plan.scope[origin]?.[key];
  if (supplied) {
    plan.usedScope.add(origin + ":" + key);
    if (!supplied.length) throw new FlowUnsupported(`Empty domain for ${key}`);
    const example = (i: number) => `${origin}.${key} example ${i + 1}`;
    const values = supplied.map((raw, i) =>
      decode(plan, raw, type, example(i)),
    );
    if (bound !== undefined) {
      const index = values.findIndex((v) => exceedsBound(v, bound, type));
      if (index >= 0)
        throw new FlowUnsupported(
          `Scope for ${key} exceeds its declared bound ${bound} (${example(index)})`,
        );
    }
    // A supplied record keeps its bounded fields (`bound c.max <= 5`) too.
    if (origin === "inputs")
      for (const [path, limit] of Object.entries(plan.entry.meta.bounds)) {
        if (!path.startsWith(key + ".")) continue;
        const fields = path.slice(key.length + 1).split(".");
        const fieldType = fieldPathType(plan.ir, type, fields);
        const index = values.findIndex((v) =>
          exceedsBound(fieldValue(v, fields), limit, fieldType),
        );
        if (index >= 0)
          throw new FlowUnsupported(
            `Scope for ${path} exceeds its declared bound ${limit} (${example(index)})`,
          );
      }
    return values;
  }
  switch (type.kind) {
    case "error":
      throw new FlowUnsupported("Unresolved type domain");
    case "param":
      throw new FlowUnsupported(`Unresolved type parameter in ${key}`);
    case "primitive":
      if (type.name === "Unit") return [null];
      if (type.name === "Bool") return [false, true];
      if (type.name === "Int" || type.name === "Nat") {
        const interval = integerDomain(type.name, type.range, bound);
        if (interval)
          return Array.from(interval, (_, i) => interval.min + BigInt(i));
      }
      throw new FlowUnsupported(
        `Provide an explicit finite domain for ${key} (${type.name})`,
      );
    case "list": {
      // An owned collection within its bound: every length, each element a
      // fresh resource in its initial state (elements are interchangeable).
      const element =
        type.element.kind === "nominal"
          ? plan.ir.symbols.get(type.element.id)
          : undefined;
      if (element?.kind === "resource" && bound !== undefined && bound <= 1000n)
        return Array.from({ length: Number(bound) + 1 }, (_, n) =>
          Array.from({ length: n }, () => ({ resource: "@new:" + element.id })),
        );
      throw new FlowUnsupported(
        `Provide explicit finite list inputs for ${key}`,
      );
    }
    case "map":
    case "set":
      throw new FlowUnsupported(
        `Provide explicit finite ${type.kind} inputs for ${key}`,
      );
    case "channel":
      throw new FlowUnsupported(
        `A channel is a flow's own and never an input (${key})`,
      );
    case "result":
      return [{ tag: "Ok", value: null }]
        .flatMap(() =>
          // A bound on a Result value bounds its Ok payload.
          domain(plan, type.ok, key + ".Ok", bound, origin, of).map(
            (value) => ({
              tag: "Ok",
              value,
            }),
          ),
        )
        .concat(
          domain(plan, type.error, key, undefined, origin, of) as {
            tag: string;
            value: Value;
          }[],
        );
    case "nominal": {
      const d = plan.ir.symbols.get(type.id);
      if (d?.kind === "resource") return [{ resource: "@new:" + d.id }];
      if (d?.kind === "interface") return [someImplementation(d.name)];
      if (d?.kind === "type") {
        if (d.fields !== null)
          return product(
            d.fields.map((f) =>
              domain(
                plan,
                memberType(plan.ir, type, f.type),
                key + "." + f.name,
                // An entry input's field may be bounded (`bound c.max <= 5`).
                origin === "inputs"
                  ? plan.entry.meta.bounds[key + "." + f.name]
                  : undefined,
                origin,
                of,
              ),
            ),
            (things) => ({ things, of, isGivenBack: origin === "results" }),
          ).map((values) => ({
            record: d.name,
            fields: Object.fromEntries(
              d.fields!.map((f, i) => [f.name, values[i]!]),
            ),
          }));
        return d.variants.flatMap((v) =>
          v.payload
            ? domain(
                plan,
                memberType(plan.ir, type, v.payload),
                key + "." + v.name,
                undefined,
                origin,
                of,
              ).map((value) => ({ tag: v.name, value }))
            : [{ tag: v.name, value: null }],
        );
      }
      throw new FlowUnsupported(`Unknown nominal type ${key}`);
    }
  }
}
