// SPDX-License-Identifier: MIT
// SW-2 comparison harness: normalising and matching on tiny fixtures.
// No network, no tools installed: the adapters' readers are fed hand-made
// SQLite stores and graph files in a temporary folder.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as pymtheg from "../scripts/compare/adapters/pymtheg.mjs";
import {
  countBy,
  edgeClass,
  normContainer,
  normName,
  parseLoc,
  repoDir,
} from "../scripts/compare/lib/common.mjs";
import {
  cluster,
  diff,
  pairsOf,
  TOLERANCE,
} from "../scripts/compare/lib/match.mjs";
import { loadRepos } from "../scripts/compare/run.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "pym-compare-"));

test("names: harmless spelling differences normalise to one name", () => {
  assert.equal(normName(".ServeHTTP()"), "ServeHTTP");
  assert.equal(normName("NewMux()"), "NewMux");
  assert.equal(normName("chi.URLParam"), "URLParam");
  assert.equal(normName("Config::is_printing"), "is_printing");
  assert.equal(normName("Box<T>"), "Box");
  assert.equal(normName("Map[K, V]"), "Map");
  assert.equal(normContainer("(*Mux)"), "Mux");
  assert.equal(normContainer("&mut Walker<'a>"), "Walker");
  assert.equal(normContainer(""), undefined);
  assert.equal(parseLoc("L42"), 42);
  assert.equal(parseLoc("L3-L9"), 3);
  assert.equal(edgeClass("instantiates"), "call");
  assert.equal(edgeClass("constructor"), "other");
  assert.deepEqual(
    countBy([{ k: "constructor" }, { k: "constructor" }], (x) => x.k),
    { constructor: 2 },
  );
});

function pymthegStore(dir) {
  const db = new DatabaseSync(join(dir, "graph.sqlite"));
  db.exec(`CREATE TABLE graph_files(path TEXT PRIMARY KEY, body TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE graph_parse_failures(path TEXT PRIMARY KEY, hash TEXT, module TEXT, version TEXT);
    CREATE TABLE graph_symbols(id TEXT PRIMARY KEY, file TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE graph_links(id TEXT PRIMARY KEY, file TEXT NOT NULL, source TEXT, target TEXT, kind TEXT NOT NULL, body TEXT NOT NULL, module TEXT NOT NULL, origin TEXT NOT NULL, resolution TEXT NOT NULL);
    CREATE TABLE graph_candidates(link TEXT NOT NULL, symbol TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(link, symbol));
    CREATE TABLE graph_library_targets(link TEXT NOT NULL, role TEXT NOT NULL, unit TEXT, symbol TEXT);`);
  const src =
    "package shop\n\n// é😀\nfunc Restock(s *Store) {\n\ts.Put(1)\n\tunknown()\n\tx.Get()\n}\n\nfunc (s *Store) Put(n int) {}\nfunc (b *Box) Get() {}\nfunc (c *Cart) Get() {}\n";
  const at = (needle) => src.indexOf(needle);
  db.prepare("INSERT INTO graph_files VALUES ('shop.go','{}','clean')").run();
  const sym = (id, name, kind, start, data = {}, identity = name) =>
    db.prepare("INSERT INTO graph_symbols VALUES (?,?,?,?,?)").run(
      id,
      "shop.go",
      name,
      kind,
      JSON.stringify({
        name,
        kind,
        identity,
        range: { start, end: start + 1 },
        data,
      }),
    );
  sym("symbol:f", "shop.go", "file", 0);
  sym("symbol:restock", "Restock", "function", at("func Restock"));
  sym(
    "symbol:put",
    "Put",
    "method",
    at("func (s *Store) Put"),
    { receiver: "Store", pointer: true },
    "(*Store).Put",
  );
  sym(
    "symbol:boxget",
    "Get",
    "method",
    at("func (b *Box)"),
    { receiver: "Box" },
    "(*Box).Get",
  );
  sym(
    "symbol:cartget",
    "Get",
    "method",
    at("func (c *Cart)"),
    { receiver: "Cart" },
    "(*Cart).Get",
  );
  const link = (id, target, start, targetName, resolution, data = {}) =>
    db
      .prepare("INSERT INTO graph_links VALUES (?,?,?,?,?,?,?,?,?)")
      .run(
        id,
        "shop.go",
        "symbol:restock",
        target,
        "calls",
        JSON.stringify({ targetName, range: { start, end: start + 1 }, data }),
        "go",
        "parse",
        resolution,
      );
  link(
    "link:aaaaaaaaaaaaaaaa1",
    "symbol:put",
    at("s.Put"),
    "s.Put",
    "resolved",
  );
  link(
    "link:aaaaaaaaaaaaaaaa2",
    null,
    at("unknown()"),
    "unknown",
    "unresolved",
    { reason: "no-symbol" },
  );
  link("link:aaaaaaaaaaaaaaaa3", null, at("x.Get"), "x.Get", "ambiguous", {
    open: { reason: "receiver-type-unknown" },
  });
  db.prepare(
    "INSERT INTO graph_candidates VALUES ('link:aaaaaaaaaaaaaaaa3','symbol:boxget','calls'),('link:aaaaaaaaaaaaaaaa3','symbol:cartget','calls')",
  ).run();
  db.close();
  return { db: join(dir, "graph.sqlite"), readText: () => src };
}

test("pymtheg: definite, candidate set and unresolved stay distinct", () => {
  const dir = tmp();
  try {
    const r = pymtheg.normalise(pymthegStore(dir));
    const restock = r.symbols.find((s) => s.name === "Restock");
    assert.equal(
      restock.line,
      4,
      "UTF-16 offset after non-ASCII text maps to the declaration line",
    );
    assert.deepEqual(
      r.symbols
        .filter((s) => s.name === "Get")
        .map((s) => [s.line, s.container]),
      [
        [11, "Box"],
        [12, "Cart"],
      ],
    );
    const calls = r.edges.filter((e) => e.kind === "calls");
    const definite = calls.filter((e) => e.certainty === "definite");
    assert.equal(definite.length, 1);
    assert.deepEqual(definite[0].from, {
      file: "shop.go",
      line: 5,
      symbol: "Restock",
      kind: "callable",
      declLine: 4,
    });
    assert.deepEqual(definite[0].to, {
      file: "shop.go",
      line: 10,
      symbol: "Put",
      kind: "callable",
      container: "Store",
    });
    const cands = calls.filter((e) => e.certainty === "candidate");
    assert.equal(
      cands.length,
      2,
      "one edge per set member, each marked candidate",
    );
    for (const c of cands)
      assert.deepEqual(
        { size: c.set.size, open: c.set.open },
        { size: 2, open: true },
      );
    const unresolved = calls.filter((e) => e.certainty === "unresolved");
    assert.equal(unresolved.length, 1);
    assert.equal(unresolved[0].to.unresolved, true);
    assert.equal(unresolved[0].to.symbol, "unknown");
    assert.equal(unresolved[0].reason, "no-symbol");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const sym = (file, line, symbol, container) => ({
  file,
  line,
  symbol,
  ...(container ? { container } : {}),
});
const edge = (kind, from, fromDecl, site, to, certainty) => ({
  kind,
  class: edgeClass(kind),
  from: { ...from, line: site, declLine: fromDecl },
  to,
  certainty,
});
const result = (tool, edges, files = ["a.go", "b.go"]) => ({
  tool,
  files,
  failedFiles: [],
  symbols: [],
  edges,
});

test("matching: declaration lines within the tolerance match, further apart do not", () => {
  const from = sym("a.go", 10, "Run");
  const a = result("pymtheg", [
    edge("calls", from, 10, 12, sym("b.go", 20, "Put", "Store"), "definite"),
  ]);
  const near = result("codegraph", [
    edge(
      "calls",
      sym("a.go", 10 + TOLERANCE, "Run"),
      10 + TOLERANCE,
      12,
      sym("b.go", 20 - 1, "Put"),
      "exact-match@0.9",
    ),
  ]);
  const far = result("graphify", [
    edge(
      "calls",
      sym("a.go", 10, "Run"),
      10,
      40,
      sym("b.go", 20 + TOLERANCE + 1, "Put"),
      "EXTRACTED",
    ),
  ]);
  const clusters = cluster([
    ["pymtheg", a],
    ["codegraph", near],
    ["graphify", far],
  ]);
  assert.equal(clusters.length, 2);
  assert.deepEqual(Object.keys(clusters[0].members), ["pymtheg", "codegraph"]);
  assert.deepEqual(Object.keys(clusters[1].members), ["graphify"]);
});

test("diff: buckets, candidate sets kept apart, and order-independent output", () => {
  const from = sym("a.go", 1, "Run");
  const pEdges = [
    edge("calls", from, 1, 2, sym("b.go", 5, "Both"), "definite"),
    edge("calls", from, 1, 3, sym("b.go", 6, "OnlyUs"), "definite"),
    {
      ...edge("calls", from, 1, 4, sym("b.go", 7, "Maybe"), "candidate"),
      set: { id: "s", size: 2, open: false },
    },
    {
      ...edge(
        "calls",
        from,
        1,
        5,
        { symbol: "Missed", unresolved: true },
        "unresolved",
      ),
      reason: "receiver-type-unknown",
    },
    edge("imports", from, 1, 1, sym("b.go", 1, ""), "definite"),
  ];
  const cEdges = [
    edge("calls", from, 1, 2, sym("b.go", 5, "Both"), "exact-match@0.9"),
    edge("calls", from, 1, 5, sym("b.go", 8, "Missed"), "instance-method@0.7"),
  ];
  const d1 = diff([
    ["pymtheg", result("pymtheg", pEdges)],
    ["codegraph", result("codegraph", cEdges)],
  ]);
  assert.equal(d1.buckets.all.total, 1);
  assert.equal(d1.buckets["only:pymtheg:definite"].total, 1);
  assert.equal(
    d1.buckets["only:pymtheg:candidate"].total,
    1,
    "a candidate set member is never counted as definite",
  );
  assert.equal(d1.buckets["others-not-pymtheg"].total, 1);
  assert.deepEqual(d1.buckets["others-not-pymtheg"].byAbsentState, {
    "unresolved(receiver-type-unknown)": 1,
  });
  assert.equal(d1.buckets["others-not-pymtheg"].sample[0].to.symbol, "Missed");
  assert.equal(
    pairsOf(result("pymtheg", pEdges)).length,
    3,
    "imports and unresolved edges are not compared",
  );
  const d2 = diff([
    ["pymtheg", result("pymtheg", [...pEdges].reverse())],
    ["codegraph", result("codegraph", [...cEdges].reverse())],
  ]);
  assert.deepEqual(d2, d1);
});

test("repository list: the sweep format is validated entry by entry", () => {
  const { ok, bad } = loadRepos(
    JSON.stringify([
      {
        id: "chi",
        language: "go",
        url: "https://github.com/go-chi/chi",
        commit: "c64ed7d6635f33a8b2feaff7dcfa55677023ac7d",
        category: "x",
        why: "y",
      },
      {
        id: "short",
        language: "go",
        url: "https://github.com/x/y",
        commit: "c64ed7d",
      },
      {
        id: "py",
        language: "python",
        url: "https://github.com/x/y",
        commit: "c64ed7d6635f33a8b2feaff7dcfa55677023ac7d",
      },
    ]),
  );
  assert.deepEqual(
    ok.map((r) => r.id),
    ["chi"],
  );
  assert.deepEqual(
    bad.map((b) => [b.entry, b.problems]),
    [
      ["short", ["commit (full SHA)"]],
      ["py", ["language"]],
    ],
  );
});

test("repository list: sweep ids of the form owner/name are accepted", () => {
  const sha = "ea20e800216417c8d3b5dfc54a863bbd9e0b3e20";
  const { ok, bad } = loadRepos(
    JSON.stringify([
      {
        id: "pingdotgg/t3code",
        language: "typescript",
        url: "https://github.com/pingdotgg/t3code.git",
        commit: sha,
      },
      {
        id: "a/../b",
        language: "go",
        url: "https://github.com/x/y",
        commit: sha,
      },
      {
        id: "../x",
        language: "go",
        url: "https://github.com/x/y",
        commit: sha,
      },
      {
        id: "a__b",
        language: "go",
        url: "https://github.com/x/y",
        commit: sha,
      },
    ]),
  );
  assert.deepEqual(
    ok.map((r) => r.id),
    ["pingdotgg/t3code"],
  );
  assert.deepEqual(
    bad.map((b) => b.entry),
    ["a/../b", "../x", "a__b"],
  );
  assert.equal(repoDir("pingdotgg/t3code"), "pingdotgg__t3code");
});

test("repository list: ids whose folder names clash are rejected", () => {
  const sha = "ea20e800216417c8d3b5dfc54a863bbd9e0b3e20";
  const entry = (id) => ({
    id,
    language: "go",
    url: "https://github.com/x/y",
    commit: sha,
  });
  const { ok, bad } = loadRepos(JSON.stringify([entry("a_/b"), entry("a/_b")]));
  assert.equal(repoDir("a_/b"), repoDir("a/_b"));
  assert.deepEqual(
    ok.map((r) => r.id),
    ["a_/b"],
  );
  assert.deepEqual(bad, [
    { entry: "a/_b", problems: ["folder name a___b clashes with a_/b"] },
  ]);
});
