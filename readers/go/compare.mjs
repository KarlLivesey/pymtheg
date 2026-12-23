// SPDX-License-Identifier: MIT
// Compares the reader with Go's own packages (compare/main.go), over the
// source and the test folder of the installed Go, about 11,500 files, and
// over the short files of compare/snippets.mjs: which files each refuses, and
// where the tokens of the others start. What only the reader refuses must be
// expected, and the Go compiler must refuse it too. Also checked is that
// src/letters.rs is what Go's tables give.
//
//   node readers/go/compare.mjs
//
// Needs go and, for the token places, cargo.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { snippets, sound, stricter } from "./compare/snippets.mjs";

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
  const name = "a.go";
  const size = name.length + text.length * 3;
  const start = room(size);
  const { written } = encoder.encodeInto(
    name + text,
    new Uint8Array(memory.buffer, start, size),
  );
  // Declarations only: bodies nested deeper than the walk goes are no fault.
  const answer = read(name.length, written - name.length, true);
  const result = JSON.parse(
    decoder.decode(new Uint8Array(memory.buffer, answer, answerSize())),
  );
  const { status, diagnostics, symbols, links } = result;
  for (const { range } of [...diagnostics, ...symbols, ...links])
    if (
      !(
        range.start >= 0 &&
        range.start <= range.end &&
        range.end <= text.length
      )
    )
      throw Error(`a place outside its file: ${JSON.stringify(range)}`);
  return status === "failed" ? diagnostics[0].message : undefined;
}

/** What only the reader refuses, with the reason: files of Go's own here. */
const expected = new Map([
  ["src/internal/types/testdata/check/expr0.go", "`~` outside a constraint"],
  [
    "src/internal/types/testdata/fixedbugs/issue58612.go",
    "`.(type)` outside a type switch",
  ],
  ["test/fixedbugs/issue24470.go", "`.(type)` outside a type switch"],
  ["test/fixedbugs/issue4470.go", "`.(type)` outside a type switch"],
  ["test/fixedbugs/bug340.go", "a value as a type"],
  ["test/fixedbugs/bug358.go", "a type as a value"],
  ["test/fixedbugs/issue11614.go", "a type as a value"],
  ["test/fixedbugs/issue20233.go", "a type as a value"],
  ["test/fixedbugs/issue20245.go", "a type as a value"],
  [
    "test/fixedbugs/issue15055.go",
    "a conversion of several values, or of none",
  ],
]);
for (const [reason, texts] of Object.entries(stricter))
  for (const text of texts) expected.set(JSON.stringify(text), reason);

/** Whether the Go compiler finds a fault in a file. */
function compilerRefuses(path) {
  const { stdout, stderr, error } = spawnSync(
    "go",
    ["tool", "compile", "-p", "p", "-o", join(folder, "out.o"), path],
    { encoding: "utf8" },
  );
  if (error) throw error;
  // It is not given the packages a file imports: that is no fault of the file.
  return `${stdout}${stderr}`
    .split("\n")
    .some((line) => line && !line.includes("could not import"));
}

const letters = readFileSync(join(here, "src/letters.rs"), "utf8");
if (go("run", "./letters") !== letters)
  throw Error("src/letters.rs is not what `go run ./letters` prints");

const root = go("env", "GOROOT").trim();
const folder = mkdtempSync(join(tmpdir(), "go-snippets-"));
const differences = [];
const count = {
  snippets: 0,
  files: 0,
  "refused by both": 0,
  "refused by the reader and the compiler": 0,
  "not UTF-8": 0,
};
try {
  compare();
} finally {
  rmSync(folder, { recursive: true, force: true });
}
console.log(count);
if (count.files < 10_000)
  throw Error("Go's source and test folders were not found");
if (count.snippets !== snippets.length)
  throw Error("some snippets were not compared");
if (differences.length) {
  console.error(differences.join("\n"));
  throw Error(`${differences.length} files differ`);
}

function compare() {
  const written = snippets.map((text, index) => {
    const path = join(folder, `${index}.go`);
    writeFileSync(path, text);
    return path;
  });
  if (compilerRefuses(written[snippets.indexOf(sound)]))
    throw Error("the compiler refuses a sound file: its answers mean nothing");
  const listed = go("run", ".", folder, join(root, "src"), join(root, "test"))
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t"));
  const places = run(
    "cargo",
    ["run", "-q", "--release", "--locked", "--example", "token_places"],
    { cwd: here, input: listed.map(([path]) => `${path}\n`).join("") },
  ).split("\n");
  for (const [index, [path, theirPlaces, theirs]] of listed.entries())
    compareFile(path, theirs, places[index] === theirPlaces);
  for (const [name, reason] of expected)
    differences.push(`${name}: not refused by the reader alone (${reason})`);
}

function compareFile(path, theirs, samePlaces) {
  const bytes = readFileSync(path);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (Buffer.compare(Buffer.from(text), bytes)) {
    // The indexer refuses such a file before any reader sees it.
    count["not UTF-8"]++;
    return;
  }
  const snippet = path.startsWith(folder);
  count[snippet ? "snippets" : "files"]++;
  const name = snippet ? JSON.stringify(text) : relative(root, path);
  const ours = refusal(text);
  if (ours && theirs) count["refused by both"]++;
  else if (ours && expected.delete(name)) {
    if (compilerRefuses(path))
      count["refused by the reader and the compiler"]++;
    else differences.push(`${name}: the compiler accepts it, not "${ours}"`);
  } else if (ours || theirs)
    differences.push(
      `${name}: Go says "${theirs}", the reader "${ours ?? ""}"`,
    );
  else if (!samePlaces) differences.push(`${name}: the tokens start elsewhere`);
}
