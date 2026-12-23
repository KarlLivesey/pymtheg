// SPDX-License-Identifier: MIT
// Compares which files go-reader.wasm refuses with which ones Go's own
// packages refuse (compare/main.go), over the source and the test folder of
// the installed Go: about 11,500 files, many of them wrong on purpose.
//
//   node readers/go/compare.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const go = (...args) =>
  execFileSync("go", args, {
    cwd: join(here, "compare"),
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
  });

const module = new WebAssembly.Module(
  readFileSync(join(here, "go-reader.wasm")),
);
const {
  memory,
  room,
  read,
  answer_size: answerSize,
} = new WebAssembly.Instance(module).exports;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Why the reader refuses this text, or undefined. */
function refusal(text) {
  // UTF-8 takes at most three bytes for a UTF-16 unit. The calls can grow the
  // memory, which replaces its buffer: it is looked at after each.
  const size = text.length * 3;
  const start = room(size);
  const { written } = encoder.encodeInto(
    text,
    new Uint8Array(memory.buffer, start, size),
  );
  const answer = read(written);
  const json = decoder.decode(
    new Uint8Array(memory.buffer, answer, answerSize()),
  );
  if (!json) return undefined;
  const { message, range } = JSON.parse(json);
  if (
    !(range.start >= 0 && range.start <= range.end && range.end <= text.length)
  )
    throw Error(`a failure outside its file: ${json}`);
  return message;
}

/**
 * What only this reader refuses: go/parser leaves these to the type checker,
 * and the compiler refuses them all.
 */
const STRICTER = new Map([
  ["src/internal/types/testdata/check/expr0.go", "`~x` as a value"],
  ["src/internal/types/testdata/fixedbugs/issue58612.go", "`.(type)` outside a type switch"],
  ["test/fixedbugs/issue24470.go", "`.(type)` outside a type switch"],
  ["test/fixedbugs/issue4470.go", "`.(type)` outside a type switch"],
  ["test/fixedbugs/bug340.go", "a value as a case of a type switch"],
  ["test/fixedbugs/bug358.go", "a type as a value"],
  ["test/fixedbugs/issue11614.go", "a type as a value"],
  ["test/fixedbugs/issue20233.go", "a type as a value"],
  ["test/fixedbugs/issue20245.go", "a type as a value"],
  ["test/fixedbugs/issue15055.go", "a conversion of several values"],
]);

const root = go("env", "GOROOT").trim();
const listed = go("run", ".", join(root, "src"), join(root, "test"));
const count = { files: 0, "refused by both": 0,
  "refused by the reader only": 0, "not UTF-8": 0 };
const differences = [];
for (const line of listed.trimEnd().split("\n")) {
  const [path, theirs] = line.split("\t");
  count.files++;
  const bytes = readFileSync(path);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (Buffer.compare(Buffer.from(text), bytes)) {
    // The indexer refuses such a file before any reader sees it.
    count["not UTF-8"]++;
    continue;
  }
  const name = relative(root, path);
  const ours = refusal(text);
  if (ours && theirs) count["refused by both"]++;
  else if (ours && STRICTER.delete(name)) count["refused by the reader only"]++;
  else if (ours || theirs)
    differences.push(
      `${name}: Go says "${theirs}", the reader "${ours ?? ""}"`,
    );
}
console.log(count);
if (count.files < 10_000)
  throw Error("Go's source and test folders were not found");
for (const [name, what] of STRICTER)
  differences.push(`${name}: expected to be refused by the reader (${what})`);
if (differences.length) {
  console.error(differences.join("\n"));
  throw Error(`${differences.length} files differ`);
}
