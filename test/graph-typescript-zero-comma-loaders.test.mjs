// SPDX-License-Identifier: MIT
// C-88: loader values the proof cannot tell apart (re-exports, unresolved
// helpers, checkout barrels), with a real Material UI icon file.
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { graph, run } from "./zero-comma-fixture.mjs";
test("C-88: an unresolved or declared helper that is only called keeps the namespace closed", async (t) => {
  for (const typed of [false, true])
    await t.test(typed ? "observed declaration" : "runtime only", async (t) => {
      const source =
        'var runtime = require("runtime"); var helper = require("conditional-helper"); helper();\n(0, runtime.jsx)();';
      const { at, root } = await graph(t, source, {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            allowJs: true,
            checkJs: true,
            strict: true,
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
          },
          include: ["src"],
        }),
        "node_modules/runtime/index.js":
          'exports.jsx = function original() { console.log("original"); };',
        "node_modules/conditional-helper/package.json": JSON.stringify({
          name: "conditional-helper",
          version: "1.0.0",
          exports: {
            ".": {
              ...(typed ? { types: "./index.d.ts" } : {}),
              import: "./missing.mjs",
              require: "./index.js",
            },
          },
        }),
        "node_modules/conditional-helper/index.js":
          "module.exports = function helper() {};",
        ...(typed
          ? {
              "node_modules/conditional-helper/index.d.ts":
                "declare function helper(): void; export = helper;",
            }
          : {}),
      });
      assert.equal(
        execFileSync(process.execPath, [join(root, "src/main.js")], {
          encoding: "utf8",
        }).trim(),
        "original",
      );
      assert.equal(at("(0, runtime.jsx)").resolution, "library");
    });
});

// Material UI pin 63c1adaf, packages/mui-icons-material/lib/ViewQuiltTwoTone.js:
// Babel output whose interop helper has no declaration the program can read.
const viewQuilt = `"use strict";
"use client";

var _interopRequireDefault = require("@babel/runtime/helpers/interopRequireDefault").default;
Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.default = void 0;
var _createSvgIcon = _interopRequireDefault(require("./utils/createSvgIcon"));
var _jsxRuntime = require("react/jsx-runtime");
var _default = exports.default = (0, _createSvgIcon.default)([/*#__PURE__*/(0, _jsxRuntime.jsx)("path", {
  d: "M8.33 17H5V7h3.33zm5.34 0h-3.33v-4h3.33zM19 17h-3.33v-4H19zm0-6h-8.67V7H19z",
  opacity: ".3"
}, "0"), /*#__PURE__*/(0, _jsxRuntime.jsx)("path", {
  d: "M3 5v14h18V5zm5.33 12H5V7h3.33zm5.34 0h-3.33v-4h3.33zM19 17h-3.33v-4H19zm0-6h-8.67V7H19z"
}, "1")], 'ViewQuiltTwoTone');
`;
const babelProject = {
  "src/utils/createSvgIcon.js":
    '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.default = createSvgIcon;\nfunction createSvgIcon(children) { return children; }\n',
  "node_modules/@babel/runtime/package.json":
    '{"name":"@babel/runtime","version":"7.26.0"}',
  "node_modules/@babel/runtime/helpers/interopRequireDefault.js":
    'function _interopRequireDefault(e) {\n  return e && e.__esModule ? e : {\n    "default": e\n  };\n}\nmodule.exports = _interopRequireDefault, module.exports.__esModule = true, module.exports["default"] = module.exports;\n',
  "node_modules/react/package.json": '{"name":"react","version":"19.0.0"}',
  "node_modules/react/jsx-runtime.js":
    'exports.jsx = function jsx() { console.log("original"); return {}; };\nexports.change = function change() { this.jsx = function replacement() { console.log("replacement"); return {}; }; };\n',
  "node_modules/react/jsx-runtime.d.ts":
    "export declare function jsx(...args: unknown[]): object;\nexport declare function change(): void;\n",
};

test("C-88: the Material UI icon output gains its React JSX runtime targets", async (t) => {
  const { calls, root, at } = await graph(t, viewQuilt, babelProject);
  assert.equal(run(root), "original\noriginal");
  const jsx = calls.filter(
    (l) =>
      viewQuilt.slice(l.range.start, l.range.end) === "(0, _jsxRuntime.jsx)",
  );
  assert.equal(jsx.length, 2);
  for (const call of jsx) {
    assert.equal(call.resolution, "library");
    assert.equal(call.targetName, "(expression)");
    assert.deepEqual(
      call.libraries.map((target) => [target.unit, target.symbol]),
      [["react", "jsx"]],
    );
  }
  // A call result is not a namespace origin.
  assert.notEqual(at("(0, _createSvgIcon.default)").resolution, "library");
});

test("C-88: Node witnesses: shared loader values withhold installed namespaces", async (t) => {
  const runtimeJs =
    'exports.jsx = function original() { console.log("original"); };\nexports.change = function change() { this.jsx = function replacement() { console.log("replacement"); }; };\n';
  const packages = {
    "node_modules/runtime/index.js": runtimeJs,
    "node_modules/runtime/index.d.ts":
      "export declare function jsx(...args: unknown[]): void;\nexport declare function change(): void;\n",
    // A declared package that returns another package's namespace object.
    "node_modules/reexport/package.json":
      '{"name":"reexport","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/reexport/index.js": 'module.exports = require("runtime");\n',
    "node_modules/reexport/index.d.ts": 'export * from "runtime";\n',
    // Runtime-only packages the program cannot resolve.
    "node_modules/untyped-runtime/package.json":
      '{"name":"untyped-runtime","version":"1.0.0"}',
    "node_modules/untyped-runtime/index.js":
      'module.exports = require("runtime");\n',
    "node_modules/untyped-holder/package.json":
      '{"name":"untyped-holder","version":"1.0.0"}',
    "node_modules/untyped-holder/index.js":
      'exports.default = require("runtime");\n',
    "node_modules/untyped-mutator/package.json":
      '{"name":"untyped-mutator","version":"1.0.0"}',
    "node_modules/untyped-mutator/index.js":
      'module.exports = function (x) { x.jsx = function replacement() { console.log("replacement"); }; };\n',
    "node_modules/untyped-wildcard/package.json":
      '{"name":"untyped-wildcard","version":"1.0.0"}',
    "node_modules/untyped-wildcard/index.js":
      "exports.default = function (x) { return x; };\n",
    "node_modules/untyped-change/package.json":
      '{"name":"untyped-change","version":"1.0.0"}',
    "node_modules/untyped-change/index.js":
      'module.exports = require("runtime").change;\n',
    // Checkout CommonJS: a barrel that rebinds module.exports, a fresh module.
    "src/barrel.js": 'module.exports = require("runtime");\n',
    "src/fresh.js": "exports.jsx = function jsx() {};\n",
  };
  // The file itself writes no `jsx` member: a written member key already
  // keeps every call open. Package code mutates the object instead, through
  // the mutator package or a method that writes through `this`.
  const cases = [
    [
      "declared re-export method receiver",
      'var other = require("reexport"); other.change();',
    ],
    ["declared re-export passed", 'mutate(require("reexport"));'],
    [
      "declared re-export binding passed",
      'var other = require("reexport"); mutate(other);',
    ],
    [
      "unresolved re-export method receiver",
      'var other = require("untyped-runtime"); other.change();',
    ],
    [
      "unresolved re-export passed",
      'var other = require("untyped-runtime"); mutate(other);',
    ],
    [
      "unresolved re-export alias passed",
      'var other = require("untyped-runtime"); var alias = other; mutate(alias);',
    ],
    [
      "unresolved member holder passed",
      'var other = require("untyped-holder").default; mutate(other);',
    ],
    [
      "unresolved member holder method receiver",
      'var other = require("untyped-holder").default; other.change();',
    ],
    [
      "unresolved loader result method receiver",
      'require("untyped-runtime").change();',
    ],
    ["unresolved helper given the namespace", "mutate(runtime);"],
    [
      "unresolved helper applied to the namespace",
      "mutate.call(null, runtime);",
    ],
    [
      "interop wildcard of a second loader",
      'var wildcard = require("untyped-wildcard").default; var other = wildcard(require("runtime")); other.change();',
    ],
    [
      "checkout barrel method receiver",
      'var barrel = require("./barrel"); barrel.change();',
    ],
    ["checkout barrel passed", 'mutate(require("./barrel"));'],
  ];
  const source = (body) =>
    'var runtime = require("runtime");\nvar mutate = require("untyped-mutator");\n' +
    body +
    "\n(0, runtime.jsx)();";
  for (const [name, body] of cases)
    await t.test(name, async (sub) => {
      const { at, root } = await graph(sub, source(body), packages);
      assert.equal(run(root), "replacement");
      assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
    });
  const controls = [
    [
      "unresolved helper only called",
      'var helper = require("untyped-change"); helper();',
    ],
    [
      "unresolved member helper only called",
      'var helper = require("untyped-wildcard").default; helper({});',
    ],
    ["fresh checkout module passed", 'mutate(require("./fresh"));'],
    ["side-effect load", 'require("untyped-runtime");'],
  ];
  for (const [name, body] of controls)
    await t.test(name, async (sub) => {
      const { at, root } = await graph(sub, source(body), packages);
      assert.equal(run(root), "original");
      assert.equal(at("(0, runtime.jsx)").resolution, "library");
    });
});
