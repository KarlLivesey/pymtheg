// SPDX-License-Identifier: MIT
// The compiled Go reader (readers/go): one WebAssembly file, loaded with the
// first Go file it is asked for, so that a project without any pays nothing.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { InstallationError } from "../../installation-error.js";
import type { ParseResult } from "../../types.js";
import { count } from "../../work.js";

/** Resolved from this file: the same from dist/ and an installed package. */
const FOLDER = new URL("../../../../readers/go/", import.meta.url);
const FILE = fileURLToPath(new URL("go-reader.wasm", FOLDER));
/**
 * The module's memory never shrinks. An instance that a large file made grow
 * past this is dropped after it, so a long run keeps no more.
 */
const MOST_KEPT_MEMORY = 64 * 1024 * 1024;

/** What the module offers (readers/go/src/module.rs). */
interface Reader {
  memory: WebAssembly.Memory;
  room(size: number): number;
  read(nameSize: number, textSize: number): number;
  answer_size(): number;
}

let compiled: WebAssembly.Module | undefined;
let reader: Reader | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The module, once its bytes are those the build recorded. */
function load(): WebAssembly.Module {
  try {
    const bytes = readFileSync(FILE);
    const { sha256 } = JSON.parse(
      readFileSync(new URL("manifest.json", FOLDER), "utf8"),
    ) as { sha256: string };
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw Error("its sha256 is not the one in manifest.json");
    return new WebAssembly.Module(bytes);
  } catch (error) {
    throw new InstallationError(FILE, error);
  }
}

function start(module: WebAssembly.Module): Reader {
  const { exports } = new WebAssembly.Instance(module);
  count("go.readerStarted");
  return exports as unknown as Reader;
}

function read({ memory, ...module }: Reader, name: string, text: string) {
  // UTF-8 takes at most three bytes for a UTF-16 unit. Any call can grow the
  // memory, which replaces its buffer: it is looked at after each.
  const size = (name.length + text.length) * 3;
  const place = module.room(size);
  const input = new Uint8Array(memory.buffer, place, size);
  const nameSize = encoder.encodeInto(name, input).written;
  const rest = input.subarray(nameSize);
  const textSize = encoder.encodeInto(text, rest).written;
  const answer = module.read(nameSize, textSize);
  const json = new Uint8Array(memory.buffer, answer, module.answer_size());
  return JSON.parse(decoder.decode(json)) as ParseResult;
}

/**
 * What a Go file declares; its bodies are not read. A file the module cannot
 * finish, such as one that needs more stack than there is, fails alone: it is
 * reported so, and the next file gets a new instance, as the memory of the
 * stopped one cannot be trusted. That failure is transient: how much stack
 * there is depends on the caller too. Throws an `InstallationError` when the
 * module itself cannot be loaded.
 */
export function readDeclarations(path: string, text: string): ParseResult {
  compiled ??= load();
  try {
    reader ??= start(compiled);
    const result = read(reader, path.slice(path.lastIndexOf("/") + 1), text);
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
