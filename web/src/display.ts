// SPDX-License-Identifier: MIT
// Text for a value read from an untyped report or edit field: scalars as
// written, structured values as JSON rather than "[object Object]".
export function displayValue(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
    case "undefined":
      return String(value);
    case "symbol":
      return value.toString();
    default:
      return value === null ? "null" : (JSON.stringify(value) ?? "");
  }
}

/** A record's ID as shown beside its title: a readable ID (R1, auth-login)
 * as it is, a long generated one (such as a UUID) cut to its first eight
 * characters, since the title already names the record. */
export function shownRecordId(id: string): string {
  const bare = id.replace(/^plan:/, "");
  return bare.length > 16 ? bare.slice(0, 8) + "…" : bare;
}
