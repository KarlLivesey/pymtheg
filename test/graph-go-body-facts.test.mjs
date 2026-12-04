// SPDX-License-Identifier: MIT
// OBS-4: the Go module records body facts for every function and method
// declaration in its parse output, so observation never reparses
// (docs/changes/OBS-0.md, "Body categories"). They sit in the file's data,
// keyed by symbol key, not in symbol data, which the position-independent
// surface and implements keys hash.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { dump, SAMPLE } from "./fixtures/graph-go-body-facts/dump.mjs";

const fixture = (path) =>
  fileURLToPath(
    new URL(`./fixtures/graph-go-body-facts/${path}`, import.meta.url),
  );
const declaration = (symbol) =>
  symbol.kind === "function" ||
  // Interface elements (`Shape.Area`) are methods without a declaration.
  (symbol.kind === "method" && symbol.identity.startsWith("("));

test("Go functions and methods record their body category and fail-fast call", async () => {
  const { files, symbols, links } = await dump(fixture("project"));
  const path = "stubs/stubs.go";
  const text = await readFile(fixture(`project/${path}`), "utf8");
  const { bodies } = files.find((file) => file.path === path).data;
  assert.deepEqual(bodies, {
    // Assembly-backed: no body; start is the declaration's end.
    "function:67:Add": { body: { kind: "declaration-only", start: 89 } },
    // A comment is not a statement.
    "function:91:Empty": { body: { kind: "empty", start: 104 } },
    // The scaffold's stub.
    "function:129:Stub": {
      body: { kind: "present", start: 145 },
      failFastAt: { start: 148, end: 172 },
    },
    // A panic with another message is not a stub.
    "function:176:Other": { body: { kind: "present", start: 189 } },
    "function:216:Ordinary": { body: { kind: "present", start: 241 } },
    // A method; the message matches case-insensitively, raw strings too.
    "method:277:(*T).Method": {
      body: { kind: "present", start: 305 },
      failFastAt: { start: 308, end: 336 },
    },
  });
  // Exactly the declarations, by the stored symbols' keys.
  assert.deepEqual(
    Object.keys(bodies).sort(),
    symbols
      .filter((symbol) => symbol.file === path && declaration(symbol))
      .map((symbol) => symbol.key)
      .sort(),
  );
  for (const [key, { failFastAt }] of Object.entries(bodies)) {
    if (!failFastAt) continue;
    const call = text.slice(failFastAt.start, failFastAt.end);
    assert.match(call, /^panic\(.*not implemented.*\)$/i, key);
    // The builtin is decided later from the stored calls link at this offset.
    const found = links.filter(
      (link) => link.kind === "calls" && link.range.start === failFastAt.start,
    );
    assert.deepEqual(
      found.map(({ targetName, range }) => ({ targetName, range })),
      [
        {
          targetName: "panic",
          range: { start: failFastAt.start, end: failFastAt.start + 5 },
        },
      ],
      key,
    );
  }
});

test("body facts change no other file fact, symbol or link of the Go sample project", async () => {
  const baseline = JSON.parse(
    await readFile(fixture("sample-baseline.json"), "utf8"),
  );
  const current = await dump(SAMPLE);
  let recorded = 0;
  const files = current.files.map((file) => {
    if (file.data === null) return file;
    const { bodies, ...data } = file.data;
    const keys = current.symbols
      .filter((symbol) => symbol.file === file.path && declaration(symbol))
      .map((symbol) => symbol.key)
      .sort();
    assert.deepEqual(Object.keys(bodies).sort(), keys, file.path);
    recorded += keys.length;
    return { ...file, data };
  });
  assert.ok(recorded > 10, `${recorded} declarations`);
  assert.deepEqual(files, baseline.files);
  assert.deepEqual(current.symbols, baseline.symbols);
  assert.deepEqual(current.links, baseline.links);
});
