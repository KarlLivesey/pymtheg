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
