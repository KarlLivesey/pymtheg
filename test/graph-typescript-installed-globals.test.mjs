// SPDX-License-Identifier: MIT
// Globals and augmentations from installed declarations: competing test
// globals, merged members, module augmentations, and a global the DOM
// library and @types/node both declare.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { LanguageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";

const manifest = (name, version) =>
  JSON.stringify({ name, version, types: "index.d.ts" });

async function project() {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-installed-types-"));
  const root = join(scratch, "checkout");
  await mkdir(root);
  const registry = new LanguageRegistry([typescript]);
  return {
    root,
    request: (command, args = []) =>
      executeGraph({ command, args, root }, { registry }),
    read(run) {
      const store = openSqliteGraphStore(
        join(root, ".pymtheg/rebuildable/graph.sqlite"),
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

test("captured competing test types use the compiler's global symbol", async () => {
  const { request, read, write } = await project();
  await write(
    "tsconfig.json",
    '{"compilerOptions":{"types":["vitest/globals","chai"]}}',
  );
  await write("main.ts", "expect(true); vi.fn();");
  await write("node_modules/vitest/package.json", manifest("vitest", "1.0.0"));
  await write(
    "node_modules/vitest/globals.d.ts",
    "declare function expect(value: boolean): void; declare namespace vi { function fn(): void; }",
  );
  await request("index");
  read((_, call) => {
    assert.equal(
      call("main.ts", "expect").data.reason,
      "competing-test-globals",
    );
    assert.equal(target(call("main.ts", "vi.fn")).unit, "vitest");
  });
  await write(
    "node_modules/@types/chai/package.json",
    manifest("@types/chai", "1.0.0"),
  );
  await write(
    "node_modules/@types/chai/index.d.ts",
    "export declare const expect: unknown;",
  );
  await request("index");
  read((_, call) =>
    assert.equal(target(call("main.ts", "expect")).unit, "vitest"),
  );
  await write(
    "node_modules/@types/chai/index.d.ts",
    "declare function expect(value: string): void;",
  );
  await request("index");
  read((_, call) => {
    const link = call("main.ts", "expect");
    assert.equal(link.resolution, "ambiguous");
    assert.deepEqual(link.libraries.map(({ unit }) => unit).sort(), [
      "chai",
      "vitest",
    ]);
  });
});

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
      assert.equal(link.resolution, "ambiguous", name);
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

test("globals that competing test packages both declare are not a merged global", async () => {
  // types: ["jest", "mocha"]: describe from two frameworks.
  const describe = await globalsCase(
    {
      "tsconfig.json": config({ lib: ["es2022"], types: ["jest", "mocha"] }),
      ...typesPackage(
        "@types/jest",
        "declare function describe(name: string, fn: () => void): void;\n",
      ),
      ...typesPackage(
        "@types/mocha",
        "declare function describe(title: string, fn: () => void): void;\n",
      ),
      "src/main.ts": 'describe("x", () => {});\nexport {};\n',
    },
    "src/main.ts",
    "describe",
  );
  assert.equal(describe.data.mergedGlobal, undefined);
  // vitest/globals and @types/chai: expect from two assertion libraries.
  const expect = await globalsCase(
    {
      "tsconfig.json": config({
        lib: ["es2022"],
        types: ["vitest/globals", "chai"],
      }),
      "node_modules/vitest/package.json": manifest("vitest", "1.0.0"),
      "node_modules/vitest/index.d.ts": "export {};\n",
      "node_modules/vitest/globals.d.ts":
        "declare function expect(value: unknown): void;\n",
      ...typesPackage(
        "@types/chai",
        "declare function expect(target: unknown): void;\n",
      ),
      "src/main.ts": "expect(1);\nexport {};\n",
    },
    "src/main.ts",
    "expect",
  );
  assert.equal(expect.data.mergedGlobal, undefined);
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
