// SPDX-License-Identifier: MIT
/** Reading a report that a later Pymtheg may have written. What is written is
 * strict: docs/report.schema.json allows no field that it does not name. Who
 * reads passes over such a field first, and then asks the same schema: a field
 * that it names with a wrong value is refused as before. */
import { object } from "../shared/guards.js";

type Schema = Record<string, unknown>;
export interface KnownFields {
  value: unknown;
  /** How many things were passed over. Their names can hold any text. */
  passedOver: number;
}

/** Stands for what the schema has no alternative for. */
const unknown = Symbol("unknown");

/** `value` without what `schema` does not know: a field where it allows no
 * others, and an optional field of a kind, or for a reason, that it does not
 * list. `value` itself stays as it is. */
export function knownFields(value: unknown, schema: Schema): KnownFields {
  let passedOver = 0;
  const resolved = (part: Schema): Schema =>
    typeof part.$ref === "string"
      ? resolved(
          part.$ref
            .slice(2)
            .split("/")
            .reduce<Schema>((at, name) => at[name] as Schema, schema),
        )
      : part;
  const known = (one: unknown, part: Schema): unknown => {
    const at = resolved(part);
    if (Array.isArray(one))
      return object(at.items)
        ? one.map((item) => known(item, at.items as Schema))
        : one;
    if (!object(one)) return one;
    if (Array.isArray(at.oneOf)) {
      const meant = alternative(one, (at.oneOf as Schema[]).map(resolved));
      return meant ? known(one, meant) : unknown;
    }
    if (!object(at.properties)) return one;
    const kept: Record<string, unknown> = {};
    const before = passedOver;
    for (const [name, field] of Object.entries(one)) {
      const own = Object.hasOwn(at.properties, name)
        ? (at.properties[name] as Schema)
        : undefined;
      const read = own
        ? known(field, own)
        : at.additionalProperties === false
          ? unknown
          : field;
      // Set, `__proto__` would be no field.
      if (read !== unknown && name !== "__proto__") kept[name] = read;
      else if (Array.isArray(at.required) && at.required.includes(name)) {
        // All of it goes, and counts once.
        passedOver = before;
        return unknown;
      } else passedOver++;
    }
    return kept;
  };
  const read = known(value, schema);
  return { value: read === unknown ? value : read, passedOver };
}

/** The one that is meant: of the kind the value says it is, or the one whose
 * fields it has. A value without the kind that each of them has is broken, not
 * unknown: the first of them refuses it. */
function alternative(
  value: Record<string, unknown>,
  all: readonly Schema[],
): Schema | undefined {
  const kindOf = ({ properties }: Schema) =>
    object(properties) && object(properties.kind)
      ? properties.kind.const
      : undefined;
  if (all.every((one) => kindOf(one) !== undefined))
    return typeof value.kind === "string"
      ? all.find((one) => kindOf(one) === value.kind)
      : all[0];
  return all.find(
    ({ required }) =>
      Array.isArray(required) && required.every((name) => name in value),
  );
}
