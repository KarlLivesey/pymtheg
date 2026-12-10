// SPDX-License-Identifier: MIT
/**
 * A saved session body as JSON lines, written and read a page at a time,
 * so that saving or reading a large value (a project's implements
 * decisions) never holds a second whole copy of it as one string.
 *
 * - The first line lists the entries (module, name, key) and which value
 *   each has: a value set under two names (one record two builds share) is
 *   written once and read back as one object.
 * - Each value is then one line with every array longer than `PAGE` left
 *   out, in its place a mark with the array's length, followed by the
 *   arrays' elements, `PAGE` to a line, in the order the marks appear.
 */
import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { SavedEntry } from "./session.js";

/** Elements of a long array per line. */
const PAGE = 4096;
/** The mark of an array left out of a value's line. */
const PAGED = "\u0000paged";

/** `value` with its long arrays left out, those arrays in `long`. */
function outline(value: unknown, long: unknown[][]): unknown {
  if (Array.isArray(value)) {
    if (value.length <= PAGE) return value.map((item) => outline(item, long));
    long.push(value);
    return { [PAGED]: value.length };
  }
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, outline(item, long)]),
    );
  return value;
}

/** Writes `entries` to `path` (an existing file is replaced). */
export function writeBody(path: string, entries: readonly SavedEntry[]): void {
  const values: unknown[] = [];
  const refs = entries.map(([module, name, key, value]) => {
    let at = values.indexOf(value);
    if (at < 0) at = values.push(value) - 1;
    return [module, name, key, at] as const;
  });
  const fd = openSync(path, "w");
  try {
    const line = (item: unknown) => writeSync(fd, `${JSON.stringify(item)}\n`);
    line(refs);
    for (const value of values) {
      const long: unknown[][] = [];
      line(outline(value, long));
      for (const array of long)
        for (let at = 0; at < array.length; at += PAGE)
          line(array.slice(at, at + PAGE));
    }
  } finally {
    closeSync(fd);
  }
}

/** The lines of the file at `path`, read a block at a time. */
function* lines(path: string): Generator<string> {
  const fd = openSync(path, "r");
  try {
    const block = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const read = readSync(fd, block, 0, block.length, null);
      if (read === 0) break;
      const text = rest + decoder.write(block.subarray(0, read));
      const parts = text.split("\n");
      rest = parts.pop()!;
      yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    closeSync(fd);
  }
}

const isMark = (value: object): value is { [PAGED]: number } =>
  Object.keys(value).length === 1 &&
  Number.isSafeInteger(Reflect.get(value, PAGED));

/** Reads what `writeBody` wrote; throws on anything else. */
export function readBody(path: string): SavedEntry[] {
  const next = lines(path);
  const take = (): unknown => {
    const line = next.next();
    if (line.done) throw Error("saved body ends early");
    return JSON.parse(line.value);
  };
  // Puts the long arrays back, in the order `outline` left them out.
  const restore = (value: unknown, long: unknown[][]): unknown => {
    if (Array.isArray(value)) return value.map((item) => restore(item, long));
    if (typeof value !== "object" || value === null) return value;
    if (isMark(value)) {
      const array: unknown[] = [];
      long.push(array);
      return array;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restore(item, long)]),
    );
  };
  const refs = take();
  if (
    !Array.isArray(refs) ||
    !refs.every(
      (ref) =>
        Array.isArray(ref) &&
        ref.length === 4 &&
        typeof ref[0] === "string" &&
        typeof ref[1] === "string" &&
        typeof ref[2] === "string" &&
        Number.isSafeInteger(ref[3]),
    )
  )
    throw Error("saved body entries malformed");
  const listed = refs as [string, string, string, number][];
  const count = Math.max(-1, ...listed.map((ref) => ref[3])) + 1;
  const values: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const outlined = take();
    const long: unknown[][] = [];
    const lengths: number[] = [];
    // Marks are found in order; each array's length comes from its mark.
    const collect = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(collect);
      else if (typeof value === "object" && value !== null) {
        if (isMark(value)) lengths.push(value[PAGED]);
        else Object.values(value).forEach(collect);
      }
    };
    collect(outlined);
    values.push(restore(outlined, long));
    long.forEach((array, at) => {
      while (array.length < lengths[at]!) {
        const page = take();
        if (!Array.isArray(page) || array.length + page.length > lengths[at]!)
          throw Error("saved body page malformed");
        for (const item of page) array.push(item);
      }
    });
  }
  if (!next.next().done) throw Error("saved body has more than it lists");
  return listed.map(([module, name, key, at]) => [
    module,
    name,
    key,
    values[at],
  ]);
}
