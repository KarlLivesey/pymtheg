// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { queryGraph } from "../dist/graph/command-queries.js";
import { contentHash, fileFacts } from "../dist/graph/identity.js";
import { executeGraph } from "../dist/graph/commands.js";
import { formatGraph } from "../dist/cli/graph.js";
import * as graphStore from "../dist/graph/store.js";
import { storagePath } from "../dist/storage/local.js";
import { writeRun } from "./graph-write-run.mjs";

function synthetic(module, names, drafts, run, text = "x".repeat(200)) {
  const store = openSqliteGraphStore(":memory:", "review-test");
  const file = {
    path: "code.x",
    text,
    hash: contentHash(text),
    module,
    version: "1",
    result: {
      status: "clean",
      diagnostics: [],
      symbols: names.map((identity, i) => ({
        key: identity,
        name: identity.split(/::|\./).at(-1),
        identity,
        kind: "method",
        range: { start: i * 2, end: i * 2 + 1 },
      })),
      links: [],
    },
  };
  const ids = Object.fromEntries(
    fileFacts(store.projectId, file).symbols.map((s) => [s.identity, s.id]),
  );
  const edges = drafts(ids);
  file.result.links = edges.map((e, i) => ({
    sourceKey: e.from,
    kind: "calls",
    targetName: e.name ?? e.to ?? "step",
    range: { start: 50 + i, end: 51 + i },
    data: e.data ?? { reason: "fixture-unresolved" },
  }));
  try {
    const facts = fileFacts(store.projectId, file);
    writeRun(
      store,
      file,
      edges.flatMap((e, i) =>
        e.to
          ? [{ linkId: facts.links[i].id, targetId: ids[e.to] }]
          : e.candidates
            ? [
                {
                  linkId: facts.links[i].id,
                  candidateIds: e.candidates.map((n) => ids[n]),
                },
              ]
            : [],
      ),
    );
    run(store, ids);
  } finally {
    graphStore.close(store);
  }
}

test("a call resolved to several targets is a definite caller of each, in callers and impact", () => {
  synthetic(
    "rust",
    ["step", "other", "caller", "upper"],
    () => [
      { from: "caller", candidates: ["step", "other"] },
      { from: "upper", to: "caller" },
    ],
    (store) => {
      const callers = queryGraph(store, "callers", ["step"], 5, 100);
      assert.equal(callers.data.links.length, 1);
      assert.equal(callers.data.links[0].certainty, "definite");
      assert.deepEqual(
        callers.data.links[0].targets.map((c) => c.symbol.name).sort(),
        ["other", "step"],
      );
      assert.deepEqual(callers.data.classCounts, {
        definite: 1,
        unresolved: 0,
      });
      const impact = queryGraph(store, "impact", ["step"], 5, 100);
      assert.deepEqual(
        impact.data.callers.map((c) => [c.symbol.name, c.certainty]).sort(),
        [
          ["caller", "definite"],
          ["upper", "definite"],
        ],
      );
    },
  );
});

test("possible callers have three distinct match bases, keep reasons, and impact only follows on opt-in", () => {
  for (const module of ["rust", "go", "typescript"]) {
    synthetic(
      module,
      ["Engine.step", "hint", "qualified", "unknown", "top"],
      (ids) => [
        {
          from: "hint",
          name: "alias",
          data: {
            targets:
              module === "typescript"
                ? [{ file: "code.x", key: "Engine.step" }]
                : [ids["Engine.step"]],
            reason: "open-world",
          },
        },
        {
          from: "qualified",
          name: "e.step",
          data:
            module === "go"
              ? {
                  expr: {
                    k: "sel",
                    x: { k: "val", t: { n: "Engine" } },
                    n: "step",
                  },
                  reason: "dispatch",
                }
              : { receiverType: "Engine", reason: "dispatch" },
        },
        {
          from: "unknown",
          name: "different.step",
          data: { reason: "unknown-receiver" },
        },
        { from: "top", to: "hint" },
      ],
      (store) => {
        const callers = queryGraph(store, "callers", ["Engine.step"], 5, 100);
        assert.equal(callers.data.hasPossibleCallers, true);
        assert.equal(callers.data.links.length, 0);
        assert.deepEqual(
          callers.data.possibleCallers.map((c) => c.matchKind).sort(),
          ["name-only", "receiver-qualified", "target-hint"],
        );
        assert.equal(callers.data.classCounts.unresolved, 3);
        // references lists the same unresolved calls as possible links.
        const refs = queryGraph(store, "references", ["Engine.step"], 5, 100);
        assert.equal(refs.data.classCounts.unresolved, 3);
        assert.equal(refs.data.links.length, 0);
        // explore scans once for all its symbols; each gets the possible
        // callers its own callers query finds.
        const explored = queryGraph(
          store,
          "explore",
          ["Engine.step", "hint"],
          5,
          100,
        );
        assert.deepEqual(
          explored.data.explore.symbols.map((s) => [
            s.symbol.name,
            s.callerCounts.possible,
          ]),
          [
            ["step", 3],
            [
              "hint",
              queryGraph(store, "callers", ["hint"], 5, 100).data
                .possibleCallers.length,
            ],
          ],
        );
        for (const c of callers.data.possibleCallers) {
          assert.equal(c.certainty, "unresolved");
          assert.ok(c.data.reason);
        }
        const normal = queryGraph(store, "impact", ["Engine.step"], 5, 100);
        assert.equal(normal.data.callers.length, 0);
        assert.equal(normal.data.possibleCallers[0].links.length, 3);
        const opted = queryGraph(
          store,
          "impact",
          ["Engine.step"],
          5,
          100,
          false,
          true,
        );
        assert.equal(
          opted.data.callers.find((c) => c.symbol.name === "top")?.certainty,
          "unresolved",
        );
        assert.equal(opted.data.callers.length, 4);
        const path = queryGraph(store, "path", ["top", "Engine.step"], 5, 100);
        assert.equal(path.data.found, false);
        assert.equal(path.data.possiblePath.certainty, "unresolved");
        assert.deepEqual(
          path.data.possiblePath.symbols.map((s) => s.name),
          ["top", "hint", "step"],
        );
        assert.equal(
          path.data.possiblePath.links.at(-1).certainty,
          "unresolved",
        );
      },
    );
  }
});

test("real Rust and TypeScript stored unresolved target hints are visible as possible callers", async () => {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-command-real-hints-"));
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname="hints"\nversion="0.1.0"\n',
    );
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "src/lib.rs"),
      "pub struct Engine; impl Engine { pub fn new() -> Self { Engine } pub fn step(&self) {} } pub fn each(_f: impl Fn(&Engine)) {} pub fn caller() { each(|e| e.step()); }",
    );
    await writeFile(
      join(root, "code.ts"),
      "class Box { step() {} } function caller(b: Box) { b.step(); }",
    );
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ extends: "./missing.json", include: ["code.ts"] }),
    );
    const indexed = await executeGraph({ command: "index", root });
    assert.equal(indexed.failedFiles.length, 0);
    const search = await executeGraph({
      command: "search",
      args: ["step"],
      root,
    });
    for (const module of ["rust", "typescript"]) {
      const target = search.data.matches.find((s) => s.module === module);
      assert.ok(target);
      const callers = await executeGraph({
        command: "callers",
        args: [target.id],
        root,
      });
      assert.ok(
        callers.data.possibleCallers.some(
          (c) => c.matchKind === "target-hint" && c.source.name === "caller",
        ),
        JSON.stringify(callers.data),
      );
      assert.match(
        formatGraph(callers),
        /Possible callers \(unresolved\): present/,
      );
    }
    // The newly available base matches no context glob. The next query
    // must still use its settings without an edit to the naming config.
    assert.equal(indexed.counts.partial, 1);
    assert.match(
      formatGraph(indexed),
      /Warning \[partial-files\].*code\.ts.*tsconfig\.json.*missing\.json/,
    );
    const example = indexed.warnings.find(
      (w) => w.code === "partial-files",
    ).example;
    assert.equal(example.path, "code.ts");
    assert.match(example.reason, /tsconfig\.json.*missing\.json/);
    await writeFile(join(root, "missing.json"), "{}");
    const repaired = await executeGraph({
      command: "search",
      args: ["step"],
      root,
    });
    assert.equal(repaired.counts.partial, 0);
    assert.equal(repaired.sync.mode, "updated");
    // Minified code: the graph has what stands outside its function bodies,
    // and says so. The same code on short lines is all there, and so is code
    // beside a long line of data or a long comment.
    const bundle = [
      "export function run(){return deep()}function deep(){return 1}",
      "export const made=(()=>{function hidden(){}return{hidden}})();",
      "export const make=()=>{return function inner(){}};",
      "export const factory=()=>({run(){return 1}});",
      'import{target}from"./far.js";export function bridge(){target()}',
      ...Array.from(
        { length: 900 },
        (_, i) => `function f${i}(a){return a+${i}}`,
      ),
    ];
    await writeFile(
      join(root, "use.js"),
      'import {run,made,make,factory,bridge} from "./bundle.js";\nrun();\nmade.hidden();\nmake()();\nfunction go(){const {run:call}=factory();call()}\nconst plain=()=>({run(){return 2}});\nfunction either(flag){const {run:one}=flag?plain():factory();one()}\nexport function start(){bridge()}\n',
    );
    await writeFile(join(root, "far.js"), "export function target() {}\n");
    const numbers = "0,".repeat(11_000);
    await writeFile(
      join(root, "icon.tsx"),
      `const label = () => "x";\nexport const Icon = () => (\n  <svg>\n    {/* <path d="${numbers}"/> */}\n    {label()}\n  </svg>\n);\n`,
    );
    await writeFile(
      join(root, "table.js"),
      `const bytes=[${numbers}];\nconst decode = (b) => b;\nexport const all = [${numbers}].map((i) => {\n  return decode(bytes[i]);\n});\n`,
    );
    const graph = (command, ...args) => executeGraph({ command, args, root });
    for (const [lines, minified] of [
      [bundle.join(""), true],
      [bundle.join("\n"), false],
      [bundle.join(""), true],
      [bundle.join("\n"), false],
    ]) {
      await writeFile(join(root, "bundle.js"), lines);
      const known = async (command, ...args) =>
        (await graph(command, ...args)).warnings
          .filter((warning) => warning.code === "minified-files")
          .flatMap((warning) => warning.files);
      const said = minified ? ["bundle.js"] : [];
      const inside = minified
        ? ["unresolved", "minified-code"]
        : ["resolved", undefined];
      assert.deepEqual(await known("index"), said);
      assert.deepEqual(await known("file", "bundle.js"), said);
      assert.deepEqual(await known("file", "use.js"), []);
      const { data, exitCode } = await graph("file", "use.js");
      assert.equal(exitCode, 0);
      assert.deepEqual(
        data.links
          .filter((link) => link.kind === "calls")
          .map((link) => [link.targetName, link.resolution, link.data?.reason])
          .sort(),
        [
          ["(expression)", ...inside],
          ["bridge", "resolved", undefined],
          ["call", ...inside],
          ["factory", "resolved", undefined],
          ["factory", "resolved", undefined],
          ["made.hidden", ...inside],
          ["make", "resolved", undefined],
          ["one", ...inside],
          ["plain", "resolved", undefined],
          ["run", "resolved", undefined],
        ],
      );
      const hidden = await graph("search", "hidden");
      assert.equal(hidden.data.matches.length > 0, !minified);
      for (const query of [
        ["callers", "deep"],
        ["explore", "deep"],
        ["path", "deep", "bridge"],
        // The bundle is between these two: any answer about callers says it.
        ["callers", "target"],
        ["path", "start", "target"],
      ])
        assert.deepEqual(await known(...query), said, query);
      const { id } = search.data.matches.find((s) => s.module === "rust");
      assert.deepEqual(await known("callers", id), []);
      for (const [name, count] of [
        ["deep", minified ? 0 : 1],
        ["target", minified ? 0 : 1],
        ["label", 1],
        ["decode", 1],
      ]) {
        const { classCounts } = (await graph("callers", name)).data;
        assert.equal(classCounts.definite, count, name);
      }
    }
    // Said also of a file that is partial for another reason.
    await writeFile(join(root, "bundle.js"), bundle.join(""));
    await rm(join(root, "missing.json"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        extends: "./missing.json",
        compilerOptions: { allowJs: true },
        include: ["*.js"],
      }),
    );
    const { warnings } = await graph("index");
    for (const code of ["partial-files", "minified-files"])
      assert.ok(
        warnings
          .find((warning) => warning.code === code)
          ?.files.includes("bundle.js"),
        code,
      );
    const store = graphStore.openSqliteGraphStore(storagePath(root, "graph"));
    try {
      assert.equal(graphStore.leftOutFiles(store)?.files, 1);
      const { status, leftOut } = graphStore.fileState(store, "bundle.js");
      assert.equal(status, "partial");
      assert.match(leftOut, /minified code/);
    } finally {
      graphStore.close(store);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
