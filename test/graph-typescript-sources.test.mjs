// SPDX-License-Identifier: MIT
// How the TypeScript module reads sources: byte-order marks, UTF-16,
// compiler baselines, and projects larger than one compiler program.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { executeGraph } from "../dist/graph/commands.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { storagePath } from "../dist/storage/local.js";
import typescript, {
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import * as graphStore from "../dist/graph/store.js";

/**
 * Indexes `files` (twice when `twice` is set) and returns the report, the
 * stored files and every link with its text, line, outcome and target.
 * `between` runs on the store between the two indexes.
 */
async function indexFiles(
  files,
  { twice = false, between, module: language = typescript } = {},
) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-ts-large-"));
  const root = join(scratch, "project");
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "large");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const read = async () => {
      const report = await indexProject(
        root,
        languageRegistry([language]),
        graphStore.graphStorage(store),
      );
      const symbols = new Map(
        graphStore
          .findSymbols(store)
          .map((s) => [s.id, `${s.file}#${s.identity}`]),
      );
      const stored = new Map(graphStore.files(store).map((f) => [f.path, f]));
      const links = graphStore.links(store).map((l) => {
        const text = stored.get(l.file).text;
        const lineStart = text.lastIndexOf("\n", l.range.start - 1) + 1;
        const lineEnd = text.indexOf("\n", l.range.start);
        return {
          file: l.file,
          kind: l.kind,
          text: text.slice(l.range.start, l.range.end),
          line: text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd),
          resolution: l.resolution,
          reason: l.data?.reason,
          cause: l.data?.cause ?? null,
          assumes: l.data?.assumes ?? [],
          target: l.resolution === "resolved" ? symbols.get(l.targetId) : null,
        };
      });
      return { report, stored, links };
    };
    const first = await read();
    if (!twice) return first;
    await between?.(store);
    return { first, second: await read() };
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
const linkOn = (result, file, marker, text) => {
  const found = result.links.filter(
    (l) =>
      l.file === file &&
      l.text === text &&
      l.kind !== "contains" &&
      l.line.includes(marker),
  );
  assert.equal(
    found.length,
    1,
    `one link ${text} on ${marker}; ${file} has ${JSON.stringify(
      result.links
        .filter((l) => l.file === file && l.kind !== "contains")
        .map((l) => [l.kind, l.text, l.resolution, l.reason ?? null]),
    )}`,
  );
  return found[0];
};

/** Each failed file with the first diagnostic of its stored result. */
const failedReasons = (result) =>
  Object.fromEntries(
    result.report.failed.map((path) => [
      path,
      result.stored.get(path).result.diagnostics[0]?.message,
    ]),
  );

// Vite's playground: a package manifest that starts with a UTF-8 byte-order
// mark once failed every file of its package.
test("a byte-order mark starts a manifest or a source; anywhere else a manifest is unreadable", async () => {
  const result = await indexFiles({
    "package.json": '{ "name": "root", "private": true }\n',
    "bom/package.json":
      '﻿{\n  "name": "bom",\n  "private": true,\n  "type": "module",\n  "exports": "./index.mjs"\n}\n',
    "bom/index.mjs": "export const msg = '[success]';\n",
    "bom/use.js":
      'import { msg } from "./index.mjs"; // bom-package\nmsg.length;\n',
    // A source file with a byte-order mark keeps its text and offsets.
    "bom/marked.js":
      '﻿import { msg } from "./index.mjs"; // marked-source\nmsg.length;\n',
    "pkg/package.json": '{ "name": "pkg", ﻿"private": true }\n',
    "pkg/index.js": "export const value = 1;\n",
  });
  assert.deepEqual(Object.keys(failedReasons(result)), ["pkg/index.js"]);
  assert.match(
    failedReasons(result)["pkg/index.js"],
    /^Unreadable package manifest pkg\/package\.json: /,
  );
  const link = linkOn(result, "bom/use.js", "// bom-package", "msg");
  assert.equal(link.target, "bom/index.mjs#msg");
  assert.ok(result.stored.get("bom/marked.js").text.startsWith("﻿import"));
  const marked = linkOn(result, "bom/marked.js", "// marked-source", "msg");
  assert.equal(marked.target, "bom/index.mjs#msg");
});

test("a project with more source than one program may hold leaves out its largest files, failed with the reason", async () => {
  // Budget: the small files fit, the large one does not.
  {
    const large = [
      "function onlyInLarge() {}",
      "function common() {}",
      "// " + "x".repeat(3_000),
      "",
    ].join("\n");
    const result = await indexFiles(
      {
        "large.js": large,
        "small.js": [
          '/// <reference path="large.js" />',
          "function common() {}",
          "function local() {}",
          "local(); // local-call",
          "common(); // also-in-large",
          "onlyInLarge(); // only-in-large",
          "",
        ].join("\n"),
        // A project of its own (a config) under the budget is untouched.
        "app/tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
        "app/main.ts": "export function run() {}\nrun(); // config-call\n",
      },
      { module: typescriptModule({ programCharacters: 2_000 }) },
    );
    assert.deepEqual(Object.keys(failedReasons(result)), ["large.js"]);
    assert.match(
      failedReasons(result)["large.js"],
      /^Not analysed: its TypeScript project \(the files no tsconfig or jsconfig includes\) holds 3,2\d\d characters of source, more than one compiler program is given \(2,000\); its largest files, this one \(3,0\d\d characters\) among them, are left out until the rest fits$/,
    );
    const local = linkOn(result, "small.js", "// local-call", "local");
    assert.equal(local.target, "small.js#local");
    assert.ok(local.assumes.includes("no-unseen-declarations"));
    // A name the left-out file declares: failed, never narrowed to the
    // one declaration that was read, nor left as an ordinary miss.
    const only = linkOn(result, "small.js", "// only-in-large", "onlyInLarge");
    assert.equal(only.resolution, "unresolved");
    assert.equal(only.reason, "invalid-code");
    const config = linkOn(result, "app/main.ts", "// config-call", "run");
    assert.equal(config.target, "app/main.ts#run");
    assert.deepEqual(config.assumes, []);
  }
});

test("the program budget counts the checkout files a program imports, not only its roots", async () => {
  // Two configured projects: p1 imports p2's file. Each project's roots are
  // within the budget; p1's program would load both.
  const big = [
    "export function bigThing() {}",
    "// " + "y".repeat(1_400),
    "",
  ].join("\n");
  const result = await indexFiles(
    {
      "p1/tsconfig.json": "{}\n",
      "p1/a.ts": [
        'import { bigThing } from "../p2/big"; // import-big',
        "bigThing(); // call-big",
        "export function own() {}",
        "own(); // call-own",
        "// " + "z".repeat(900),
        "",
      ].join("\n"),
      "p2/tsconfig.json": "{}\n",
      "p2/big.ts": big,
      "p2/use.ts":
        'import { bigThing } from "./big";\nbigThing(); // call-in-p2\n',
    },
    { module: typescriptModule({ programCharacters: 2_000 }) },
  );
  // Nothing fails: p2's own program reads big.ts.
  assert.deepEqual(result.report.failed, []);
  const inP2 = linkOn(result, "p2/use.ts", "// call-in-p2", "bigThing");
  assert.equal(inP2.target, "p2/big.ts#bigThing");
  // In p1's program big.ts was not loaded: links into it are never
  // definite, and the rest of the program is flagged.
  const call = linkOn(result, "p1/a.ts", "// call-big", "bigThing");
  assert.equal(call.resolution, "unresolved");
  assert.ok(call.reason, "an unresolved link always has a reason");
  const own = linkOn(result, "p1/a.ts", "// call-own", "own");
  assert.equal(own.target, "p1/a.ts#own");
  assert.ok(own.assumes.includes("no-unseen-declarations"));
});

// The TypeScript repository's compiler baselines: one file holding several
// virtual source sections.
test("compiler baselines recover their sections; a bad section keeps its diagnostic; malformed JavaScript fails", async () => {
  const path = "transcript.js";
  const text = [
    "//// [tests/cases/compiler/transcript.ts] ////",
    "",
    "//// [transcript.ts]",
    "function same(arg: number) { return arg; }",
    "same(1); // input-call",
    "function sourceOnly() {}",
    "",
    "//// [transcript.js]",
    "function same(arg) { return arg; }",
    "same(2); // emitted-call",
    "sourceOnly(); // no-cross-section",
  ].join("\r\n");
  const transcript = [
    "//// [tests/cases/compiler/broken.ts] ////",
    "",
    "//// [broken.ts]",
    "const broken: = 1;",
    "",
    "//// [broken.js]",
    "function emitted() {}",
    "emitted(); // emitted-call",
  ].join("\n");
  const result = await indexFiles({
    [path]: text,
    "other.ts": 'import "./transcript.js";\nsourceOnly(); // no-global\n',
    "broken.js": transcript,
    "ordinary.js": "const value: number = 1;",
  });
  assert.deepEqual(result.report.failed, ["ordinary.js"]);
  const recovered = result.stored.get(path).result;
  assert.equal(recovered.status, "clean");
  assert.deepEqual(recovered.data.compilerBaseline, {
    analysed: 2,
    sections: 2,
  });
  assert.match(
    linkOn(result, path, "// input-call", "same").target,
    /transcript\.ts/,
  );
  assert.match(
    linkOn(result, path, "// emitted-call", "same").target,
    /transcript\.js/,
  );
  const same = recovered.symbols.filter((symbol) => symbol.name === "same");
  assert.equal(same.length, 2);
  assert.notEqual(same[0].key, same[1].key);
  for (const [marker, file] of [
    ["// no-cross-section", path],
    ["// no-global", "other.ts"],
  ])
    assert.equal(
      linkOn(result, file, marker, "sourceOnly").resolution,
      "unresolved",
      marker,
    );
  const bad = result.stored.get("broken.js").result;
  assert.equal(bad.status, "partial");
  assert.equal(bad.diagnostics.length, 1);
  assert.match(bad.diagnostics[0].message, /^broken\.ts: /);
  assert.equal(
    linkOn(result, "broken.js", "// emitted-call", "emitted").resolution,
    "resolved",
  );
});

test("the ordinary graph command preserves UTF-16 byte hashes and source spans", async () => {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-ts-utf16-"));
  try {
    await initializeWorkspace(root);
    const text = (name) =>
      `\uFEFF// 🌳\nexport function ${name}() {}\n${name}();\n`;
    const little = Buffer.from(text("little"), "utf16le");
    const big = Buffer.from(text("big"), "utf16le").swap16();
    await writeFile(join(root, "little.ts"), little);
    await writeFile(join(root, "big.ts"), big);
    const cold = await executeGraph({ command: "index", root });
    assert.equal(cold.status, "ok");
    const warm = await executeGraph({ command: "index", root });
    assert.equal(warm.status, "ok");
    assert.equal(warm.sync.report.unchanged, 2);
    assert.equal(warm.sync.report.analyzed, 0);
    const store = openSqliteGraphStore(storagePath(root, "graph"), undefined, {
      readOnly: true,
    });
    try {
      for (const [name, bytes] of [
        ["little", little],
        ["big", big],
      ]) {
        const file = graphStore
          .files(store)
          .find((file) => file.path === `${name}.ts`);
        assert.equal(file.text, text(name));
        assert.equal(
          file.hash,
          createHash("sha256").update(bytes).digest("hex"),
        );
        const call = graphStore
          .links(store)
          .find((link) => link.file === file.path && link.kind === "calls");
        assert.equal(call.resolution, "resolved");
        assert.equal(call.range.start, file.text.lastIndexOf(name));
        assert.equal(file.text.slice(call.range.start, call.range.end), name);
      }
    } finally {
      graphStore.close(store);
    }
    await writeFile(
      join(root, "malformed.ts"),
      Buffer.from([0xff, 0xfe, 0x41]),
    );
    await writeFile(
      join(root, "unsupported.go"),
      Buffer.from("\uFEFFpackage unsupported", "utf16le"),
    );
    const malformed = await executeGraph({ command: "index", root });
    assert.deepEqual(malformed.sync.report.failed, [
      "malformed.ts",
      "unsupported.go",
    ]);
    // Named failures of the files' content, not errors of the run.
    assert.deepEqual(malformed.sync.report.errors, []);
    const reason = (path) =>
      malformed.failedFiles.find((file) => file.path === path).reason;
    assert.match(reason("malformed.ts"), /UTF-16 with a byte-order mark/);
    assert.equal(
      reason("unsupported.go"),
      "Unsupported source encoding: expected valid UTF-8",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
