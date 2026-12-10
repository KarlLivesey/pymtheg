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

/** Values in hand for texts made from them (`withKnownJson`), by text. */
const known = new Map<string, unknown>();

/** Whether `parseArchitectureJson` reads `value`'s JSON text back as
 * `value` itself: it holds no number that reader keeps as a literal. */
function plainNumbers(value: unknown): boolean {
  const stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "number") {
      if (!Number.isSafeInteger(v) || Object.is(v, -0)) return false;
    } else if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (v !== null && typeof v === "object")
      for (const x of Object.values(v)) stack.push(x);
  }
  return true;
}

/** Runs `work` with each text of `pairs`, made as `JSON.stringify` of its
 * value (a value read from JSON), read by `readArchitectureJson` as that
 * value rather than parsed again: a load's plan documents, read whole by the
 * index and the planning-record rows of the save it makes. A value holding a
 * number `parseArchitectureJson` keeps as a literal is parsed as before. */
export async function withKnownJson<T>(
  pairs: Iterable<readonly [string, unknown]>,
  work: () => Promise<T>,
): Promise<T> {
  const added: (readonly [string, unknown])[] = [];
  for (const pair of pairs)
    if (!known.has(pair[0]) && plainNumbers(pair[1])) {
      known.set(pair[0], pair[1]);
      added.push(pair);
    }
  try {
    return await work();
  } finally {
    for (const [text, value] of added)
      if (known.get(text) === value) known.delete(text);
  }
}

/** `parseArchitectureJson`, giving the value in hand for a text
 * `withKnownJson` knows. That value is shared: a reader must not change it. */
export function readArchitectureJson(
  text: string,
): ReturnType<typeof parseArchitectureJson> {
  return known.size && known.has(text)
    ? { value: known.get(text), exactNumbers: 0 }
    : parseArchitectureJson(text);
}
