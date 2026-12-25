// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, cp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { executeGraph } from "../dist/graph/commands.js";
import { formatGraph } from "../dist/cli/graph.js";

async function project(run) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-graph-usability-"));
  try {
    await cp(
      new URL("./fixtures/graph-command/mixed/", import.meta.url),
      root,
      { recursive: true },
    );
    await rm(join(root, "broken/bad.go"));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
function cli(root, ...args) {
  const result = spawnSync(
    process.execPath,
    ["dist/cli/main.js", "graph", ...args, "--root", root],
    { encoding: "utf8" },
  );
  assert.ok(result.status !== null, result.stderr);
  return result;
}
const unicodeLines = [
  "\uFEFF// 😀 préface",
  'export const café = "😀"; export function Écho() { return café; }',
  "export function Caller() { /* 😀 */ Écho(); }",
  "class Box {",
  "  method() { return café; }",
  "}",
  "",
];

test("one mixed project: UTF-16 columns and CRLF lines; truncated, ambiguous, absent and bounded answers; path:line and qualified selectors; stale no-sync snapshots; ASCII-folded search ranking", async () => {
  await project(async (root) => {
    await writeFile(join(root, "ts/位置.ts"), unicodeLines.join("\r\n"));
    await writeFile(
      join(root, "src/lib.rs"),
      `pub struct Store;
impl Store { pub fn open(&self) {} }
pub fn passes(f: impl Fn(u32) -> u32) -> u32 { let held = |n: u32| n; f(held(1)) }
pub fn walk(n: u32) -> u32 { if n == 0 { 0 } else { walk(n - 1) } }
`,
    );
    await writeFile(
      join(root, "go/through.go"),
      "package g\n\nfunc Passes(f func()) {\n\theld := func() {}\n\theld()\n\tf()\n}\n\nfunc Gives(n func()) (cb func()) {\n\tcb()\n\treturn n\n}\n",
    );
    // Locations use 1-based UTF-16 columns and CRLF lines for symbols,
    // links and nested endpoints.
    const symbol = await executeGraph({
      command: "symbol",
      args: ["Écho"],
      root,
    });
    assert.equal(symbol.exitCode, 0);
    const echo = symbol.data.symbol;
    assert.equal(echo.line, 2);
    assert.equal(echo.column, 27);
    assert.equal(echo.endLine, 2);
    assert.equal(echo.endColumn, unicodeLines[1].length + 1);
    assert.equal(echo.locationSource, "stored-snapshot");
    assert.equal(echo.snapshotHash.length, 64);
    const callees = await executeGraph({
      command: "callees",
      args: ["Caller"],
      root,
    });
    const link = callees.data.links.find((link) => link.target?.id === echo.id);
    assert.ok(link);
    assert.equal(link.line, 3);
    assert.equal(link.column, unicodeLines[2].indexOf("Écho") + 1);
    assert.equal(link.endLine, 3);
    assert.equal(link.endColumn, link.column + 4);
    assert.equal(link.source.line, 3);
    assert.equal(link.source.column, 1);
    assert.equal(link.target.line, 2);
    assert.equal(link.target.column, 27);
    // A call through a local or a parameter is no call of the function
    // around it; a function that names itself calls itself.
    const ask = async (command, name) =>
      (await executeGraph({ command, args: [name], root })).data;
    for (const name of ["passes", "Passes"]) {
      const none = await ask("callers", name);
      assert.deepEqual([none.links, none.classCounts.definite], [[], 0], name);
      const through = await ask("callees", name);
      assert.deepEqual(
        through.links
          .sort((a, b) => (a.targetName < b.targetName ? -1 : 1))
          .map((link) => [link.target, link.local]),
        [
          [null, { name: "f", through: "parameter" }],
          [null, { name: "held", through: "local" }],
        ],
        name,
      );
    }
    assert.deepEqual(
      (await ask("callees", "Gives")).links.map((link) => link.local),
      [{ name: "cb", through: "result" }],
    );
    assert.deepEqual(
      (await ask("callers", "walk")).links.map((link) => link.source.name),
      ["walk"],
    );
    assert.match(
      cli(root, "callees", "passes").stdout,
      /calls: "passes" .* -> "f" \(a parameter\) at src\/lib\.rs:3:/,
    );
    const text = cli(root, "callees", "Caller");
    assert.equal(text.status, 0);
    assert.match(text.stdout, /ts\/位置\.ts:2:27/);
    assert.doesNotMatch(text.stdout, /UTF-16|symbol:[0-9a-f]{64}/);
    const verbose = cli(root, "callees", "Caller", "--verbose");
    assert.ok(
      verbose.stdout.includes(
        `ts/位置.ts:2:27-${echo.endLine}:${echo.endColumn} [UTF-16 ${echo.range.start}..${echo.range.end}]`,
      ),
    );
    assert.match(text.stdout, new RegExp(`ts/位置.ts:3:${link.column}`));
    const parsed = JSON.parse(cli(root, "symbol", "Écho", "--json").stdout);
    assert.equal(parsed.data.symbol.column, 27);
    const file = await executeGraph({
      command: "file",
      args: ["ts/位置.ts"],
      root,
    });
    for (const item of [...file.data.symbols, ...file.data.links]) {
      assert.ok(item.line >= 1);
      assert.ok(item.column >= 1);
      assert.ok(item.endLine >= item.line);
    }
    // Valid truncated, ambiguous, absent and bounded answers succeed, with
    // explicit returned counts and a final text notice (formatGraph, which
    // the CLI prints). The CLI parses --limit and prints both forms once.
    const truncated = (body, text, limit) => {
      assert.equal(body.truncated, true);
      assert.equal(body.limit, limit);
      assert.ok(body.resultCounts);
      assert.match(
        text.trimEnd().split("\n").at(-1),
        /^Truncated: returned .*limit /,
      );
    };
    for (const [command, args, options, limit] of [
      ["search", [""], { limit: 1 }, 1],
      ["file", ["go/code.go"], { limit: 1 }, 1],
      ["path", ["TopGo", "LeafGo"], { depth: 1 }, 1000],
      ["symbol", ["Shared"], { limit: 1 }, 1],
    ]) {
      const body = await executeGraph({ command, args, root, ...options });
      assert.equal(body.exitCode, 0, JSON.stringify(body));
      truncated(body, formatGraph(body), limit);
    }
    const json = cli(root, "symbol", "Shared", "--limit", "1", "--json");
    assert.equal(json.status, 0, json.stdout);
    const printed = cli(root, "symbol", "Shared", "--limit", "1");
    assert.equal(printed.status, 0);
    truncated(JSON.parse(json.stdout), printed.stdout, 1);
    const absent = cli(root, "symbol", "Absent", "--json");
    assert.equal(absent.status, 0);
    assert.equal(JSON.parse(absent.stdout).status, "not-found");
    assert.equal(cli(root, "search", "x", "--limit", "0", "--json").status, 3);
    // Every symbol-taking route accepts path:line and recorded qualified
    // identities; same-line siblings remain ambiguous.
    const run = (command, ...args) => executeGraph({ command, args, root });
    assert.equal(
      (await run("symbol", "go/code.go:8")).data.symbol.name,
      "LeafGo",
    );
    assert.equal(
      (await run("callers", "go/code.go:8")).data.links[0].source.name,
      "MidGo",
    );
    assert.equal(
      (await run("callees", "go/code.go:9")).data.links[0].target.name,
      "LeafGo",
    );
    assert.deepEqual(
      (await run("impact", "go/code.go:8")).data.callers
        .map((c) => c.symbol.name)
        .sort(),
      ["MidGo", "TopGo"],
    );
    assert.equal(
      (await run("path", "go/code.go:10", "go/code.go:8")).data.found,
      true,
    );
    assert.equal(
      (await run("symbol", "(A).Run")).data.symbol.identity,
      "(A).Run",
    );
    const rust = (await run("search", "open")).data.matches.find(
      (s) => s.module === "rust",
    );
    assert.ok(rust);
    assert.equal((await run("symbol", rust.identity)).data.symbol.id, rust.id);
    const method = await run("symbol", "ts/位置.ts:5");
    assert.equal(method.data.symbol.name, "method");
    assert.equal(method.data.symbol.column, 3);
    assert.equal(
      (await run("symbol", "ts/位置.ts:5:1")).data.symbol.name,
      "Box",
    );
    const siblings = await run("symbol", "ts/位置.ts:2");
    assert.equal(siblings.status, "ambiguous");
    assert.equal(siblings.exitCode, 0);
    assert.deepEqual(
      siblings.data.inputs[0].matches.map((s) => s.name).sort(),
      ["café", "Écho"],
    );
    const display = cli(root, "symbol", "ts/位置.ts:2");
    assert.equal(display.status, 0);
    assert.match(display.stdout, /ts\/位置\.ts:2:27/);
    assert.match(display.stdout, /\(function\)/);
    assert.equal(cli(root, "symbol", "go/code.go:0", "--json").status, 3);
    // Stale no-sync locations and position selectors refer to the stored
    // snapshot, never current edited text.
    const path = join(root, "ts/位置.ts");
    const before = await executeGraph({
      command: "symbol",
      args: ["Écho"],
      root,
    });
    await writeFile(path, "\r\n" + unicodeLines.join("\r\n"));
    const stale = await executeGraph({
      command: "symbol",
      args: [before.data.symbol.id],
      root,
      noSync: true,
    });
    assert.equal(stale.exitCode, 0);
    assert.equal(stale.data.symbol.line, 2);
    assert.equal(stale.data.symbol.column, 27);
    assert.equal(
      stale.data.symbol.snapshotHash,
      before.data.symbol.snapshotHash,
    );
    assert.ok(
      stale.warnings.some(
        (w) =>
          w.code === "stale-files" && w.message.includes("stored snapshot"),
      ),
    );
    assert.match(formatGraph(stale), /ts\/位置\.ts:2:27/);
    const fresh = await executeGraph({
      command: "symbol",
      args: [before.data.symbol.id],
      root,
    });
    assert.equal(fresh.data.symbol.line, 3);
    assert.equal(fresh.data.symbol.column, 27);
    assert.notEqual(
      fresh.data.symbol.snapshotHash,
      before.data.symbol.snapshotHash,
    );
    // Search folds ASCII by default and ranks exact, prefix, then substring.
    await writeFile(
      join(root, "ts/search.ts"),
      "export function read() {}\nexport function Read() {}\nexport function readMore() {}\nexport function threaded() {}\nexport function Écho() {}\n",
    );
    const query = (text, caseSensitive = false) =>
      executeGraph({ command: "search", args: [text], root, caseSensitive });
    const insensitive = await query("READ");
    assert.equal(insensitive.data.caseFolding, "ASCII");
    assert.deepEqual(
      insensitive.data.matches.map((s) => s.name),
      ["Read", "read", "readMore", "threaded"],
    );
    assert.deepEqual(
      (await query("READ")).data.matches.map((s) => s.id),
      insensitive.data.matches.map((s) => s.id),
    );
    assert.deepEqual(
      (await query("Read", true)).data.matches.map((s) => s.name),
      ["Read"],
    );
    assert.equal((await query("écho")).data.matches.length, 0);
    assert.equal((await query("ÉCHO")).data.matches[0].name, "Écho");
    const opt = cli(root, "search", "Read", "--case-sensitive", "--json");
    assert.equal(opt.status, 0);
    assert.deepEqual(
      JSON.parse(opt.stdout).data.matches.map((s) => s.name),
      ["Read"],
    );
    const ranked = await executeGraph({
      command: "search",
      args: ["read"],
      root,
      limit: 1,
    });
    assert.equal(ranked.truncated, true);
    assert.equal(ranked.exitCode, 0);
    assert.equal(ranked.resultCounts.matches, 1);
  });
});
