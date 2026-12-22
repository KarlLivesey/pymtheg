// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  checkLanguageConformance,
  contentHash,
  claimLanguage,
  discoverLanguages,
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import toy from "../dist/graph/languages/toy/index.js";
import * as graphStore from "../dist/graph/store.js";
import { writeRun } from "./graph-write-run.mjs";

async function sandbox(run) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-graph-review-"));
  const root = join(scratch, "project");
  await mkdir(root);
  const database = join(scratch, "index.sqlite");
  const store = openSqliteGraphStore(database, "review-project");
  let closed = false;
  try {
    await run({
      scratch,
      root,
      database,
      store,
      closeInitial() {
        graphStore.close(store);
        closed = true;
      },
    });
  } finally {
    if (!closed) graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
const registry = () => languageRegistry([toy]);

test("A1: edits above a symbol preserve IDs; repeated identities use source-order ordinals", async () => {
  await sandbox(async ({ root, store }) => {
    await writeFile(join(root, "lib.toy"), "def helper\ncall helper\n");
    await indexProject(root, registry(), graphStore.graphStorage(store));
    const id = graphStore.findSymbols(store, { name: "helper" })[0].id;
    await writeFile(
      join(root, "lib.toy"),
      "# a new comment\ndef helper\ncall helper\n",
    );
    await indexProject(root, registry(), graphStore.graphStorage(store));
    assert.equal(graphStore.findSymbols(store, { name: "helper" })[0].id, id);
    await writeFile(
      join(root, "lib.toy"),
      "def init\ncall missing\ndef init\n",
    );
    await indexProject(root, registry(), graphStore.graphStorage(store));
    const duplicates = graphStore
      .findSymbols(store, { name: "init" })
      .sort((a, b) => a.ordinal - b.ordinal);
    assert.deepEqual(
      duplicates.map((symbol) => symbol.ordinal),
      [0, 1],
    );
    assert.notEqual(duplicates[0].id, duplicates[1].id);
    await writeFile(
      join(root, "lib.toy"),
      "# 😀\ndef init\ncall missing\ndef init\n",
    );
    await indexProject(root, registry(), graphStore.graphStorage(store));
    assert.deepEqual(
      graphStore
        .findSymbols(store, { name: "init" })
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((symbol) => symbol.id),
      duplicates.map((symbol) => symbol.id),
    );
    const text = "A.f\nB.f\n";
    const file = {
      path: "methods.toy",
      text,
      hash: contentHash(text),
      module: "toy",
      version: "2",
      result: {
        status: "clean",
        diagnostics: [],
        links: [],
        symbols: [
          {
            key: "a",
            name: "f",
            identity: "A.f",
            kind: "method",
            range: { start: 0, end: 3 },
          },
          {
            key: "b",
            name: "f",
            identity: "B.f",
            kind: "method",
            range: { start: 4, end: 7 },
          },
        ],
      },
    };
    writeRun(store, file);
    const methods = new Map(
      graphStore
        .findSymbols(store, { kind: "method" })
        .map((symbol) => [symbol.identity, symbol.id]),
    );
    assert.notEqual(methods.get("A.f"), methods.get("B.f"));
    file.text = "B.f\nA.f\n";
    file.hash = contentHash(file.text);
    file.result.symbols[0].range = { start: 4, end: 7 };
    file.result.symbols[1].range = { start: 0, end: 3 };
    writeRun(store, file);
    for (const symbol of graphStore.findSymbols(store, { kind: "method" }))
      assert.equal(symbol.id, methods.get(symbol.identity));
  });
});

const unicodeText =
  "# café 😀\ndef answer\ncall missing\n# trailing padding keeps wrong byte positions in bounds\n";
const unicodeFixtures = [{ path: "unicode.toy", text: unicodeText }];
const unicodeExpected = {
  symbols: [
    {
      file: "unicode.toy",
      name: "unicode.toy",
      kind: "file",
      identity: "unicode.toy",
      at: unicodeText,
    },
    {
      file: "unicode.toy",
      name: "answer",
      kind: "function",
      identity: "answer",
      at: "def answer",
      range: {
        start: unicodeText.indexOf("def answer"),
        end: unicodeText.indexOf("def answer") + 10,
      },
    },
  ],
  links: [
    {
      file: "unicode.toy",
      kind: "calls",
      targetName: "missing",
      source: { name: "answer", kind: "function" },
      target: null,
      at: "call missing",
    },
  ],
};
test("A2: kit checks exact Unicode positions and rejects zero, off-by-one and byte-offset variants", async () => {
  await checkLanguageConformance(toy, unicodeFixtures, unicodeExpected);
  for (const mode of ["zero", "off-by-one", "bytes"]) {
    const broken = {
      ...toy,
      parse(input) {
        const result = toy.parse(input);
        for (const fact of [...result.symbols, ...result.links]) {
          if (mode === "zero") fact.range = { start: 0, end: 0 };
          else if (fact.kind !== "file") {
            const delta =
              mode === "bytes"
                ? Buffer.byteLength(input.text.slice(0, fact.range.start)) -
                  fact.range.start
                : 1;
            fact.range = {
              start: fact.range.start + delta,
              end: fact.range.end + delta,
            };
          }
        }
        return result;
      },
    };
    await assert.rejects(
      checkLanguageConformance(broken, unicodeFixtures, unicodeExpected),
      /Incorrect source position/,
      mode,
    );
  }
});

test("A4: storage read/write failures propagate, preserving existing facts instead of pretending a parser failed", async () => {
  await sandbox(async ({ root, store, database }) => {
    const source = join(root, "x.toy");
    const original = "def x\ncall missing\n";
    await writeFile(source, original);
    await indexProject(root, registry(), graphStore.graphStorage(store));
    const symbols = graphStore.findSymbols(store);
    const links = graphStore.links(store);
    const bytes = await readFile(database);
    for (const [read, text] of [
      ["fileSummaries", original],
      ["getFile", "def x\ncall changed\n"],
    ]) {
      await writeFile(source, text);
      for (const asyncFailure of [false, true]) {
        const broken = new Proxy(graphStore.graphStorage(store), {
          get(target, key) {
            if (key === read)
              return asyncFailure
                ? async () => {
                    throw Error("storage unavailable");
                  }
                : () => {
                    throw Error("storage unavailable");
                  };
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        await assert.rejects(
          indexProject(root, registry(), broken),
          /storage unavailable/,
        );
        assert.deepEqual(graphStore.findSymbols(store), symbols);
        assert.deepEqual(graphStore.links(store), links);
        assert.deepEqual(await readFile(database), bytes);
      }
    }
    await writeFile(source, original);
    const brokenWriter = new Proxy(graphStore.graphStorage(store), {
      get(target, key) {
        if (key === "replaceAnalysis")
          return () => {
            throw Error("storage write unavailable");
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await assert.rejects(
      indexProject(root, registry(), brokenWriter),
      /storage write unavailable/,
    );
    assert.deepEqual(graphStore.findSymbols(store), symbols);
    assert.deepEqual(graphStore.links(store), links);
  });
});

test("A8: ordering is stable across locale environments", async (t) => {
  await sandbox(async ({ root, store }) => {
    for (const path of ["é.toy", "a.toy", "Z.toy"])
      await writeFile(join(root, path), "def x\n");
    for (const path of ["\uE000.cfg", "😀.cfg"])
      await writeFile(join(root, path), "context");
    const contextRegistry = languageRegistry([
      { ...toy, contextFiles: ["*.cfg"] },
    ]);
    await indexProject(root, contextRegistry, graphStore.graphStorage(store));
    const before = await readFile(join(root, "..", "index.sqlite"));
    await indexProject(root, contextRegistry, graphStore.graphStorage(store));
    assert.deepEqual(await readFile(join(root, "..", "index.sqlite")), before);
    const url = pathToFileURL(
      join(process.cwd(), "dist/graph/registry.js"),
    ).href;
    const code = `import {languageRegistry} from ${JSON.stringify(url)}; console.log(languageRegistry([${["z", "a", "b"].map((id) => `{id:'${id}',version:'1',extensions:['.${id}'],parse(){}}`).join(",")}]).modules.map(m=>m.id).join(','));`;
    const run = (locale) =>
      execFileSync(process.execPath, ["--input-type=module", "-e", code], {
        env: { ...process.env, LANG: locale, LC_ALL: locale },
        encoding: "utf8",
      });
    assert.equal(run("C"), run("sv_SE.UTF-8"));
  });
  // Graph output lists files in UTF-16 code-unit order whatever the locale:
  // "Z" < "a" < "z" < "ä". A locale collation puts "ä" before "z" (C/en) or
  // "Z" after "z" (Swedish), so both runs must give this literal order.
  const graphUrl = pathToFileURL(
    join(process.cwd(), "dist/graph/index.js"),
  ).href;
  const toyUrl = pathToFileURL(
    join(process.cwd(), "dist/graph/languages/toy/index.js"),
  ).href;
  const listing = [
    `import {mkdtemp,rm,writeFile} from "node:fs/promises";`,
    `import {tmpdir} from "node:os";`,
    `import {join} from "node:path";`,
    `import {openSqliteGraphStore,graphStorage,files,close,indexProject,languageRegistry} from ${JSON.stringify(graphUrl)};`,
    `import toy from ${JSON.stringify(toyUrl)};`,
    `const root = await mkdtemp(join(tmpdir(), "pymtheg-a8-"));`,
    `for (const name of ["ä.toy","z.toy","a.toy","Z.toy"]) await writeFile(join(root, name), "def x\\n");`,
    `const store = openSqliteGraphStore(":memory:", "a8");`,
    `await indexProject(root, languageRegistry([toy]), graphStorage(store));`,
    `console.log(JSON.stringify({locale: new Intl.Collator().resolvedOptions().locale, files: files(store).map((f) => f.path)}));`,
    `close(store); await rm(root, { recursive: true, force: true });`,
  ].join("\n");
  for (const [locale, expected] of [
    ["C", "en"],
    ["sv_SE.UTF-8", "sv"],
  ])
    await t.test(locale, async (sub) => {
      const out = JSON.parse(
        execFileSync(process.execPath, ["--input-type=module", "-e", listing], {
          env: { ...process.env, LANG: locale, LC_ALL: locale },
          encoding: "utf8",
        }),
      );
      if (!out.locale.startsWith(expected))
        return sub.skip(
          `Node resolved ${out.locale} for ${locale}, so this run cannot show a locale-dependent order`,
        );
      assert.deepEqual(out.files, ["Z.toy", "a.toy", "z.toy", "ä.toy"]);
    });
});

test("A10: production discovery hides test-only languages, including the toy, even from an unrelated working directory", async () => {
  // Real language modules may or may not be present; the property is that
  // production discovery omits exactly the test-only modules, never which
  // real languages exist.
  const describe = (registry) =>
    registry.modules.map((module) => ({
      id: module.id,
      testOnly: module.testOnly === true,
    }));
  const check = (production, testMode) => {
    const productionIds = production.map((module) => module.id);
    const testModeIds = testMode.map((module) => module.id);
    assert.deepEqual(
      production.filter((module) => module.testOnly),
      [],
      "production discovery returned a test-only module",
    );
    assert.ok(!productionIds.includes("toy"), "production offers toy");
    const toyEntry = testMode.find((module) => module.id === "toy");
    assert.ok(toyEntry, "test-mode discovery is missing toy");
    assert.equal(toyEntry.testOnly, true, "toy is not marked test-only");
    for (const id of productionIds)
      assert.ok(testModeIds.includes(id), `test mode dropped ${id}`);
    assert.deepEqual(
      testModeIds.filter((id) => !productionIds.includes(id)),
      testMode.filter((module) => module.testOnly).map((module) => module.id),
      "test mode minus production must be exactly the test-only modules",
    );
  };
  const production = await discoverLanguages();
  const testMode = await discoverLanguages(undefined, {
    includeTestOnly: true,
  });
  check(describe(production), describe(testMode));
  assert.equal(claimLanguage(production, "x.toy"), undefined);
  assert.equal(claimLanguage(testMode, "x.toy").id, "toy");
  await sandbox(async ({ scratch }) => {
    const url = pathToFileURL(
      join(process.cwd(), "dist/graph/registry.js"),
    ).href;
    const code = `import {claimLanguage,discoverLanguages} from ${JSON.stringify(url)}; const d = (r) => r.modules.map((m) => ({ id: m.id, testOnly: m.testOnly === true })); const p = await discoverLanguages(); const t = await discoverLanguages(undefined, { includeTestOnly: true }); console.log(JSON.stringify({ production: d(p), testMode: d(t), productionToy: claimLanguage(p, 'x.toy')?.id ?? null, testToy: claimLanguage(t, 'x.toy')?.id ?? null }));`;
    const output = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: scratch,
        encoding: "utf8",
      }),
    );
    check(output.production, output.testMode);
    assert.equal(output.productionToy, null);
    assert.equal(output.testToy, "toy");
  });
});
