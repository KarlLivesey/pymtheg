// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import * as graphStore from "../dist/graph/store.js";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.ts";

const libraryTarget = (link) => {
  assert.equal(
    link.resolution,
    "library",
    `${link.targetName} ${JSON.stringify(link.data)}`,
  );
  assert.equal(link.libraries.length, 1);
  const target = { ...link.libraries[0] };
  delete target.id;
  return target;
};

test("bundled declarations prove the owner of an existing runtime use", async () => {
  await project(
    {
      // Vitest packages/vitest/src/node/pools/browser.ts uses Map.delete on openingSessions.
      "browser.ts": `export class BrowserPool {
        openingSessions = new Map<string, object>();
        close(sessionId: string) { this.openingSessions.delete(sessionId); }
      }
      declare const value: any;
      declare const unknownValue: unknown;
      value.delete('x');
      unknownValue.delete('x');
      class Local { local = true; delete(key: string) { return key.length > 0; } }
      function remove(mixed: Map<string, object> | Local) { mixed.delete('x'); }
      JSON.parse('null');
      Promise.all([]);
      ['a'].map(x => x);
      document.querySelector('a');
      fetch('/');
      export {};`,
      "script.js": `console.log('ready');\nprocess.cwd();`,
      "es-only/jsconfig.json": '{"compilerOptions":{"lib":["ES2022"]}}',
      "es-only/browser.js": `document.querySelector('a');`,
    },
    async (graph, report) => {
      clean(report);
      const calls = (at) =>
        graph
          .links("browser.ts", at, "calls")
          .sort((a, b) => a.range.start - b.range.start);
      const [mapDelete, any, unknown, mixed] = calls("delete");
      assert.deepEqual(libraryTarget(mapDelete), {
        ecosystem: "typescript-lib",
        unit: "es",
        symbol: "Map.prototype.delete",
        evidence: "declaring-owner",
      });
      assert.equal(any.resolution, "unresolved");
      assert.equal(unknown.resolution, "unresolved");
      assert.equal(mixed.resolution, "resolved");
      assert.equal(mixed.libraries[0].symbol, "Map.prototype.delete");
      assert.ok(
        mixed.candidates.some(
          ({ id }) => id === graph.symbol("browser.ts", "Local.delete").id,
        ),
      );
      assert.equal(libraryTarget(calls("parse")[0]).symbol, "JSON.parse");
      assert.equal(libraryTarget(calls("all")[0]).symbol, "Promise.all");
      assert.equal(
        libraryTarget(calls("map")[0]).symbol,
        "Array.prototype.map",
      );
      assert.equal(libraryTarget(calls("querySelector")[0]).unit, "dom");
      assert.equal(
        libraryTarget(calls("querySelector")[0]).symbol,
        "ParentNode.prototype.querySelector",
      );
      // script.js reads Node's `process`, but it is not in this program.
      const fetch = calls("fetch")[0];
      assert.equal(fetch.resolution, "library");
      assert.deepEqual(
        fetch.libraries.map(({ unit, symbol }) => [unit, symbol]),
        [["dom", "fetch"]],
      );
      // Node evidence without Node's declarations: its globals are withheld.
      assert.equal(
        graph.link("script.js", "log", "calls").data.reason,
        "missing-global-types",
      );
      assert.equal(
        graph.link("script.js", "cwd", "calls").resolution,
        "unresolved",
      );
      assert.equal(
        graph.link("es-only/browser.js", "querySelector", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("missing packages prove imports and namespace exports at their lexical bindings", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        dependencies: {
          zod: "4.4.1",
          "@scope/pkg": "^2.0.0",
          "missing-pkg": "^1",
          "react-router-dom": "^7",
        },
      }),
      "main.ts": `import { z } from 'zod';
        import fs from 'node:fs';
        import * as path from 'path';
        import * as sub from '@scope/pkg/client';
        import type { compile } from 'missing-pkg';
        import { renamed } from './barrel';
        import { getZ } from './nested/bridge';
        type Compile = typeof compile;
        z.string();
        fs.readFileSync('x');
        path['join']('a', 'b');
        sub.make();
        const pathAlias = path;
        pathAlias.resolve('a');
        renamed();
        getZ();
        compile();
        function shadow(path: any) { path.join('a'); }`,
      "barrel.ts": `export { make as renamed } from '@scope/pkg/client';`,
      "nested/package.json": '{"dependencies":{"zod":"3.26.0"}}',
      "nested/bridge.ts": `export { z as getZ } from 'zod';`,
      "jsx.tsx": `import ReactRouterDom = require('react-router-dom');
        import Link = ReactRouterDom.Link;
        import Nested = ReactRouterDom.Link.Nested;
        export const view = <ReactRouterDom.Link />;`,
      "ambient.d.ts": `import type * as http from 'node:http';
        export class IncomingMessage extends http.IncomingMessage {}`,
      "non-ambient.ts": `import type * as http from 'node:http';
        export class IncomingMessage extends http.IncomingMessage {}`,
      "common.cjs": `const fs = require('fs');
        const { join: combine } = require('node:path');
        fs.readFileSync('x');
        combine('x', 'y');
        require('node:fs').existsSync('x');
        let mutable = require('path');
        mutable = {};
        mutable.basename('x');`,
      // A variable stands for what it was given, if nothing gives it more.
      "kept.cjs": `var kept = require('path');
        let block = require('path');
        var { join: picked } = require('path');
        function inside() { kept.join('a'); block.join('a'); picked('a'); }
        if (process.argv.length) var branch = require('path');
        branch.join('a');
        early.join('a');
        var early = require('path');
        function local() { var local2 = require('path'); return local2.join('a'); }
        var hidden = require('path');
        hidden.join('a');
        function hides(hidden) { hidden.resolve('a'); }
        var held = require('path');
        ({ held: 1 }).held = { held: 2 }.held;
        held.join('a');`,
      "given.cjs": `var twice = require('path');
        var twice = { join() {} };
        twice.join('a');
        var both = require('path');
        var both = require('fs');
        both.join('a');
        function twoIn() { var pair = require('path'); var pair = require('fs'); pair.join('a'); }
        before = { join() {} };
        var before = require('path');
        before.join('a');
        var other = require('path');
        function gives() { other = { join() {} }; }
        other.join('a');
        var looped = require('path');
        for (looped of [{ join() {} }]) looped.join('a');
        var relooped = require('path');
        for (var relooped of [{ join() {} }]) relooped.join('a');
        var taken = require('path');
        ({ taken } = { taken: { join() {} } });
        taken.join('a');
        var listed = require('path');
        [listed] = [{ join() {} }];
        listed.join('a');
        function passed(param) { var param = require('path'); param.join('a'); }
        var named = require('path');
        function named() {}
        named.join('a');
        var scoped = require('path');
        with ({ scoped: { join() {} } }) scoped.join('a');
        try { throw 0; } catch (caught) { var caught = require('path'); caught.join('a'); }`,
      "eval.cjs": `var spoken = require('path');
        eval('spoken = {}');
        spoken.join('a');`,
      // What is written through another name of the object.
      "stubbed.cjs": `var fs = require('fs');
        var mock = fs;
        mock.readFileSync = () => 'stub';
        fs.readFileSync('a');
        fs.existsSync('a');
        let os = require('os');
        let later = os;
        later.type = () => 'stub';
        later = {};
        os.type();
        later.hostname();
        const net = require('net');
        var url = require('url');
        let given;
        given = net;
        given.isIP = () => 'stub';
        given = url;
        net.isIP('a');
        net.isIPv4('a');
        url.isIP('a');
        url.parse('a');`,
    },
    async (graph, report) => {
      clean(report);
      const call = (at) => graph.link("main.ts", at, "calls");
      assert.deepEqual(libraryTarget(graph.link("main.ts", "z", "imports")), {
        ecosystem: "npm",
        unit: "zod",
        symbol: "z",
        evidence: "import-binding",
        version: "4.4.1",
        versionSource: "package.json",
      });
      assert.deepEqual(libraryTarget(call("string")), {
        ecosystem: "npm",
        unit: "zod",
        evidence: "import-path",
        version: "4.4.1",
        versionSource: "package.json",
      });
      assert.deepEqual(libraryTarget(call("readFileSync")), {
        ecosystem: "node",
        unit: "fs",
        symbol: "readFileSync",
        evidence: "import-binding",
      });
      assert.equal(libraryTarget(call("path['join']")).symbol, "join");
      assert.equal(libraryTarget(call("resolve")).symbol, "resolve");
      assert.deepEqual(libraryTarget(call("make")), {
        ecosystem: "npm",
        unit: "@scope/pkg",
        symbol: "client:make",
        evidence: "import-binding",
      });
      assert.equal(libraryTarget(call("renamed")).symbol, "client:make");
      assert.deepEqual(libraryTarget(call("getZ")), {
        ecosystem: "npm",
        unit: "zod",
        symbol: "z",
        evidence: "import-binding",
        version: "3.26.0",
        versionSource: "nested/package.json",
      });
      assert.equal(call("compile").resolution, "unresolved");
      assert.equal(
        libraryTarget(graph.link("main.ts", "compile", "references")).symbol,
        "compile",
      );
      assert.equal(
        libraryTarget(graph.link("jsx.tsx", "Link", "calls")).symbol,
        "Link",
      );
      assert.deepEqual(
        libraryTarget(
          graph.link("jsx.tsx", "ReactRouterDom.Link", "references"),
        ),
        {
          ecosystem: "npm",
          unit: "react-router-dom",
          symbol: "Link",
          evidence: "import-binding",
        },
      );
      assert.equal(
        graph.link("jsx.tsx", "ReactRouterDom.Link.Nested", "references")
          .libraries?.[0]?.symbol,
        undefined,
      );
      assert.deepEqual(
        libraryTarget(
          graph.link("ambient.d.ts", "http.IncomingMessage", "extends"),
        ),
        {
          ecosystem: "node",
          unit: "http",
          symbol: "IncomingMessage",
          evidence: "import-binding",
        },
      );
      assert.equal(
        graph.link("non-ambient.ts", "http.IncomingMessage", "extends")
          .resolution,
        "unresolved",
      );
      assert.equal(call("join").resolution, "unresolved");
      const common = (at) => graph.link("common.cjs", at, "calls");
      assert.equal(
        libraryTarget(common("readFileSync")).symbol,
        "readFileSync",
      );
      assert.equal(libraryTarget(common("combine")).symbol, "join");
      assert.equal(libraryTarget(common("existsSync")).symbol, "existsSync");
      assert.equal(common("basename").resolution, "unresolved");
      const joined = (file) =>
        Object.fromEntries(
          graphStore
            .links(graph.store, { file })
            .filter((l) => l.file === file && l.kind === "calls")
            .map((l) => [l.targetName, l.libraries?.[0]?.symbol]),
        );
      const { "hidden.resolve": hides, ...kept } = joined("kept.cjs");
      assert.equal(hides, undefined);
      assert.deepEqual([...new Set(Object.values(kept))], ["join"]);
      assert.equal(Object.keys(kept).length, 8);
      const given = joined("given.cjs");
      assert.equal(Object.keys(given).length, 13);
      assert.deepEqual([...new Set(Object.values(given))], [undefined]);
      assert.equal(joined("eval.cjs")["spoken.join"], undefined);
      assert.deepEqual(joined("stubbed.cjs"), {
        "fs.readFileSync": undefined,
        "fs.existsSync": "existsSync",
        "os.type": undefined,
        "later.hostname": undefined,
        "net.isIP": undefined,
        "net.isIPv4": "isIPv4",
        "url.isIP": undefined,
        "url.parse": "parse",
      });
    },
  );
});

test("bare packages need positive route evidence and builtin polyfills keep both routes", async () => {
  await project(
    {
      "package.json": '{"dependencies":{"url":"^0.11.4","zod":"^4"}}',
      "pkg/package.json": '{"name":"fixture"}',
      "pkg/tsconfig.json": '{"compilerOptions":{"baseUrl":"src"}}',
      "pkg/src/use.ts": `import * as polyfill from 'url';
        import * as builtin from 'node:url';
        import * as path from 'path';
        import { z } from 'zod';
        import { initialData } from '@site/src/initialData';
        import * as theme from '@theme-original/MDXComponents';
        import { Modal } from 'components/Modal';
        import 'uno.css';
        polyfill.parse('x'); builtin.format('x');
        path.join('x'); z(); initialData(); theme.load(); Modal();`,
      "nested/package.json": '{"workspaces":["pkg"]}',
      "nested/pkg/package.json": '{"name":"nested-pkg"}',
      "nested/pkg/use.ts": `import { z } from 'zod'; z();`,
    },
    async (graph, report) => {
      clean(report);
      const roots = (link) =>
        link.libraries
          .map(({ ecosystem, unit, symbol }) => [ecosystem, unit, symbol])
          .sort();
      const file = "pkg/src/use.ts";
      for (const [kind, text, symbol] of [
        ["imports", "'url'", undefined],
        ["calls", "parse", "parse"],
      ]) {
        const link = graph.link(file, text, kind);
        assert.equal(link.resolution, "resolved");
        assert.deepEqual(roots(link), [
          ["node", "url", symbol],
          ["npm", "url", symbol],
        ]);
      }
      assert.equal(
        libraryTarget(graph.link(file, "format", "calls")).ecosystem,
        "node",
      );
      assert.equal(
        libraryTarget(graph.link(file, "join", "calls")).unit,
        "path",
      );
      assert.equal(libraryTarget(graph.link(file, "z", "calls")).unit, "zod");
      for (const specifier of [
        "@site/src/initialData",
        "@theme-original/MDXComponents",
        "components/Modal",
        "uno.css",
      ])
        assert.equal(
          graph.link(file, "'" + specifier + "'", "imports").resolution,
          "unresolved",
        );
      assert.equal(
        graph.link("nested/pkg/use.ts", "z", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("npm aliases and captured workspace catalogs prove the registry name and exact pin", async () => {
  await project(
    {
      "package.json": '{"packageManager":"pnpm@10.0.0"}',
      "pnpm-workspace.yaml": `packages:
  - 'packages/*'
catalog:
  'default-alias': 'npm:real-default@2.0.1'
catalogs:
  named:
    'scoped-alias': 'npm:@scope/real@3.1.0'
`,
      "packages/pretty-format/package.json": JSON.stringify({
        name: "@sample/pretty-format",
        dependencies: {
          "react-is-18": "npm:react-is@18.3.1",
          "range-alias": "npm:@scope/range@^4",
          "local-name-alias": "npm:@sample/local@3.0.0",
          "git-alias": "github:example/fixture",
          "tar-alias": "https://example.test/archive.tgz",
          "default-alias": "catalog:",
          "scoped-alias": "catalog:named",
          "absent-alias": "catalog:absent",
          "linked-alias": "portal:../local",
        },
      }),
      "packages/local/package.json":
        '{"name":"@sample/local","main":"index.ts"}',
      "packages/local/index.ts": "export function local() {}",
      "bun/package.json": JSON.stringify({
        packageManager: "bun@1.3.11",
        workspaces: {
          packages: ["apps/*"],
          catalog: { effect: "4.0.0-beta.59" },
        },
      }),
      "bun/apps/server/package.json":
        '{"name":"@sample/server","dependencies":{"effect":"catalog:"}}',
      "bun/apps/server/use.ts": "import { run } from 'effect'; run();",
      "packages/pretty-format/use.ts": `import * as ReactIs18 from 'react-is-18';
        import { run as nested } from 'range-alias/sub';
        import { local as installed } from 'local-name-alias';
        import { run as fromGit } from 'git-alias';
        import { run as fromTar } from 'tar-alias';
        import { run as fromDefault } from 'default-alias';
        import { run as fromNamed } from 'scoped-alias';
        import { run as fromAbsent } from 'absent-alias';
        import { local } from 'linked-alias';
        ReactIs18.isElement({}); nested(); fromGit(); fromTar(); installed();
        fromDefault(); fromNamed(); fromAbsent(); local();`,
    },
    async (graph, report) => {
      clean(report);
      const file = "packages/pretty-format/use.ts";
      const call = (name) => graph.link(file, name, "calls");
      assert.deepEqual(
        libraryTarget(graph.link(file, "'react-is-18'", "imports")),
        {
          ecosystem: "npm",
          unit: "react-is",
          evidence: "import-path",
          version: "18.3.1",
          versionSource: "packages/pretty-format/package.json",
        },
      );
      assert.equal(libraryTarget(call("isElement")).symbol, "isElement");
      assert.deepEqual(libraryTarget(call("nested")), {
        ecosystem: "npm",
        unit: "@scope/range",
        symbol: "sub:run",
        evidence: "import-binding",
      });
      assert.deepEqual(libraryTarget(call("installed")), {
        ecosystem: "npm",
        unit: "@sample/local",
        symbol: "local",
        evidence: "import-binding",
        version: "3.0.0",
        versionSource: "packages/pretty-format/package.json",
      });
      assert.deepEqual(
        libraryTarget(graph.link("bun/apps/server/use.ts", "run", "calls")),
        {
          ecosystem: "npm",
          unit: "effect",
          symbol: "run",
          evidence: "import-binding",
          version: "4.0.0-beta.59",
          versionSource: "bun/package.json",
        },
      );
      for (const [name, unit, version] of [
        ["fromDefault", "real-default", "2.0.1"],
        ["fromNamed", "@scope/real", "3.1.0"],
      ]) {
        assert.deepEqual(libraryTarget(call(name)), {
          ecosystem: "npm",
          unit,
          symbol: "run",
          evidence: "import-binding",
          version,
          versionSource: "pnpm-workspace.yaml",
        });
      }
      for (const name of ["fromGit", "fromTar", "fromAbsent"])
        assert.equal(call(name).resolution, "unresolved");
      assert.equal(
        graph.target(call("local")),
        "packages/local/index.ts#local",
      );
    },
  );
});

test("captured declarations prove an inherited package member and preserve project augmentations", async () => {
  await project(
    {
      "package.json":
        '{"dependencies":{"local-types":"file:packages/local-types","external-kit":"^4.0.0"}}',
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          typeRoots: ["./types"],
          types: ["node"],
          paths: {
            "external-kit": ["./vendor/kit/index.d.ts"],
            "our-types": ["./vendor/our/index.d.ts"],
            "app/*": ["./src/*"],
          },
        },
      }),
      "types/node/package.json": '{"name":"@types/node","types":"index.d.ts"}',
      "types/node/index.d.ts": `declare module 'node:fs' { export function readFileSync(path: string): string; }
      declare namespace NodeJS { interface Process { cwd(): string } }
      declare var process: NodeJS.Process;`,
      "vendor/kit/package.json": '{"name":"external-kit","types":"index.d.ts"}',
      "vendor/kit/index.d.ts": `declare class Directory { list(): string[] }
      export declare class Store extends Directory {}
      export declare function open(): Store;`,
      "vendor/kit/ambient.d.ts":
        'declare module "kit-ambient-alias" { export function extra(): void }',
      "vendor/our/package.json": '{"name":"our-types","types":"index.d.ts"}',
      "vendor/our/index.d.ts": "export declare function own(): void;",
      "packages/local-types/package.json":
        '{"name":"@types/local-types","types":"index.d.ts"}',
      "packages/local-types/index.d.ts":
        "export declare function localDeclaration(): void;",
      "src/entry.ts": "export function here() {}",
      "local.d.ts": `interface Window { __pymthegLocal(): void; }
      interface Console { log(local: number): void; }`,
      "main.ts": `import { readFileSync } from 'node:fs';
      import { open } from 'external-kit';
      import { extra } from 'kit-ambient-alias';
      import { own } from 'our-types';
      import { localDeclaration } from 'local-types';
      import { here } from 'app/entry';
      import { missing } from 'app/missing';
      process.cwd(); readFileSync('x'); open().list(); extra(); own(); here(); missing();
      window.__pymthegLocal(); console.log(4); localDeclaration();`,
    },
    async (graph, report) => {
      clean(report);
      const call = (at) => graph.link("main.ts", at, "calls");
      assert.equal(
        graph.target(call("cwd")),
        "types/node/index.d.ts#NodeJS.Process.cwd",
      );
      assert.match(
        graph.target(call("readFileSync")),
        /^types\/node\/index\.d\.ts#.*readFileSync$/,
      );
      assert.deepEqual(libraryTarget(call("open")), {
        ecosystem: "npm",
        unit: "external-kit",
        symbol: "open",
        evidence: "import-binding",
      });
      assert.equal(libraryTarget(call("extra")).unit, "external-kit");
      assert.equal(
        libraryTarget(graph.link("main.ts", "'kit-ambient-alias'", "imports"))
          .unit,
        "external-kit",
      );
      assert.deepEqual(libraryTarget(call("list")), {
        ecosystem: "npm",
        unit: "external-kit",
        symbol: "Directory.prototype.list",
        evidence: "declaring-owner",
      });
      assert.equal(graph.target(call("here")), "src/entry.ts#here");
      assert.equal(graph.target(call("own")), "vendor/our/index.d.ts#own");
      assert.equal(
        graph.target(call("localDeclaration")),
        "packages/local-types/index.d.ts#localDeclaration",
      );
      assert.equal(call("missing").resolution, "unresolved");
      assert.equal(
        graph.target(call("__pymthegLocal")),
        "local.d.ts#Window.__pymthegLocal",
      );
      assert.equal(call("log").resolution, "resolved");
      assert.equal(call("log").libraries[0].symbol, "Console.prototype.log");
    },
  );
});
