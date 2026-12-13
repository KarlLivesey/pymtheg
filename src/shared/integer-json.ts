// SPDX-License-Identifier: MIT
// Scope and settings numbers must be exact integers. JSON.parse alone can
// round a fraction to an integer, including underflow to zero.
// Callers supply a decimal literal without surrounding whitespace.
export function exactInteger(literal: string): boolean {
  if (!Number.isSafeInteger(Number(literal))) return false;
  if (!/[.eE]/.test(literal)) return true;
  const [mantissa, exponent = "0"] = literal.split(/[eE]/);
  const [whole, fraction = ""] = mantissa!.split(".");
  const places = fraction.length - Number(exponent);
  // Every digit left after the shifted decimal point must be zero.
  return places <= 0 || !/[1-9]/.test((whole + fraction).slice(-places));
}

function digit(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 48 && code <= 57;
}

export function parseIntegerJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  // JSON.parse already checked the syntax. Skip strings and escape pairs.
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      while (text[++i] !== '"') {
        if (text[i] === "\\") i++;
      }
      continue;
    }
    if (!digit(text, i)) continue;
    // The sign does not affect exactness. Plain integers with at most 15
    // digits always fit, so avoid allocating a substring for those.
    const start = i;
    while (digit(text, i + 1)) i++;
    const next = text[i + 1];
    if (next === "." || next === "e" || next === "E") {
      while (i + 1 < text.length && /[\d.eE+-]/.test(text[i + 1]!)) i++;
    } else if (i - start + 1 <= 15) continue;
    if (!exactInteger(text.slice(start, i + 1)))
      throw Error(
        "Use whole numbers in JSON. Put integers outside ±9007199254740991 in double quotes.",
      );
  }
  return value;
}
