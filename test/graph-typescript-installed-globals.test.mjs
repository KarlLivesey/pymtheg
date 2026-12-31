// SPDX-License-Identifier: MIT
// Globals and augmentations from installed declarations: merged members,
// module augmentations, and a global the DOM library and @types/node both
// declare.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { languageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import { knownCallers } from "../dist/graph/known-callers.js";
import * as graphStore from "../dist/graph/store.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";

const manifest = (name, version) =>
  JSON.stringify({ name, version, types: "index.d.ts" });

async function project() {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-installed-types-"));
  const root = join(scratch, "checkout");
  await mkdir(root);
  const registry = languageRegistry([typescript]);
  return {
    root,
    request: (command, args = []) =>
      executeGraph({ command, args, root }, { registry }),
    read(run) {
      const store = openSqliteGraphStore(
        join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
        undefined,
        { readOnly: true },
      );
      try {
        const call = (file, name) => {
          const links = graphStore
            .links(store)
            .filter(
              (link) =>
                link.file === file &&
                link.kind === "calls" &&
                link.targetName === name,
            );
          assert.equal(links.length, 1, name);
          return links[0];
        };
        return run(store, call);
      } finally {
        graphStore.close(store);
      }
    },
    async write(path, text) {
      const destination = join(root, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, text);
    },
  };
}

const target = (link) => {
  assert.equal(link.resolution, "library", JSON.stringify(link.data));
  const rest = { ...link.libraries[0] };
  delete rest.id;
  return rest;
};

test("a call on a member merged from several declarations links the declaration its signature selects", async () => {
  const { request, read, write } = await project();
  await write(
    "node_modules/stream-kit/package.json",
    manifest("stream-kit", "1.0.0"),
  );
  await write(
    "node_modules/stream-kit/index.d.ts",
    "export interface Readable { once(event: 'end', listener: () => void): this; }\nexport declare const source: Readable;\nexport interface Logger { log(message: string): void; }\nexport declare const logger: Logger;\n",
  );
  await write(
    "node_modules/busy-kit/package.json",
    manifest("busy-kit", "1.0.0"),
  );
  await write(
    "node_modules/busy-kit/index.d.ts",
    "import 'stream-kit';\ndeclare module 'stream-kit' { interface Readable { once(event: 'limit', listener: () => void): this; } interface Logger { log(message: string, ...rest: unknown[]): void; } }\nexport {};\n",
  );
  await write(
    "node_modules/union-kit/package.json",
    manifest("union-kit", "1.0.0"),
  );
  await write(
    "node_modules/union-kit/index.d.ts",
    "export interface A { run(): void } export interface B { run(): void }\nexport declare const either: A | B;\n",
  );
  await write(
    "main.ts",
    [
      'import "busy-kit";',
      'import { logger, source } from "stream-kit";',
      'import { either } from "union-kit";',
      "source.once('end', () => {});",
      "either.run();",
      "logger.log('x');",
      "",
    ].join("\n"),
  );
  await request("index");
  read((store) => {
    const calls = (name) =>
      graphStore
        .links(store)
        .filter(
          (link) =>
            link.file === "main.ts" &&
            link.kind === "calls" &&
            link.targetName === name,
        );
    const [end] = calls("source.once");
    assert.equal(end.resolution, "library", JSON.stringify(end.data));
    assert.deepEqual(
      end.libraries.map(({ unit, symbol }) => [unit, symbol]),
      [["stream-kit", "Readable.prototype.once"]],
    );
    // Both merged declarations accept the arguments: the checker's choice is
    // declaration order, so it stays a candidate set.
    const [log] = calls("logger.log");
    assert.ok(
      log.resolution !== "library" || log.libraries.length !== 1,
      JSON.stringify(log),
    );
    // A union receiver is dispatch: never narrowed to one arm.
    const [run] = calls("either.run");
    assert.ok(
      run.resolution !== "library" || run.libraries.length !== 1,
      JSON.stringify(run),
    );
  });
});

// C-42: one global declared by the DOM library and by @types/node.
async function environmentLayout(write, main, extra = {}) {
  await write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        lib: ["es2022", "dom"],
        types: ["node", "kit-a", "kit-b"],
      },
      include: ["src"],
    }),
  );
  await write(
    "node_modules/@types/node/package.json",
    manifest("@types/node", "20.0.0"),
  );
  await write(
    "node_modules/@types/node/index.d.ts",
    [
      "export {};",
      "declare global {",
      "  interface Console { log(...data: any[]): void }",
      "  var console: Console;",
      "  function setTimeout(callback: () => void, ms?: number): number;",
      "  interface URL { href: string }",
      // As @types/node declares it: the DOM's type where the DOM library is loaded.
      "  var URL: typeof globalThis extends { onmessage: any; URL: infer T } ? T : { new (url: string): URL };",
      "}",
      "",
    ].join("\n"),
  );
  for (const name of ["kit-a", "kit-b"]) {
    await write(`node_modules/${name}/package.json`, manifest(name, "1.0.0"));
    await write(
      `node_modules/${name}/index.d.ts`,
      `interface Runner${name.at(-1).toUpperCase()} { run(): void }\n`,
    );
  }
  await write("src/main.ts", main);
  for (const [path, text] of Object.entries(extra)) await write(path, text);
}
const linkAt = (store, name) => {
  const links = graphStore
    .links(store)
    .filter((link) => link.file === "src/main.ts" && link.targetName === name);
  assert.equal(links.length, 1, name);
  return links[0];
};
const units = (link) =>
  (link.libraries ?? [])
    .map(({ ecosystem, unit }) => `${ecosystem}:${unit}`)
    .sort();

test("a global declared by the DOM library and by @types/node is one merged environment global; a shared member name is not", async () => {
  const { request, read, write } = await project();
  await environmentLayout(
    write,
    [
      'console.log("x");',
      "setTimeout(() => {}, 1);",
      // As in vitejs/vite packages/vite/src/shared/moduleRunnerTransport.ts.
      'export const url = new URL("ws://localhost");',
      // Different global symbols that share a member name.
      "declare const r: RunnerA | RunnerB;",
      "r.run();",
      "",
    ].join("\n"),
  );
  await request("index");
  read((store) => {
    const run = linkAt(store, "r.run");
    assert.notEqual(run.resolution, "library");
    assert.equal(run.data.mergedGlobal, undefined);
    for (const name of ["console.log", "setTimeout", "URL"]) {
      const link = linkAt(store, name);
      assert.equal(link.resolution, "resolved", name);
      assert.equal(link.data.mergedGlobal, true, name);
      assert.deepEqual(link.candidates, [], name);
      assert.equal(units(link).length, 2, name);
      assert.ok(units(link).includes("dom:dom"), name);
      assert.ok(
        link.libraries.every(({ symbol }) => !!symbol),
        name,
      );
    }
  });
});

// C-42 (narrowed D23) and the guards of the mark: each case below is a set
// the compiler merges, or one that spans programs, that must not be marked.
async function globalsCase(files, file = "src/main.ts", name) {
  const { request, read, write } = await project();
  for (const [path, text] of Object.entries(files)) await write(path, text);
  await request("index");
  let link;
  read((store) => {
    const links = graphStore
      .links(store)
      .filter((l) => l.file === file && l.targetName === name);
    assert.equal(links.length, 1, `${file} ${name}`);
    link = links[0];
  });
  return link;
}
const config = (compilerOptions, include = ["src"]) =>
  JSON.stringify({
    compilerOptions: { strict: true, ...compilerOptions },
    include,
  });
const typesPackage = (name, text) => ({
  [`node_modules/${name}/package.json`]: manifest(name, "1.0.0"),
  [`node_modules/${name}/index.d.ts`]: text,
});

test("a global whose variable declarations disagree on the type is not a merged global; one that agrees is", async () => {
  const layout = (a, b) => ({
    "tsconfig.json": config({ lib: ["es2022"], types: ["env-a", "env-b"] }),
    ...typesPackage("env-a", `declare var shared: ${a};\n`),
    ...typesPackage("env-b", `declare var shared: ${b};\n`),
    "src/main.ts": "shared();\nexport {};\n",
  });
  const differ = await globalsCase(
    layout("() => void", "(x?: number) => string"),
    "src/main.ts",
    "shared",
  );
  assert.equal(differ.data.mergedGlobal, undefined);
  const agree = await globalsCase(
    layout("() => void", "() => void"),
    "src/main.ts",
    "shared",
  );
  assert.equal(agree.data.mergedGlobal, true);
});

test("projects of the same typings ask once whether these contradict each other, and any other for itself", async () => {
  // Names of its own: answers are kept for the whole process.
  const says = (type) => `declare var shared: ${type};\n`;
  const same = "() => void",
    other = "(x?: number) => string";
  const main = "shared();\nexport {};\n";
  const settings = (name, types, more) =>
    JSON.stringify({
      // Each leads other names elsewhere: no two of them are one program.
      compilerOptions: {
        ...{ strict: true, lib: ["es2022"], types },
        paths: { [`${name}/*`]: ["./*"] },
        ...more,
      },
      include: ["."],
    });
  const files = {
    ...typesPackage("said-a", says(same)),
    ...typesPackage("said-b", says(same)),
    ...typesPackage("said-c", says(other)),
    ...Object.fromEntries(
      [
        ["one", ["said-a", "said-b"], {}],
        ["again", ["said-a", "said-b"], { outDir: "out" }],
        ["third", ["said-a", "said-b"], { rootDir: "." }],
        ["contrary", ["said-a", "said-c"], {}],
        ["target", ["said-a", "said-b"], { target: "es2020" }],
        ["own", ["said-a", "said-b"], {}],
      ].flatMap(([name, types, more]) => [
        [`${name}/tsconfig.json`, settings(name, types, more)],
        [`${name}/main.ts`, main],
      ]),
    ),
    // One of its own files says something for all.
    "own/more.d.ts": "interface Said { here: number }\n",
  };
  const { request, read, write } = await project();
  for (const [path, text] of Object.entries(files)) await write(path, text);
  resetGraphWork();
  await request("index");
  const marks = () => {
    const found = {};
    read((store) => {
      for (const { file, targetName, data } of graphStore.links(store))
        if (targetName === "shared")
          found[file.split("/")[0]] = data.mergedGlobal ?? false;
    });
    return found;
  };
  const expected = {
    one: true,
    again: true,
    third: true,
    contrary: false,
    target: true,
    own: true,
  };
  assert.deepEqual(marks(), expected);
  assert.equal(graphWork.counts["typescript.conflictScans"], 4);
  // The same paths with another content: nothing of before is taken.
  await write("node_modules/said-b/index.d.ts", says(other));
  await request("index");
  assert.deepEqual(
    marks(),
    Object.fromEntries(Object.keys(expected).map((name) => [name, false])),
  );
  // What a file that is heard by all takes from another one takes part too: by
  // an edit of that one, and where two projects lead one name to two files.
  const value = (type) => `export interface Foo {\n  value: ${type};\n}\n`;
  const heard =
    'import type { Foo } from "./foo";\ndeclare global {\n  interface X extends Foo {}\n}\n';
  for (const [path, text] of Object.entries({
    ...typesPackage("said-x", 'declare var shared: () => X["value"];\n'),
    ...typesPackage("said-s", "declare var shared: () => string;\n"),
    "node_modules/said-c/index.d.ts": says(other),
    "heard/tsconfig.json": settings("heard", ["said-x", "said-s"], {}),
    "heard/main.ts": main,
    "heard/global.d.ts": heard,
    "heard/foo.ts": value("string"),
    // One `foo.ts` for both, which gives on what `model` leads to.
    "both/global.d.ts": heard,
    "both/foo.ts": 'export type { Foo } from "model";\n',
    "text/model.ts": value("string"),
    "count/model.ts": value("number"),
    ...Object.fromEntries(
      ["text", "count"].flatMap((name) => [
        [
          `${name}/tsconfig.json`,
          JSON.stringify({
            compilerOptions: {
              ...{ strict: true, lib: ["es2022"] },
              types: ["said-x", "said-s"],
              paths: { model: ["./model.ts"] },
            },
            include: [".", "../both"],
          }),
        ],
        [`${name}/main.ts`, main],
      ]),
    ),
  }))
    await write(path, text);
  await request("index");
  const { heard: before, text, count } = marks();
  assert.deepEqual(
    { before, text, count },
    { before: true, text: true, count: false },
  );
  await write("heard/foo.ts", value("number"));
  await request("index");
  assert.equal(marks().heard, false);
  // Whether a package's file is an ES module says its package.json alone.
  const choice = (more) =>
    JSON.stringify({
      name: "choice",
      version: "1.0.0",
      types: "index.d.ts",
      ...more,
    });
  for (const [path, text] of Object.entries({
    "node_modules/choice/package.json": choice({}),
    "node_modules/choice/index.d.ts": "export type Value = string;\n",
    ...typesPackage(
      "said-v",
      'declare var shared: () => import("choice").Value;\n',
    ),
    "format/tsconfig.json": settings("format", ["said-v", "said-s"], {
      ...{ module: "node16", moduleResolution: "node16" },
    }),
    "format/main.ts": main,
  }))
    await write(path, text);
  await request("index");
  assert.equal(marks().format, true);
  await write("node_modules/choice/package.json", choice({ type: "module" }));
  await request("index");
  assert.equal(marks().format, false);
});

test("an interface that adds nothing is no conflict and is not checked; one that brings another base is", async () => {
  // `shared` agrees: only what is said of `Thing` can set the two apart.
  const says = "declare var shared: () => void;\n";
  const layout = (other) => ({
    "tsconfig.json": config({ lib: ["es2022"], types: ["env-a", "env-b"] }),
    ...typesPackage(
      "env-a",
      `${says}interface Top { top: number }\ninterface Mid extends Top { mid: number }\ninterface Thing extends Mid { own: string }\n`,
    ),
    ...typesPackage("env-b", other.startsWith("export") ? other : says + other),
    "src/main.ts": "shared();\nexport {};\n",
  });
  for (const [other, names, merged] of [
    // The base itself, and one further up, each with the same members.
    ["interface Thing extends Mid {}\n", 1, true],
    ["interface Thing extends Top {}\n", 1, true],
    // The same name for another interface, whose member has another type.
    [
      "export {};\ninterface Top { top: string }\ndeclare global { var shared: () => void; interface Thing extends Top {} }\n",
      2,
      undefined,
    ],
    ["interface Thing { own: number }\n", 2, undefined],
  ]) {
    resetGraphWork();
    const link = await globalsCase(layout(other), "src/main.ts", "shared");
    assert.equal(link.data.mergedGlobal, merged, other);
    assert.equal(graphWork.counts["typescript.conflictNames"], names, other);
  }
  // Empty in both: there is none to hold the other against, in any order.
  for (const types of [
    ["env-a", "env-b"],
    ["env-b", "env-a"],
  ]) {
    const link = await globalsCase(
      {
        "tsconfig.json": config({ lib: ["es2022"], types }),
        ...typesPackage("env-a", `${says}interface Thing {}\n`),
        ...typesPackage("env-b", `${says}interface Thing extends Missing {}\n`),
        "src/main.ts": "shared();\nexport {};\n",
      },
      "src/main.ts",
      "shared",
    );
    assert.equal(link.data.mergedGlobal, undefined, types.join());
  }
});

test("a merged global beside an unread file that declares no global keeps its set", async () => {
  const { request, read, write } = await project();
  await environmentLayout(write, 'console.log("x");\nexport {};\n', {
    "src/broken.ts": "export const z = 1;\nlet = ;\n",
  });
  await request("index");
  read((store) => {
    const link = linkAt(store, "console.log");
    assert.equal(link.data.mergedGlobal, true);
    assert.ok(link.data.assumes.includes("no-unseen-declarations"));
  });
});

test("an augmentation contributes its members, not the installed module's identity", async () => {
  const { request, read, write } = await project();
  await write(
    "node_modules/augment-kit/package.json",
    manifest("augment-kit", "1.0.0"),
  );
  await write(
    "node_modules/augment-kit/index.d.ts",
    "export interface Value { original(): void } export declare const value: Value; declare global { interface Element {} interface ErrorConstructor { fixtureStatic(): void } }",
  );
  await write(
    "main.ts",
    'import { value } from "augment-kit"; declare module "augment-kit" { interface Value { added: () => void } } value.original(); value.added(); export type DomElement = Element; class SubError extends Error { constructor() { super(); } }',
  );
  await request("index");
  read((store, call) => {
    assert.equal(
      target(call("main.ts", "value.original")).symbol,
      "Value.prototype.original",
    );
    const opened = graphStore
      .links(store)
      .find((link) => link.targetName === "augment-kit");
    assert.equal(target(opened).unit, "augment-kit");
    const added = call("main.ts", "value.added");
    assert.equal(added.resolution, "resolved");
    assert.equal(
      graphStore.findSymbols(store).find(({ id }) => id === added.targetId)
        ?.file,
      "main.ts",
    );
    const element = graphStore
      .links(store)
      .find((link) => link.targetName === "Element");
    assert.equal(target(element).ecosystem, "dom");
    assert.equal(target(call("main.ts", "super")).ecosystem, "typescript-lib");
  });
});

test("an installed directory augmentation keeps the original type identity", async () => {
  const { request, read, write } = await project();
  await write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"CommonJS","moduleResolution":"Node10","esModuleInterop":true},"files":["main.ts"]}',
  );
  await write(
    "main.ts",
    [
      'import CodeMirror from "codemirror";',
      'import "codemirror/addon/edit/closebrackets";',
      "export type Options = CodeMirror.EditorConfiguration;",
      "export type Extra = CodeMirror.EmptyOptions;",
      "declare const options: Options;",
      "options.closeBrackets();",
    ].join("\n"),
  );
  const types = "node_modules/@types/codemirror";
  await write(`${types}/package.json`, manifest("@types/codemirror", "1.0.0"));
  await write(
    `${types}/index.d.ts`,
    "declare namespace CodeMirror { interface EditorConfiguration { lineNumbers?: boolean } interface EmptyOptions {} } export = CodeMirror;",
  );
  await write(
    `${types}/addon/edit/closebrackets.d.ts`,
    'import "../../"; declare module "../../" { interface EditorConfiguration { closeBrackets(): void } interface EmptyOptions { enabled: boolean } }',
  );
  await request("index");
  read((store, call) => {
    const type = graphStore
      .links(store)
      .find(
        ({ kind, targetName }) =>
          kind === "references" &&
          targetName === "CodeMirror.EditorConfiguration",
      );
    assert.deepEqual(target(type), {
      ecosystem: "npm",
      unit: "codemirror",
      symbol: "CodeMirror.EditorConfiguration",
      version: "1.0.0",
      versionSource: `${types}/package.json`,
      evidence: "declaring-owner",
    });
    const empty = graphStore
      .links(store)
      .find(({ targetName }) => targetName === "CodeMirror.EmptyOptions");
    assert.equal(target(empty).symbol, "CodeMirror.EmptyOptions");
    assert.equal(
      target(call("main.ts", "options.closeBrackets")).symbol,
      "EditorConfiguration.prototype.closeBrackets",
    );
  });
});

test("an augmentation does not own a synthetic default export", async () => {
  const { request, read, write } = await project();
  await write("tsconfig.json", '{"compilerOptions":{"esModuleInterop":true}}');
  await write(
    "main.ts",
    'import React from "react"; import "fixture-augment"; React.open();',
  );
  await write("node_modules/react/package.json", manifest("react", "1.2.3"));
  await write(
    "node_modules/react/index.d.ts",
    "export = React; declare namespace React { function open(): void; }",
  );
  await write(
    "node_modules/fixture-augment/package.json",
    manifest("fixture-augment", "1.0.0"),
  );
  await write(
    "node_modules/fixture-augment/index.d.ts",
    'import "react"; declare module "react" { interface Extra { value: boolean } }',
  );
  await request("index");
  read((store, call) => {
    const binding = graphStore
      .links(store)
      .find((link) => link.file === "main.ts" && link.targetName === "default");
    assert.equal(target(binding).unit, "react");
    assert.equal(target(binding).version, "1.2.3");
    assert.equal(target(call("main.ts", "React.open")).unit, "react");
  });
});

test("a file that no config includes sees the type packages its nearest config names, and no choice between two", async () => {
  const { request, read, write } = await project();
  const packages = {
    "@types/runner":
      "declare namespace runner { interface Checks { equal(): void } }\ndeclare function expect(value: unknown): runner.Checks;\n",
    // Adds to the runner's own type, as a package of matchers does.
    matchers:
      "declare namespace runner { interface Checks { visible(): void } }\n",
    // Declares the runner's own global.
    rival:
      "interface RivalChecks { equal(): void }\ndeclare function expect(value: unknown): RivalChecks;\n",
    first:
      "interface First { same(): void }\ndeclare function check(): First;\n",
    second:
      "interface Second { same(): void }\ndeclare global { let check: () => Second }\nexport {};\n",
    // Another platform's own classes in place of the library's.
    platform: "declare class Response { equal(): void }\n",
    // One more signature for the library, and one member it has already.
    wider: "interface Response { json<T>(): T; added(): void }\n",
    meta: "interface ImportMeta { url: string; readonly env: MetaEnv }\ninterface MetaEnv { mode(): void }\n",
    framework:
      "interface Claimed { equal(): void }\ndeclare function claim(value: unknown): Claimed;\ndeclare function $(value: string): Claimed;\n",
    // Takes the library away from every program that loads it.
    bare: '/// <reference no-default-lib="true" />\ninterface Bare { equal(): void }\ndeclare function bare(): Bare;\n',
    dependency:
      "export interface Shared { real(): void }\nexport declare const shared: Shared;\n",
    extending:
      'import "dependency";\ndeclare module "dependency" { interface Shared { real(again: string): void } }\ndeclare global { function extending(): void }\n',
    adding:
      'import "dependency";\ndeclare module "dependency" { interface Shared { extra(): void } }\n',
    own: "export interface Own { equal(): void }\nexport declare function expect(value: unknown): Own;\n",
  };
  for (const [name, text] of Object.entries(packages)) {
    await write(`node_modules/${name}/package.json`, manifest(name, "1.0.0"));
    await write(`node_modules/${name}/index.d.ts`, text);
  }
  // A package without declarations is no missing part of the project.
  await write("node_modules/@types/empty/package.json", '{"name":"empty"}');
  const config = (...types) =>
    JSON.stringify({ compilerOptions: { types }, include: ["src"] });
  const use = "expect(1).equal();\nexpect(2).visible();\n";
  for (const [path, text] of Object.entries({
    "one/tsconfig.json": config(
      "runner",
      "matchers",
      "rival",
      "platform",
      "absent",
    ),
    "one/src/index.ts": "export {};\n",
    "one/test/use.ts": use + 'new Response("").text();\n',
    "one/test/own.ts": 'import { expect } from "own";\nexpect(1).equal();\n',
    "two/tsconfig.json": config("matchers", "first", "second"),
    "two/test/use.ts": use + "check().same();\n",
    // A config that names no packages has no say; one it names is found where
    // that config finds it.
    "roots/tsconfig.json": JSON.stringify({
      compilerOptions: { types: ["local"], typeRoots: ["typings"] },
      include: ["src"],
    }),
    "roots/tsconfig.build.json": '{"include":["src"]}',
    "roots/typings/local/index.d.ts":
      "declare namespace runner { interface Checks { visible(): void } }\n",
    "roots/test/use.ts": use,
    // What the project's own files declare stays theirs.
    "mine/tsconfig.json": config("framework"),
    "mine/test/claim.d.ts":
      "interface Mine { equal(): void }\ndeclare function claim(value: string): Mine;\n",
    "mine/test/use.ts":
      '/// <reference path="./claim.d.ts" />\nclaim("a").equal();\n',
    "mine/test/own.js": "function $(a) { return a; }\n$(3);\n",
    "mine/test/free.ts": "export {};\nclaim(1).equal();\n",
    "library/tsconfig.json": config("wider", "meta"),
    "library/test/use.ts":
      'export {};\nnew Response("").json();\nimport.meta.url.slice(1);\nnew URL("./x", import.meta.url);\nimport.meta.resolve("x");\nimport.meta.env.mode();\n',
    "bare/tsconfig.json": config("bare"),
    "bare/test/use.ts": 'document.querySelector("a");\n',
    "extends/tsconfig.json": config("extending", "adding"),
    "extends/test/use.ts":
      'import { shared } from "dependency";\nshared.real();\nshared.extra();\nextending();\n',
    "differ/tsconfig.json": config("matchers"),
    "differ/tsconfig.build.json": config("first"),
    "differ/test/use.ts": use,
  }))
    await write(path, text);
  await request("index");
  read((store, call) => {
    assert.equal(
      target(call("one/test/use.ts", "(expression).visible")).unit,
      "matchers",
    );
    assert.equal(
      target(call("one/test/use.ts", "(expression).equal")).unit,
      "runner",
    );
    assert.equal(
      target(call("one/test/own.ts", "(expression).equal")).unit,
      "own",
    );
    // The library's own class stays when a package would replace it.
    const text = call("one/test/use.ts", "(expression).text");
    assert.equal(text.resolution, "library", JSON.stringify(text));
    // Two frameworks declare `check`: neither is taken, the matchers are.
    const same = call("two/test/use.ts", "(expression).same");
    assert.equal(same.resolution, "unresolved", JSON.stringify(same));
    assert.equal(
      target(call("two/test/use.ts", "(expression).visible")).unit,
      "matchers",
    );
    const local = call("roots/test/use.ts", "(expression).visible");
    assert.equal(
      graphStore.findSymbols(store).find(({ id }) => id === local.targetId)
        ?.file,
      "roots/typings/local/index.d.ts",
      JSON.stringify(local),
    );
    const declared = (link) =>
      graphStore.findSymbols(store).find(({ id }) => id === link.targetId)
        ?.file;
    assert.equal(
      declared(call("mine/test/use.ts", "(expression).equal")),
      "mine/test/claim.d.ts",
    );
    assert.equal(declared(call("mine/test/own.js", "$")), "mine/test/own.js");
    assert.equal(
      target(call("mine/test/free.ts", "(expression).equal")).unit,
      "framework",
    );
    // The library's members stay; a property both write as `string` is one.
    for (const [name, unit] of [
      ["(expression).json", "dom"],
      ["(expression).slice", "es"],
      ["(expression).resolve", "dom"],
      ["URL", "dom"],
      ["(expression).mode", "meta"],
    ]) {
      const link = call("library/test/use.ts", name);
      assert.equal(link.resolution, "library", `${name} ${link.data.reason}`);
      assert.deepEqual(
        units(link).map((each) => each.split(":")[1]),
        [unit],
      );
    }
    assert.deepEqual(
      units(call("bare/test/use.ts", "document.querySelector")),
      ["dom:dom"],
    );
    // A package may add to what it depends on, not repeat a member of it.
    assert.equal(
      target(call("extends/test/use.ts", "shared.real")).unit,
      "dependency",
    );
    assert.equal(
      target(call("extends/test/use.ts", "shared.extra")).unit,
      "adding",
    );
    assert.equal(
      call("extends/test/use.ts", "extending").resolution,
      "unresolved",
    );
    // Two configs of one folder disagree: what is installed for all stays.
    assert.equal(
      target(call("differ/test/use.ts", "(expression).equal")).unit,
      "runner",
    );
    assert.equal(
      call("differ/test/use.ts", "(expression).visible").resolution,
      "unresolved",
    );
  });
});

test("Node expected but left out of the program: its installed declarations say which globals stay withheld", async () => {
  const { request, read, write } = await project();
  for (const [path, text] of Object.entries({
    "tsconfig.json": config({
      target: "es2022",
      lib: ["es2022", "dom"],
      types: [],
    }),
    "src/main.ts": [
      "process.exitCode = 1;",
      "Math.max(1, 2);",
      'new Error("x");',
      'console.log("x");',
      "declare const either: Console | Record<string, any>;",
      'either.log("x");',
      "",
    ].join("\n"),
    ...typesPackage(
      "@types/node",
      [
        "declare var process: { exitCode?: number };",
        "interface Console { log(...data: any[]): void }",
        "interface ErrorConstructor { captureStackTrace(target: object): void }",
      ].join("\n"),
    ),
  }))
    await write(path, text);
  await request("index");
  read((store) => {
    // Node declares neither `Math` nor a construct signature of `Error`.
    for (const name of ["Math.max", "Error"])
      assert.deepEqual(units(linkAt(store, name)), ["typescript-lib:es"], name);
    // Node merges `log` into `Console`: the DOM answer alone is not the set,
    // but one of it, and is shown as that.
    const { data } = linkAt(store, "console.log");
    assert.equal(data.reason, "missing-global-types");
    assert.equal(
      knownCallers(data),
      "Possible: Console.prototype.log (dom), which the compiler names. It may be something else too.",
    );
    // Of two types, one answers with whatever the record holds: a part of the
    // answer is not shown for the whole.
    const half = linkAt(store, "either.log");
    assert.equal(half.resolution, "unresolved");
    assert.equal(knownCallers(half.data), undefined);
  });
  // The extra types are installed only in the nested package. Its inferred
  // script sees both installations, while the root still lacks one.
  const other = await project();
  const script = "tools/scripts/check.mjs";
  const types = "tools/node_modules/@types/extra";
  for (const [path, text] of Object.entries({
    "package.json": JSON.stringify({
      devDependencies: { "@types/node": "*", "@types/extra": "*" },
    }),
    "tsconfig.json": config({ target: "es2022", lib: ["es2022"] }),
    "src/main.ts": "Math.max(1, 2);\n",
    ...typesPackage("@types/node", "declare var process: {};"),
    "tools/package.json": '{"devDependencies":{"@types/extra":"*"}}',
    [`${types}/package.json`]: manifest("@types/extra", "1.0.0"),
    [`${types}/index.d.ts`]:
      '/// <reference types="optional-peer" />\ndeclare function runCheck(): void;',
    [script]: "const xs = [1]; xs.slice(); Math.max(1, 2); runCheck();",
    "tools/required.mjs":
      '/// <reference types="optional-peer" />\nMath.max(1, 2);',
  }))
    await other.write(path, text);
  await other.request("index");
  other.read((store, call) => {
    assert.equal(linkAt(store, "Math.max").data.reason, "missing-global-types");
    assert.equal(
      target(call(script, "xs.slice")).symbol,
      "Array.prototype.slice",
    );
    assert.equal(target(call(script, "Math.max")).symbol, "Math.max");
    assert.equal(
      target(call(script, "runCheck")).versionSource,
      `${types}/package.json`,
    );
    assert.equal(
      call("tools/required.mjs", "Math.max").data.reason,
      "missing-global-types",
    );
  });
  // Installed as a stub, for a package with types of its own, it has nothing
  // to declare: the compiler leaves it out by `"typings": null` alone.
  const extra = "node_modules/@types/extra";
  const missing = "missing-global-types";
  for (const [what, fields, declares, reason] of [
    ["a stub", { typings: null, main: "" }],
    ["one that names no file", { types: "" }, undefined, missing],
    ["one whose file is not there", { types: "a.d.ts" }, undefined, missing],
    ["a stub again", { typings: null }],
    ["a real one", { deprecated: "use extra" }, "declare var extra: 1;"],
    ["none", undefined, undefined, missing],
  ]) {
    await rm(join(other.root, extra), { recursive: true, force: true });
    if (fields)
      await other.write(
        `${extra}/package.json`,
        JSON.stringify({ name: "@types/extra", version: "2.0.0", ...fields }),
      );
    if (declares) await other.write(`${extra}/index.d.ts`, declares);
    await other.request("index");
    other.read((store) => {
      const link = linkAt(store, "Math.max");
      assert.equal(link.data.reason, reason, what);
      if (!reason) assert.equal(target(link).symbol, "Math.max", what);
    });
  }
});
