// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import {
  checkLanguageConformance,
  claimLanguage,
  discoverLanguages,
} from "../dist/graph/index.js";
import go from "../dist/graph/languages/go/index.js";
import { parseInWorkers } from "../dist/graph/parse-pool.js";
import { links, symbols } from "./fixtures/graph-go/expected.mjs";

const sample = new URL("./fixtures/graph-go/sample/", import.meta.url);

async function fixtures() {
  const root = sample.pathname;
  const output = [];
  async function walk(directory) {
    for (const entry of (await readdir(directory, { withFileTypes: true }))
      .map((item) => item)
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const name = relative(root, path).split("\\").join("/");
        output.push({
          path: name,
          text: await readFile(path, "utf8"),
          ...(name === "go.mod" ? { context: true } : {}),
          // A file that cannot be read is not valid code: it has failed.
          ...(name === "broken/broken.go" ? { status: "failed" } : {}),
        });
      }
    }
  }
  await walk(root);
  return output;
}

test("Go module passes the conformance kit on the sample project", async () => {
  await checkLanguageConformance(go, await fixtures(), { symbols, links });
});

test("Go module is discovered in production and claims only Go sources and context", async () => {
  const registry = await discoverLanguages();
  assert.ok(registry.modules.some((module) => module.id === "go"));
  assert.equal(claimLanguage(registry, "pkg/a.go")?.id, "go");
  assert.equal(claimLanguage(registry, "pkg/a_test.go")?.id, "go");
  assert.equal(claimLanguage(registry, "go.mod"), undefined);
  assert.deepEqual(go.contextFiles, [
    "go.mod",
    "go.work",
    "go.sum",
    "**/vendor/modules.txt",
  ]);
  assert.equal(go.testOnly, undefined);
  // Little text is parsed in this thread. On worker threads each file has
  // the outcome of parsing it here.
  const sources = (await fixtures())
    .filter((file) => file.path.endsWith(".go") && !file.status)
    .map(({ path, text }) => ({ path, text }));
  assert.equal(go.parseMany(sources), undefined);
  const together = [];
  for await (const outcome of parseInWorkers(
    new URL("../dist/graph/languages/go/index.js", import.meta.url),
    "parseGo",
    sources,
    { threads: 2 },
  ))
    together.push(outcome);
  assert.deepEqual(
    together,
    await Promise.all(
      sources.map(async (file) => ({ result: await go.parse(file) })),
    ),
  );
});

test("Go declarations carry their doc comment as a note, and the file its package comment", async () => {
  const text = [
    "// Copyright notice, separated by a blank line.",
    "",
    "// Package shop sells things.",
    "package shop",
    "",
    "// Cart holds items.",
    "//",
    "// It is not safe for concurrent use.",
    "type Cart struct{ n int }",
    "",
    "/* Total adds the items. */",
    "//go:noinline",
    "func Total(c Cart) int { return c.n }",
    "",
    "// Unrelated comment.",
    "",
    "func Bare() {}",
    "",
  ].join("\n");
  const result = await go.parse({ path: "shop/cart.go", text });
  const notes = Object.fromEntries(
    result.symbols.map((s) => [`${s.kind} ${s.name}`, s.data?.doc]),
  );
  assert.equal(notes["file cart.go"], "Package shop sells things.");
  assert.equal(
    notes["struct Cart"],
    "Cart holds items.\n\nIt is not safe for concurrent use.",
  );
  assert.equal(notes["function Total"], "Total adds the items.");
  // How many lines the comment (and a directive under it) take above.
  const docLines = Object.fromEntries(
    result.symbols.map((s) => [`${s.kind} ${s.name}`, s.data?.docLines]),
  );
  assert.equal(docLines["struct Cart"], 3);
  assert.equal(docLines["function Total"], 2);
  assert.equal(notes["function Bare"], undefined);
});
