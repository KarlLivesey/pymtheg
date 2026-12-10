// SPDX-License-Identifier: MIT
/**
 * A saved session body as JSON lines of bounded size, written and read a
 * line at a time, so that saving or reading a large value (a project's
 * implements decisions) never holds a line, or a second whole copy of the
 * value, beyond `LINE_BUDGET` characters (one string longer than that is
 * a line of its own).
 *
 * - The first line lists the entries (module, name, key) and which value
 *   each has: a value set under two names (one record two builds share) is
 *   written once and read back as one object.
 * - Each value is then a sequence of lines. A value whose JSON fits the
 *   budget is one line (`["v", value]`). A larger array or object is
 *   opened (`["a"]`, `["o"]`) and closed (`["e"]`); between, its small
 *   items are written together up to the budget (`["i", ...items]`,
 *   `["f", [key, value], ...]`), and each large one is opened in turn (an
 *   object's large field after its key: `["k", key]`), at any depth.
 */
import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { SavedEntry } from "./session.js";

/** The characters of JSON a line holds at most (one item may fill it). */
const LINE_BUDGET = 1 << 20;

/**
 * The length of `value`'s JSON, or more than `limit` once it is known to
 * exceed it (counting stops there).
 */
function sizeUpTo(value: unknown, limit: number): number {
  if (Array.isArray(value)) {
    let size = 2;
    for (const item of value) {
      size += sizeUpTo(item, limit - size) + 1;
      if (size > limit) return size;
    }
    return size;
  }
  if (typeof value === "object" && value !== null) {
    let size = 2;
    for (const [key, item] of Object.entries(value)) {
      size += JSON.stringify(key).length + 2;
      size += sizeUpTo(item, limit - size);
      if (size > limit) return size;
    }
    return size;
  }
  return (JSON.stringify(value) ?? "null").length;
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
    const line = (text: string) => writeSync(fd, `${text}\n`);
    /** Small parts written together, one line per budget. */
    const batch = (tag: string) => {
      let parts: string[] = [];
      let size = 0;
      const flush = () => {
        if (parts.length) line(`[${JSON.stringify(tag)},${parts.join(",")}]`);
        parts = [];
        size = 0;
      };
      const add = (text: string) => {
        if (size + text.length > LINE_BUDGET) flush();
        parts.push(text);
        size += text.length + 1;
      };
      return { add, flush };
    };
    const small = (value: unknown) =>
      sizeUpTo(value, LINE_BUDGET) <= LINE_BUDGET;
    const large = (value: unknown): void => {
      // A long string cannot be split: it is its own line.
      if (typeof value !== "object" || value === null) {
        line(JSON.stringify(["v", value]));
        return;
      }
      if (Array.isArray(value)) {
        line(`["a"]`);
        const items = batch("i");
        for (const item of value) {
          if (small(item)) items.add(JSON.stringify(item) ?? "null");
          else {
            items.flush();
            large(item);
          }
        }
        items.flush();
      } else {
        line(`["o"]`);
        const fields = batch("f");
        for (const [key, item] of Object.entries(value)) {
          if (small(item)) fields.add(JSON.stringify([key, item]));
          else {
            fields.flush();
            line(JSON.stringify(["k", key]));
            large(item);
          }
        }
        fields.flush();
      }
      line(`["e"]`);
    };
    line(JSON.stringify(refs));
    for (const value of values)
      if (small(value)) line(JSON.stringify(["v", value]));
      else large(value);
  } finally {
    closeSync(fd);
  }
}

/** The lines of the file at `path`, read a block at a time. */
function* lines(path: string): Generator<string, void, undefined> {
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

/** Sets an own property, whatever its name (`__proto__` too). */
function setField(object: object, key: string, value: unknown): void {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Reads what `writeBody` wrote; throws on anything else. */
export function readBody(path: string): SavedEntry[] {
  const next = lines(path);
  // Each distinct string once, as a copy of its own: a string a parse
  // returns may refer to the whole line it came from, and a value repeated
  // in many places (an id) is one string in a value built in memory too.
  const strings = new Map<string, string>();
  const own = (text: string): string => {
    let kept = strings.get(text);
    if (kept === undefined) {
      kept = Buffer.from(text, "utf16le").toString("utf16le");
      strings.set(kept, kept);
    }
    return kept;
  };
  const share = (value: unknown): unknown => {
    if (typeof value === "string") return own(value);
    if (Array.isArray(value))
      for (let i = 0; i < value.length; i++) value[i] = share(value[i]);
    else if (typeof value === "object" && value !== null)
      for (const key of Object.keys(value))
        setField(value, key, share(Reflect.get(value, key)));
    return value;
  };
  try {
    const take = (): unknown[] => {
      const line = next.next();
      if (line.done) throw Error("saved body ends early");
      const parsed = share(JSON.parse(line.value));
      if (!Array.isArray(parsed)) throw Error("saved body line malformed");
      return parsed;
    };
    /** The value that begins with `first`. */
    const value = (first: unknown[]): unknown => {
      if (first[0] === "v" && first.length === 2) return first[1];
      if (first[0] === "a" && first.length === 1) {
        const array: unknown[] = [];
        for (let line = take(); line[0] !== "e"; line = take())
          if (line[0] === "i")
            for (const item of line.slice(1)) array.push(item);
          else array.push(value(line));
        return array;
      }
      if (first[0] === "o" && first.length === 1) {
        const object = {};
        for (let line = take(); line[0] !== "e"; line = take())
          if (line[0] === "f")
            for (const field of line.slice(1)) {
              if (
                !Array.isArray(field) ||
                field.length !== 2 ||
                typeof field[0] !== "string"
              )
                throw Error("saved body field malformed");
              setField(object, field[0], field[1]);
            }
          else if (line[0] === "k" && typeof line[1] === "string")
            setField(object, line[1], value(take()));
          else throw Error("saved body object malformed");
        return object;
      }
      throw Error("saved body value malformed");
    };
    const refs = take();
    if (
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
    for (let i = 0; i < count; i++) values.push(value(take()));
    if (!next.next().done) throw Error("saved body has more than it lists");
    return listed.map(([module, name, key, at]) => [
      module,
      name,
      key,
      values[at],
    ]);
  } finally {
    // Closes the file on every way out, a malformed line included.
    next.return();
  }
}
