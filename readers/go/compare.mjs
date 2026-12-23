// SPDX-License-Identifier: MIT
// Compares the reader with Go's own packages (compare/main.go), over the
// source and the test folder of the installed Go, about 11,500 files, and
// over the short files of compare/snippets.mjs: which files each refuses, and
// where the tokens of the others start. Also that src/letters.rs is what Go's
// tables give.
//
//   node readers/go/compare.mjs
//
// Needs go and, for the token places, cargo.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { snippets } from "./compare/snippets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const run = (command, args, options) =>
  execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["pipe", "pipe", "inherit"],
    ...options,
  });
const go = (...args) => run("go", args, { cwd: join(here, "compare") });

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
  [JSON.stringify("package p; var _ = ~x\n"), "`~x` as a value"],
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

if (
  go("run", "./letters") !== readFileSync(join(here, "src/letters.rs"), "utf8")
)
  throw Error("src/letters.rs is not what `go run ./letters` prints");

const root = go("env", "GOROOT").trim();
const folder = mkdtempSync(join(tmpdir(), "go-snippets-"));
let listed;
let places;
try {
  for (const [index, snippet] of snippets.entries())
    writeFileSync(join(folder, `${index}.go`), snippet);
  listed = go("run", ".", folder, join(root, "src"), join(root, "test"))
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t"));
  const files = listed.map(([path]) => path);
  places = run(
    "cargo",
    ["run", "-q", "--release", "--locked", "--example", "token_places"],
    {
      cwd: here,
      input: `${files.join("\n")}\n`,
    },
  ).split("\n");
  compare();
} finally {
  rmSync(folder, { recursive: true, force: true });
}

function compare() {
  const count = { snippets: 0, files: 0, "refused by both": 0, "refused by the reader only": 0, "not UTF-8": 0 };
  const differences = [];
  for (const [index, [path, theirPlaces, theirs]] of listed.entries()) {
    const bytes = readFileSync(path);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    if (Buffer.compare(Buffer.from(text), bytes)) {
      // The indexer refuses such a file before any reader sees it.
      count["not UTF-8"]++;
      continue;
    }
    const snippet = path.startsWith(folder);
    count[snippet ? "snippets" : "files"]++;
    const name = snippet ? JSON.stringify(text) : relative(root, path);
    const ours = refusal(text);
    if (ours && theirs) count["refused by both"]++;
    else if (ours && STRICTER.delete(name)) count["refused by the reader only"]++;
    else if (ours || theirs)
      differences.push(
        `${name}: Go says "${theirs}", the reader "${ours ?? ""}"`,
      );
    else if (places[index] !== theirPlaces)
      differences.push(`${name}: the tokens start elsewhere`);
  }
  for (const [name, what] of STRICTER)
    differences.push(`${name}: the reader should refuse it (${what})`);
  console.log(count);
  if (count.files < 10_000)
    throw Error("Go's source and test folders were not found");
  if (count.snippets !== snippets.length)
    throw Error("some snippets were not compared");
  if (differences.length) {
    console.error(differences.join("\n"));
    throw Error(`${differences.length} files differ`);
  }
}
