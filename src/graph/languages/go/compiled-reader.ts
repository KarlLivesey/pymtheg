// SPDX-License-Identifier: MIT
// The compiled Go reader (readers/go): one WebAssembly file, loaded with the
// first Go file it is asked for, so that a project without any pays nothing.
import { LOCAL_CALLS } from "../../link-kinds.js";
import { readOwnFile } from "../../own-files.js";
import type { Json, ParseResult } from "../../types.js";
import { count } from "../../work.js";

/**
 * The module's memory never shrinks. An instance that a large file made grow
 * past this is dropped after it, so a long run keeps no more.
 */
const MOST_KEPT_MEMORY = 64 * 1024 * 1024;

/** What the module offers (readers/go/src/module.rs). */
interface Reader {
  memory: WebAssembly.Memory;
  room(size: number): number;
  read(nameSize: number, textSize: number, declarationsOnly: boolean): number;
  answer_size(): number;
}

let compiled: WebAssembly.Module | undefined;
let reader: Reader | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function start(module: WebAssembly.Module): Reader {
  const { exports } = new WebAssembly.Instance(module);
  count("go.readerStarted");
  return exports as unknown as Reader;
}

function read(
  { memory, ...module }: Reader,
  name: string,
  text: string,
  declarationsOnly: boolean,
) {
  // UTF-8 takes at most three bytes for a UTF-16 unit. Any call can grow the
  // memory, which replaces its buffer: it is looked at after each.
  const size = (name.length + text.length) * 3;
  const place = module.room(size);
  const input = new Uint8Array(memory.buffer, place, size);
  const nameSize = encoder.encodeInto(name, input).written;
  const rest = input.subarray(nameSize);
  const textSize = encoder.encodeInto(text, rest).written;
  const answer = module.read(nameSize, textSize, declarationsOnly);
  const json = new Uint8Array(memory.buffer, answer, module.answer_size());
  const result = JSON.parse(decoder.decode(json)) as ParseResult;
  for (const link of result.links) {
    if (link.kind !== "calls") continue;
    const data = link.data as { [key: string]: Json } | undefined;
    if (!data?.localParameter && !data?.localBinding) continue;
    link.kind = LOCAL_CALLS;
    const { start } = (data.localParameter ?? { start: 0 }) as {
      start: number;
    };
    data.through = data.localBinding
      ? "local"
      : isResult(text, start)
        ? "result"
        : "parameter";
  }
  return result;
}

/** Whether a name in a signature stands in its results: their list opens
 * right after another one closes (`func F(n int) (stop func())`). */
function isResult(text: string, at: number): boolean {
  let open = at;
  for (let depth = 0; open >= 0; open--) {
    const c = text[open]!;
    if (c === ")") depth++;
    else if (c === "(" && depth-- === 0) break;
  }
  return /\)\s*$/.test(text.slice(Math.max(0, open - 200), Math.max(0, open)));
}

/**
 * What a Go file declares and uses; `declarationsOnly` leaves out bodies,
 * notes and fingerprints, which nothing reads of a dependency. A file the
 * module cannot finish, such as one that needs more stack than there is,
 * fails alone: it is reported so, and the next file gets a new instance, as
 * the memory of the stopped one cannot be trusted. That failure is
 * transient: how much stack there is depends on the caller too.
 */
export function readGoFile(
  path: string,
  text: string,
  declarationsOnly = false,
): ParseResult {
  compiled ??= new WebAssembly.Module(
    new Uint8Array(readOwnFile("go", "readers/go/go-reader.wasm")),
  );
  try {
    reader ??= start(compiled);
    const name = path.slice(path.lastIndexOf("/") + 1);
    const result = read(reader, name, text, declarationsOnly);
    if (reader.memory.buffer.byteLength > MOST_KEPT_MEMORY) reader = undefined;
    return result;
  } catch (error) {
    reader = undefined;
    count("go.readerStopped");
    const reason = error instanceof Error ? error.message : String(error);
    return {
      status: "failed",
      failureKind: "transient",
      diagnostics: [{ message: `the Go reader stopped: ${reason}` }],
      symbols: [],
      links: [],
    };
  }
}
