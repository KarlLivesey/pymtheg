// SPDX-License-Identifier: MIT
// Observed TypeScript/JavaScript calls: a static target resolves to the
// declaration a link can name; a target that depends on runtime values
// (reassignment, escape, mutation, dynamic dispatch) stays unresolved rather
// than borrowing a convenient compatible method. Split (partitioned) captures
// agree with a full capture.
import test from "node:test";
import assert from "node:assert/strict";
import { observeTypescript } from "../dist/implementation/typescript.js";
import { combinePartitions } from "../dist/implementation/partitions.js";
import {
  observationDocuments,
  decodeObservation,
} from "../dist/implementation/storage.js";
import { hash } from "../dist/shared/identity.js";

const version = { label: "Resolution", gitCommit: null, dirty: true };
const file = (path, text) => ({ path, text, hash: hash(text) });
const sources = (files) =>
  Object.entries(files).map(([path, text]) => file(path, text));
const observe = (files) => observeTypescript(sources(files), version);
const split = (files) => {
  const all = sources(files);
  return combinePartitions(
    all.map((source) =>
      observeTypescript([source], version, {
        sourcePaths: all.map((f) => f.path),
      }),
    ),
  );
};
const target = (graph, name) =>
  graph.edges.find((e) => e.kind === "calls" && e.targetName === name)?.to;

const objects = "const x={go(){return 1}},y={go(){return 2}};";
const other = "function other(){return 3}";
const api = 'const api=require("./lib"); function run(){return api.f()}';

// [case, files, called name, expected target (null: unresolved)]
const cases = [
  [
    "static CommonJS exports",
    {
      "lib.js":
        "function helper(v){return v>0} module.exports.send=function named(v){return helper(v)};",
      "main.js": 'const s=require("./lib"); function run(){s.send(1)}',
    },
    "s.send",
    "lib.js#function:send",
  ],
  [
    "forwarded CommonJS callable",
    {
      "lib.js": "function one(){return 1}exports.f=one;",
      "main.js": api,
    },
    "api.f",
    "lib.js#function:one",
  ],
  [
    "static object alias",
    {
      "a.ts":
        objects + "const chosen=x; export function run(){return chosen.go()}",
    },
    "chosen.go",
    "a.ts#method:x.go",
  ],
  [
    "static destructuring",
    { "a.ts": objects + "const {go}=x; export function run(){return go()}" },
    "go",
    "a.ts#method:x.go",
  ],
  [
    "class instance",
    {
      "a.ts":
        "class B{n=0;constructor(n){this.n=n}run(){return this.n}}class D extends B{}function use(){return new B(7).run()}",
    },
    "new B(7).run",
    "a.ts#method:B.run",
  ],
  [
    "named import",
    {
      "a.ts": "export function charge(){return 1}",
      "b.ts":
        'import {charge as pay} from "./a.js"; export function run(){return pay()}',
    },
    "pay",
    "a.ts#function:charge",
  ],
  [
    "conditional receiver",
    {
      "a.ts":
        objects +
        "const chosen=flag?x:y; export function run(){return chosen.go()}",
    },
    "chosen.go",
    null,
  ],
  [
    "reassigned receiver",
    {
      "a.ts":
        objects +
        "let chosen=x; export function swap(){chosen=y} export function run(){return chosen.go()}",
    },
    "chosen.go",
    null,
  ],
  [
    "reassigned CommonJS export",
    {
      "repeated.js": "exports.send=()=>1; exports.send=()=>2; exports.send();",
    },
    "exports.send",
    null,
  ],
  [
    "conditionally replaced module export",
    {
      "lib.js": "module.exports={f:()=>1}; if(flag) module.exports={f:()=>2};",
      "main.js": api,
    },
    "api.f",
    null,
  ],
  [
    "object mutated by Object.assign",
    {
      "a.ts":
        objects +
        other +
        "Object.assign(x,{go:other}); function run(){return x.go()}",
    },
    "x.go",
    null,
  ],
  [
    "object escaping through a callback",
    {
      "a.ts":
        objects +
        other +
        "[x].forEach(t=>t.go=other); export function run(){return x.go()}",
    },
    "x.go",
    null,
  ],
  [
    "object passed to unknown code",
    {
      "a.ts":
        objects +
        "declare const install:any; install(x); export function run(){return x.go()}",
    },
    "x.go",
    null,
  ],
  [
    "virtual override behind a declared type",
    {
      "a.ts":
        "class A{go(){return 1}} class B extends A{go(){return 2}} const o:A=new B(); o.go();",
    },
    "o.go",
    null,
  ],
  [
    "patched prototype",
    {
      "a.ts":
        other +
        "class P{go(){return 1}}; (P.prototype as any).go=other; const o=new P(); function run(){return o.go()}",
    },
    "o.go",
    null,
  ],
  [
    "dynamic exported value",
    {
      "a.ts":
        "function one(){return 1} function two(){return 2} export const dynamic=flag?one:two;",
      "b.ts":
        'import {dynamic} from "./a.js"; export function run(){dynamic()}',
    },
    "dynamic",
    null,
  ],
];

for (const [name, files, call, expected] of cases)
  test(`call target: ${name}`, () => {
    assert.equal(target(observe(files), call), expected, "full capture");
    // A split capture may resolve less, never a different target.
    if (Object.keys(files).length > 1)
      assert.ok(
        [expected, null].includes(target(split(files), call)),
        "split capture",
      );
  });

test("observed call kinds distinguish packages, builtins, local bindings and unknown names", () => {
  const graph = observe({
    "main.ts": `import { z } from 'zod';
import { missing } from './missing';
export function f(callback: () => void) {
  new Error('example'); JSON.stringify({}); z.string();
  callback(); missing(); unknownGlobal();
}
export function shadow(Error: new () => unknown) { new Error(); }`,
  });
  const kind = (name, owner = "f") =>
    graph.edges.find(
      (e) =>
        e.kind === "calls" &&
        e.targetName === name &&
        e.from.endsWith(":" + owner),
    ).targetKind;
  for (const [name, expected, owner] of [
    ["Error", "builtin"],
    ["JSON.stringify", "builtin"],
    ["z.string", "external-package"],
    ["callback", "local-binding"],
    ["missing", "unknown"],
    ["unknownGlobal", "unknown"],
    ["Error", "local-binding", "shadow"],
  ])
    assert.equal(kind(name, owner), expected, `${owner ?? "f"}: ${name}`);
  assert.equal(graph.coverage.relationships, "partial");
});

test("dynamic CommonJS names are not invented as function identities", () => {
  const graph = observe({
    "dynamic.js":
      "exports[getName()] = () => true; module.exports.fixed = () => false;",
  });
  assert.ok(graph.nodes.some((n) => n.name === "fixed"));
  assert.ok(!graph.nodes.some((n) => n.name.includes("getName")));
});

test("a split capture agrees with the full capture and round-trips through storage", () => {
  const files = {
    "a.ts":
      "export function go(){return 1} export const LIMIT=3; export default function start(){return 2} export type Shape={n:number};",
    "other.ts": "export function go(){return 5}",
    "b.ts":
      'import start,{go as execute,LIMIT,type Shape} from "./a.js"; import * as other from "./other.js"; export function run(value:Shape){execute();start();other.go();return LIMIT+value.n}',
  };
  const full = observe(files);
  const combined = split(files);
  const key = (e) =>
    [e.span.file, e.span.start, e.span.end, e.kind, e.targetName].join("|");
  const expected = new Map(full.edges.map((e) => [key(e), e.to]));
  for (const name of ["execute", "start", "other.go"]) {
    const edge = combined.edges.find(
      (e) => e.kind === "calls" && e.targetName === name,
    );
    assert.ok(edge.to, name);
    assert.equal(edge.to, expected.get(key(edge)), name);
  }
  assert.deepEqual(decodeObservation(observationDocuments(combined)), combined);
});
