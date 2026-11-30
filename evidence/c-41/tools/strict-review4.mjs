// SPDX-License-Identifier: MIT
// C-41 review 4: the reviewers' strict fixtures (Sol 6.2's set, rebuilt) and
// this round's own, one file each in one strict program. For each call
// marked `// target` it prints the checker's declarations (`tsc`) and the
// outcome this build (`head`) and a baseline build (`main`) store.
// Usage, on the dev server: node strict-review4.mjs BUILD BASELINE
// (each a folder with `dist/` and `package.json`; fixtures in $PYM_SCRATCH).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [build, baseline] = process.argv.slice(2);
const require = createRequire(join(build, "package.json"));
const ts = require("typescript");
const root = mkdtempSync(join(process.env.PYM_SCRATCH, "strict-fixtures-"));
const write = (name, value) => {
  const full = join(root, name);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, value);
};
const basics = `const one: { run(): string } = { run: () => "one" };
const two: { run(): string } = { run: () => "two" };
declare const pick: boolean;
export {};`;
const sources = {
  // The reviewer's set (Sol 6.2, review 4).
  "basic": `one.run(); // target
  (pick ? one : two).run(); // target`,
  "discriminant": `const a: { kind: "a"; run(): string } = {kind: "a", run: () => "a"};
  const b: { kind: "b"; run(): string } = {kind: "b", run: () => "b"};
  const selected = pick ? a : b;
  if (selected.kind === "a") selected.run(); // target`,
  "array-reverse": `const arr = [one, two];
  arr.reverse();
  console.log(arr[0]!.run()); // target`,
  "array-copywithin": `const arr = [one, two];
  arr.copyWithin(0, 1);
  console.log(arr[0]!.run()); // target`,
  "array-shift": `const arr = [one, two];
  arr.shift();
  console.log(arr[0]!.run()); // target`,
  "array-push": `const arr = [one];
  arr.push(two);
  console.log(arr[1]!.run()); // target`,
  "array-sort": `const arr = [one, two];
  arr.sort((a, b) => b.run().localeCompare(a.run()));
  console.log(arr[0]!.run()); // target`,
  "array-index": `const arr = [one, two];
  arr[0]!.run(); // target
  arr[1]!.run(); // target
  arr.forEach(x => x.run()); // target`,
  "spread-record": `const overrides: Record<string, typeof two> = { item: two };
  const state = { item: one, ...overrides };
  console.log(state.item.run()); // target`,
  "spread-optional": `declare const overrides: { item?: typeof two };
  const state = { item: one, ...overrides };
  state.item.run(); // target`,
  "spread-union": `const left = { item: one };
  const right = { item: two };
  const state = { ...(pick ? left : right) };
  state.item.run(); // target`,
  "spread-self": `let state = { item: one };
  state = { ...state, ...{item: two} };
  state.item.run(); // target`,
  "shorthand-write": `const state = { one };
  state.one = two;
  console.log(state.one.run()); // target`,
  "shorthand-assign": `const state = { one };
  Object.assign(state, { one: two });
  console.log(state.one.run()); // target`,
  "shorthand-computed-write": `const state = { one };
  const key: keyof typeof state = "one";
  state[key] = two;
  console.log(state.one.run()); // target`,
  "regular-assign": `const state = { item: one };
  Object.assign(state, { item: two });
  console.log(state.item.run()); // target`,
  "class-property": `class State {
    item;
    constructor(flag: boolean) { this.item = flag ? one : two; }
  }
  new State(pick).item.run(); // target`,
  "class-accessor": `class State {
    get item() { return pick ? one : two; }
    set item(value: typeof one) { void value; }
  }
  new State().item.run(); // target`,
  "object-accessor": `const state = {
    get item() { return pick ? one : two; },
    set item(value: typeof one) { void value; },
  };
  state.item.run(); // target`,
  "typed-class-property": `class State {
    item: typeof one;
    constructor(flag: boolean) { this.item = flag ? one : two; }
  }
  new State(pick).item.run(); // target`,
  "logicals": `let maybe = pick ? one : undefined;
  (maybe ??= two).run(); // target
  (maybe ||= two).run(); // target
  (maybe &&= two)!.run(); // target`,
  "generic-safe-denial": `function first<T>(a: T, b: T): T { return a; }
  first(one, two).run(); // target
  function distinct<A, B>(a: A, b: B): A { return a; }
  distinct(one, two).run(); // target
  function wrap<T>(x: T): { item: T; fixed: typeof one } { return { item: x, fixed: one }; }
  wrap(pick ? one : two).fixed.run(); // target`,
  "json-import": `import config from "./review-data.json";
  const x = config.enabled ? one : two;
  x.run(); // target`,
  "generic-nullish": `function read<T extends typeof one | undefined>(item: T) {
    return (item ?? two).run(); // target
  }
  console.log(read(undefined));`,
  "generic-containers": `function box<T>(value: T): { wrapped: T; ok(): void } { return { wrapped: value, ok() {} }; }
  box(pick ? one : two).ok(); // target
  box(pick ? one : two).wrapped.run(); // target
  box(one).wrapped.run(); // target
  function store<T extends {run():string}>(current: T) { return {current}; }
  store(one).current.run(); // target`,
  "generic-tuple": `function pack<T>(value: T) { return [value] as const; }
  pack(one)[0].run(); // target
  pack(pick ? one : two)[0].run(); // target`,
  "generic-optional-chain": `function drill<T>(v: T) { return { v }; }
  const value = pick ? one : two;
  drill(value)?.v.run(); // target`,
  "satisfies": `const selected = (pick ? one : two) satisfies { run(): string };
  selected.run(); // target
  const selected2 = [pick ? one : two] as const;
  selected2[0].run(); // target`,
  "named-tuple": `declare const pair: [first: { run(): string }, second: { run(): string }];
  pair[0].run(); // target
  pair[1].run(); // target`,
  "plain-tuple": `declare const pair: [{ run(): string }, { run(): string }];
  pair[0].run(); // target
  pair[1].run(); // target`,
  "default-reassign": `function f(item = one) {
    item = two;
    return item.run(); // target
  }
  console.log(f());`,
  "default-explicit-undefined": `function f(item = one) {
    return item.run(); // target
  }
  console.log(f(undefined), f(two));`,
  "for-of-write": `for (let item of [one]) {
    item = two;
    console.log(item.run()); // target
  }`,
  "array-callback-write": `[one].forEach(item => {
    item = two;
    console.log(item.run()); // target
  });`,
  "interface-reduce": `interface A { run(): string }
  interface B { run(): string }
  const a: A = {run: () => "a"};
  const b: B = {run: () => "b"};
  console.log([a, b].reduce((_, y) => y).run()); // target`,
  "format-unrelated": `const left: { run(): string } = {run: () => "left"};
  const right: { run(): string } = {run: () => "right"};
  const choice = pick ? left : right;
  function isTagged<T>(value: T): value is T & {tag: string} { return "tag" in (value as object); }
  if (isTagged(choice)) choice.run(); // target`,
  "method-v-property": `const right: { run: () => string } = { run: () => "right" };
  const selected = pick ? one : right;
  selected.run(); // target`,
  "optional-member": `declare const a: { run?(): string };
  declare const b: { run?(): string };
  (pick ? a : b).run?.(); // target`,
  "index-mapped": `declare const a: { [name: string]: () => string };
  a.run!(); // target
  declare const b: { [K in "run" | "stop"]: () => string };
  b.run(); // target
  declare const selected: Pick<typeof one, "run"> | Pick<typeof two, "run">;
  selected.run(); // target`,
  "intersection": `declare const selected: { run(): string } & { run(): string; stop(): void };
  selected.run(); // target
  selected.stop(); // target`,
  "overload": `declare const selected: { run(input: string): string; run(input: number): number };
  selected.run("hello"); // target
  selected.run(42); // target`,
  "conditional-type": `type Result<T> = T extends "one" ? { run(): string } : { run(): string };
  declare const a: Result<"one">;
  declare const b: Result<"two">;
  (pick ? a : b).run(); // target`,
  "merge": `interface Thing { run(): string; }
  interface Thing { version: number; }
  declare const thing: Thing;
  thing.run(); // target`,
  "defaults": `function consume(item = one) {
    item.run(); // target
  }
  consume();
  consume(two);
  export { consume };`,
  "destructuring": `declare const state: { item?: typeof one };
  const { item: selected = two } = state;
  selected.run(); // target`,
  "await": `async function f() {
    const selected = await (pick ? Promise.resolve(one) : Promise.resolve(two));
    selected.run(); // target
  }
  async function get() { return pick ? one : two; }
  async function g() {
    const selected = await get();
    selected.run(); // target
  }`,
  "iterator": `function* values() { yield one; yield two; }
  for (const x of values()) x.run(); // target
  for (const x of [one, two]) x.run(); // target`,
  "for-await": `async function f() {
    for await (const x of [Promise.resolve(one), Promise.resolve(two)]) x.run(); // target
  }`,
  "switch": `function select(number: number) {
    switch(number) { case 1: return one; default: return two; }
  }
  select(1).run(); // target`,
  "closure": `let selected = one;
  function replace() { selected = two; }
  replace();
  selected.run(); // target`,
  "narrow-guard": `function tagged<T>(value: T): value is T & { tag: string } { return "tag" in (value as object); }
  const a = { run() {} };
  const b = { run() {}, tag: "tag" };
  const x = pick ? a : b;
  if (tagged(x)) x.run(); // target
  if ("tag" in x) x.run(); // target`,
  "narrow-instance": `class One { run(): string { return "one"; } }
  class Two { run(): string { return "two"; } }
  const x = pick ? new One() : new Two();
  if (x instanceof Two) x.run(); // target`,
  "recursive": `let recursive = one;
  recursive = pick ? recursive : two;
  recursive.run(); // target
  function f(): typeof one { return f(); }
  f().run(); // target`,
  "literal-lib": `import { lib } from "fake-lib";
  lib.api.run(); // target`,
  "global": `REVIEW_GLOBAL.api.run(); // target`,
  // This round's own: writes the walk must account for, each member named
  // apart so that no fixture's write reaches another's object.
  "alias-typed-write": `const state = { m0: one };
  const alias: { m0: typeof one } = state;
  alias.m0 = two;
  console.log(state.m0.run()); // target`,
  "param-write": `const state = { m1: one };
  function mutate(s: { m1: typeof one }) { s.m1 = two; }
  mutate(state);
  console.log(state.m1.run()); // target`,
  "any-write": `const state = { m2: one };
  const loose: any = state;
  loose.m2 = two;
  console.log(state.m2.run()); // target`,
  "record-computed-write": `const state = { m3: one };
  const map: Record<string, typeof one> = state;
  map["m3"] = two;
  console.log(state.m3.run()); // target`,
  "compound-member": `const state = { m4: pick ? one : undefined };
  state.m4 ??= two;
  console.log(state.m4!.run()); // target`,
  "destructure-default-rebound": `declare const source: { m5?: typeof one };
  let { m5 = one } = source;
  m5 = two;
  console.log(m5.run()); // target`,
  "destructure-default-missing": `declare const source: { m6?: typeof two };
  const { m6 = one } = source;
  console.log(m6.run()); // target`,
  "param-increment-other": `function f(m7 = one, count = 0) {
    count++;
    return m7.run(); // target
  }
  console.log(f());`,
  "param-maybe-undefined": `function f(m8 = one) {
    return m8.run(); // target
  }
  declare const maybe: typeof two | undefined;
  console.log(f(maybe));`,
  "array-alias-write": `const arr = [one];
  const other = arr;
  other[0] = two;
  console.log(arr[0]!.run()); // target`,
  "array-passed": `const arr = [one];
  function swap(list: (typeof one)[]) { list[0] = two; }
  swap(arr);
  console.log(arr[0]!.run()); // target`,
  "array-let": `let arr = [one];
  arr = [two];
  console.log(arr[0]!.run()); // target`,
  "for-of-destructure-write": `for (let [m12] of [[one]]) {
    m12 = two;
    console.log(m12!.run()); // target
  }`,
  "spread-any": `declare const extra: any;
  const state = { m13: one, ...extra };
  console.log(state.m13.run()); // target`,
  "spread-generic": `function f<T extends object>(extra: T) {
    const state = { m14: one, ...extra };
    return state.m14.run(); // target
  }
  console.log(f({ m14: two }));`,
  "class-param-write": `class State { m15 = one; }
  const state = new State();
  function mutate(s: { m15: typeof one }) { s.m15 = two; }
  mutate(state);
  console.log(state.m15.run()); // target`,
  "narrow-written-union": `class A { run(): string { return "a"; } }
  class B { run(): string { return "b"; } }
  declare const x: A | B;
  if (x instanceof B) x.run(); // target`,
  // The second reviewer's shapes (Opus 5.5, review 4).
  "opus-destructured-default": `const quiet: { run(): string } = { run: () => "quiet" };
  function c({ logger = one }: { logger?: typeof one } = {}) {
    if (!logger) logger = quiet;
    return logger.run(); // target
  }
  console.log(c());`,
  "opus-splice-nothing": `const arr = [one, two];
  arr.splice(0, 1);
  console.log(arr[0]!.run()); // target`,
  "opus-reverse-retarget": `const arr = [one, two];
  arr.reverse();
  console.log(arr[1]!.run()); // target`,
  "opus-generic-literals": `declare function either<T>(x: T, y: T): T;
  console.log(either({ r: one }, { r: two }).r.run()); // target`,
  "opus-cast-narrow": `class Cat { run(): string { return "cat"; } }
  class Robot { run(): string { return "robot"; } }
  declare const x: unknown;
  const v = x as Cat | Robot | string;
  if (v instanceof Cat) v.run(); // target`,
  "opus-class-map": `class JsonFormatter { run(): string { return "json"; } }
  class YamlFormatter { run(): string { return "yaml"; } }
  declare const name: string;
  new Map([["json", new JsonFormatter()], ["yaml", new YamlFormatter()]]).get(name)!.run(); // target`,
  // The stated limits (F3–F5).
  "f4-list": `export const list = [one];
  list[0]!.run(); // target`,
  "f4-other": `import { list } from "./f4-list";
  list.push(two);
  list.unshift(two);`,
  "f5-destructured-assign": `const state = { inner: { m26: one } };
  const { inner } = state;
  Object.assign(inner, { m26: two });
  state.inner.m26.run(); // target`,
  "f3-generic-setter": `class Box<T> { v: T; constructor(v: T) { this.v = v; } set(v: T) { this.v = v; } }
  const b = new Box(one);
  b.set(two);
  b.v.run(); // target`,
  "f3-map-set": `const m = new Map([["a", one]]);
  m.set("a", two);
  m.get("a")!.run(); // target`,
  "f3-holder-method": `const holder = { m29: one, swap() { holder.m29 = two; } };
  holder.swap();
  holder.m29.run(); // target`,
};
for (const [id, body] of Object.entries(sources)) write(`src/${id}.ts`, basics + "\n" + body + "\n");
write("src/review-data.json", '{"enabled":true}');
write("tsconfig.json", JSON.stringify({ compilerOptions: {
  strict: true, target: "ES2022", module: "ESNext", moduleResolution: "Bundler", resolveJsonModule: true,
  types: ["review-global-a", "review-global-b"], typeRoots: ["./node_modules/@types"],
}, include: ["src"] }));
write("package.json", '{"name":"review-fixture","dependencies":{"fake-lib":"1.0.0"},"devDependencies":{"@types/review-global-a":"1.0.0","@types/review-global-b":"1.0.0"}}');
write("node_modules/fake-lib/package.json", '{"name":"fake-lib","version":"1.0.0","types":"index.d.ts"}');
write("node_modules/fake-lib/index.d.ts", "export declare const lib: { api: { run(): number } };\n");
for (const id of ["a", "b"]) {
  const name = "review-global-" + id;
  write("node_modules/@types/" + name + "/package.json", JSON.stringify({ name: "@types/" + name, version: "1.0.0", types: "index.d.ts" }));
  write("node_modules/@types/" + name + "/index.d.ts", "declare var REVIEW_GLOBAL: { api: { run(): number } };\n");
}
const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = ts.getPreEmitDiagnostics(program);
for (const d of diagnostics) {
  const n = d.file?.getLineAndCharacterOfPosition(d.start).line + 1;
  console.error(d.file?.fileName.replace(root + "/", ""), n, d.code, ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}
assert.equal(diagnostics.length, 0);
console.log("STRICT_TSC_DIAGNOSTICS", diagnostics.length, ts.version);
const checker = program.getTypeChecker();
const relative = (p) => p.replace(root + "/", "");
const line = (text, position) => text.slice(0, position).split("\n").length;
const site = (file, offset, name) => `${file}:${offset}:${name}`;
const oracles = new Map();
for (const file of program.getRootFileNames().map((p) => program.getSourceFile(p))) {
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name;
      const n = line(file.text, name.getStart());
      const source = file.text.split("\n")[n - 1];
      if (source.includes("// target") && (name.text === "run" || name.text === "ok" || name.text === "stop")) {
        const symbol = checker.getSymbolAtLocation(name);
        oracles.set(site(relative(file.fileName), name.getStart(), name.text), {
          line: n, code: source.trim(),
          tsc: symbol?.declarations?.map((d) => {
            const sf = d.getSourceFile();
            return `${relative(sf.fileName)}:${line(sf.text, d.getStart())}`;
          }) ?? [],
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
const inspect = async (directory, label) => {
  const load = (file) => import(pathToFileURL(join(directory, "dist", file)));
  const { indexProject, LanguageRegistry, SqliteGraphStore } = await load("graph/index.js");
  const language = (await load("graph/languages/typescript/index.js")).default;
  const store = new SqliteGraphStore(join(root, label + ".sqlite"), label);
  try {
    const report = await indexProject(root, new LanguageRegistry([language]), store);
    console.log(label + "_REPORT", JSON.stringify({
      errors: report.errors, analysisErrors: report.analysisErrors, resolutionErrors: report.resolutionErrors,
      failures: store.failedFiles(),
    }));
    const byId = new Map(store.findSymbols().map((s) => [s.id, s]));
    const target = (id) => {
      const s = byId.get(id);
      return s ? `${s.file}:${line(store.getFile(s.file).text, s.range.start)}#${s.identity}` : id;
    };
    for (const link of store.links()) {
      if (link.kind !== "calls") continue;
      const key = site(link.file, link.range.start, link.targetName.split(".").at(-1));
      const row = oracles.get(key);
      if (!row) continue;
      row[label] = link.resolution === "resolved" ? target(link.targetId)
        : link.resolution === "ambiguous" ? link.candidates.map((c) => target(c.id))
        : [link.resolution, link.data?.reason, link.libraries];
    }
  } finally { store.close(); }
};
await inspect(build, "head");
await inspect(baseline, "main");
for (const [key, row] of oracles) console.log(key, JSON.stringify(row));
