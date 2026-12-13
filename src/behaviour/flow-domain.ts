// SPDX-License-Identifier: MIT
// Finite value domains for flow inputs and abstract operation results,
// decoded from the user's scope or enumerated from declared types.
import { memberType, typeKey, type Type } from "../semantic/core.js";
import { isMap, mapOf } from "./map-values.js";
import { isSet, setOf } from "./set-values.js";
import { valueKey } from "./value-identity.js";
import { fieldValue, type Value, type Environment } from "./values.js";
import { FlowUnsupported, type FlowProgram } from "./flow-program.js";
function decode(plan: FlowProgram, raw: unknown, type: Type): Value {
  switch (type.kind) {
    case "error":
      throw new FlowUnsupported("Unresolved value type");
    // A generic flow runs only as a call that fixes its type arguments.
    case "param":
      throw new FlowUnsupported(
        `A value of type parameter ${type.name} has no type to decode; try a flow that calls this one with concrete types`,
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
            if (type.name === "Int" || n >= 0n) return n;
          }
          break;
        }
      }
      break;
    case "list":
      if (Array.isArray(raw))
        return raw.map((x) => decode(plan, x, type.element));
      break;
    // A map is a list of [key, value] pairs, or an object for String keys.
    case "map": {
      const pairs = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object" && typeKey(type.key) === "String"
          ? Object.entries(raw)
          : null;
      if (!pairs?.every((p) => Array.isArray(p) && p.length === 2)) break;
      // Keys are compared after decoding, so 1 and "1" for a Nat are one key.
      const entries = (pairs as [unknown, unknown][]).map(
        ([k, v]): [Value, Value] => [
          decode(plan, k, type.key),
          decode(plan, v, type.value),
        ],
      );
      const seen = new Map<string, unknown>();
      for (const [i, [key]] of entries.entries()) {
        const id = valueKey(key),
          raw = (pairs[i] as unknown[])[0];
        if (seen.has(id))
          throw new FlowUnsupported(
            `Map input keys ${JSON.stringify(seen.get(id))} and ${JSON.stringify(raw)} are the same key; give each key once`,
          );
        seen.set(id, raw);
      }
      return mapOf(entries);
    }
    // A set is a list of distinct elements, compared after decoding (as
    // a map's keys are).
    case "set": {
      if (!Array.isArray(raw)) break;
      const elements = raw.map((x) => decode(plan, x, type.element));
      const seen = new Map<string, unknown>();
      for (const [i, element] of elements.entries()) {
        const id = valueKey(element);
        if (seen.has(id))
          throw new FlowUnsupported(
            `Set input elements ${JSON.stringify(seen.get(id))} and ${JSON.stringify(raw[i])} are the same element; give each element once`,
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
          return { tag: "Ok", value: decode(plan, v.value ?? null, type.ok) };
        return decode(plan, raw, type.error);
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
            throw new FlowUnsupported(`Unknown field in ${d.name} scope value`);
          const fields: Environment = Object.create(null) as Environment;
          for (const f of d.fields)
            fields[f.name] = decode(
              plan,
              (raw as Record<string, unknown>)[f.name],
              memberType(plan.ir, type, f.type),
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
                  )
                : null,
            };
        }
      }
      break;
    }
  }
  throw new FlowUnsupported(
    `Value ${JSON.stringify(raw)} is outside its declared type`,
  );
}
/** A value of an interface type: flows reach it only through the interface's
 * operations, whose contracts hold for every implementation, so one opaque
 * value stands for all of them. */
export const someImplementation = (name: string): Value => ({
  record: name,
  fields: Object.create(null) as Record<string, Value>,
});
export function product(parts: Value[][]): Value[][] {
  let rows: Value[][] = [[]];
  for (const values of parts) {
    if (rows.length * values.length > 10000)
      throw new FlowUnsupported(
        "Finite input product exceeds 10000 combinations",
      );
    rows = rows.flatMap((row) => values.map((value) => [...row, value]));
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
): Value[] {
  const supplied = plan.scope[origin]?.[key];
  if (supplied) {
    plan.usedScope.add(origin + ":" + key);
    if (!supplied.length) throw new FlowUnsupported(`Empty domain for ${key}`);
    const values = supplied.map((raw) => decode(plan, raw, type));
    const sized = (v: Value): bigint =>
      typeof v === "bigint"
        ? v
        : Array.isArray(v)
          ? BigInt(v.length)
          : isMap(v)
            ? BigInt(v.map.length)
            : isSet(v)
              ? BigInt(v.set.length)
              : type.kind === "result" &&
                  v &&
                  typeof v === "object" &&
                  "tag" in v &&
                  v.tag === "Ok"
                ? sized(v.value)
                : 0n;
    if (bound !== undefined && values.some((v) => sized(v) > bound))
      throw new FlowUnsupported(
        `Scope for ${key} exceeds its declared bound ${bound}`,
      );
    // A supplied record keeps its bounded fields (`bound c.max <= 5`) too.
    if (origin === "inputs")
      for (const [path, limit] of Object.entries(plan.entry.meta.bounds))
        if (
          path.startsWith(key + ".") &&
          values.some((v) => {
            const at = fieldValue(v, path.slice(key.length + 1).split("."));
            return typeof at === "bigint" && at > limit;
          })
        )
          throw new FlowUnsupported(
            `Scope for ${path} exceeds its declared bound ${limit}`,
          );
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
      // Every Nat up to the bound, within a ranged type's own range.
      if (type.name === "Nat" && bound !== undefined && bound <= 1000n)
        return Array.from({ length: Number(bound) + 1 }, (_, i) =>
          BigInt(i),
        ).filter(
          (n) => !type.range || (n >= type.range.min && n <= type.range.max),
        );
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
          domain(plan, type.ok, key + ".Ok", bound, origin).map((value) => ({
            tag: "Ok",
            value,
          })),
        )
        .concat(
          domain(plan, type.error, key, undefined, origin) as {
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
              ),
            ),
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
              ).map((value) => ({ tag: v.name, value }))
            : [{ tag: v.name, value: null }],
        );
      }
      throw new FlowUnsupported(`Unknown nominal type ${key}`);
    }
  }
}
