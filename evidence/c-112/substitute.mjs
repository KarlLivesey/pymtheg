// SPDX-License-Identifier: MIT
// C-112: copy the captured C-107 analyze request, replacing only the result
// of crates/bevy_render/src/lib.rs with a fresh parse of the unmodified file
// by the given build root (its dist and grammar). Every other byte of the
// request is the captured one. The retained request is only read.
//   node substitute.mjs <buildRoot> <captured.v8> <bevy checkout> <out.v8>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deserialize, serialize } from "node:v8";

const [root, captured, checkout, out] = process.argv
  .slice(2)
  .map((p) => resolve(p));
const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const target = "crates/bevy_render/src/lib.rs";
const text = readFileSync(join(checkout, target), "utf8");
assert.equal(
  sha256(text),
  "ad9e33869fff376e4f138e68b49f33367b012b0a486342eaafae21da5cece183",
);
const bytes = readFileSync(captured);
const request = deserialize(bytes);
assert.equal(request.phase, "analyze");
const entries = request.context.files.filter((f) => f.path === target);
assert.equal(entries.length, 1);
const [entry] = entries;
const before = {
  status: entry.result.status,
  diagnostics: entry.result.diagnostics.map((d) => d.message),
  symbols: entry.result.symbols.length,
  links: entry.result.links.length,
};
assert.equal(before.status, "failed");

const { parseRust } = await import(
  pathToFileURL(join(root, "dist/graph/languages/rust/parse.js")).href
);
entry.result = await parseRust({ path: target, text });
const after = {
  status: entry.result.status,
  diagnostics: entry.result.diagnostics.map((d) => d.message),
  symbols: entry.result.symbols.length,
  links: entry.result.links.length,
  diagnosticModule: entry.result.symbols.some(
    (s) => s.name === "diagnostic" && /mod/i.test(s.kind),
  ),
};
const written = serialize(request);
writeFileSync(out, written);
// Every other file entry and every context record must be unchanged.
const original = deserialize(bytes);
const copy = deserialize(written);
assert.equal(copy.context.files.length, original.context.files.length);
let unchanged = 0;
for (let i = 0; i < original.context.files.length; i++) {
  const a = original.context.files[i];
  const b = copy.context.files[i];
  assert.equal(a.path, b.path);
  if (a.path === target) continue;
  assert.deepEqual(b, a);
  unchanged++;
}
assert.deepEqual(copy.context.contextFiles, original.context.contextFiles);
for (const key of Object.keys(original.context))
  if (!["files", "contextFiles"].includes(key))
    assert.deepEqual(copy.context[key], original.context[key], key);
console.log(
  JSON.stringify(
    {
      captured: { sha256: sha256(bytes), bytes: bytes.length },
      substituted: { sha256: sha256(written), bytes: written.length },
      file: target,
      sourceSha256: sha256(text),
      grammarSha256: sha256(
        readFileSync(join(root, "grammars/rust/tree-sitter-rust.wasm")),
      ),
      before,
      after,
      unchangedFiles: unchanged,
      contextFiles: copy.context.contextFiles.length,
      links: copy.context.files.reduce((t, f) => t + f.result.links.length, 0),
    },
    null,
    2,
  ),
);
