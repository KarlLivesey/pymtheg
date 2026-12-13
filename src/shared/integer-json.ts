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

export function parseIntegerJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  // Syntax is already validated. Skip quoted text and escaped characters
  // even in browsers without JSON.parse reviver source information.
  let quoted = false;
  for (const [token] of text.matchAll(/\\.|"|-?\d[\d.eE+-]*/g)) {
    if (token === '"') quoted = !quoted;
    else if (!quoted && !exactInteger(token))
      throw Error(
        "Use whole numbers in JSON. Put integers outside ±9007199254740991 in double quotes.",
      );
  }
  return value;
}
