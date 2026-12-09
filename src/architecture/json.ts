// SPDX-License-Identifier: MIT
/** Retained foreign JSON is data. Keep numbers that JS cannot represent exactly
 * as explicit literal records for display; never silently round them. */
export function parseArchitectureJson(text: string): {
  value: unknown;
  exactNumbers: number;
} {
  const json = text.startsWith("\uFEFF") ? text.slice(1) : text;
  // A number stands first or after ":", "," or "[" (spaces between): text
  // with none of those before a digit holds no number, and parses as is.
  // (A digit after them inside a string only takes the full path.)
  if (!/(?:^|[:,[])\s*-?\d/.test(json))
    return { value: JSON.parse(json) as unknown, exactNumbers: 0 };
  let exactNumbers = 0;
  const value: unknown = JSON.parse(
    json,
    (_key: string, value: unknown, context?: { source?: string }) => {
      if (
        typeof value === "number" &&
        (!Number.isSafeInteger(value) || Object.is(value, -0))
      ) {
        if (typeof context?.source !== "string")
          throw Error(
            "Exact JSON numeric literals require the supported Node runtime",
          );
        exactNumbers++;
        return { $exactNumber: context.source };
      }
      return value;
    },
  );
  return { value, exactNumbers };
}
