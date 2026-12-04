// SPDX-License-Identifier: MIT
// Recovery of TypeScript compiler test transcripts: where a section
// boundary is proved (compiler-baseline-sections.ts, -css.ts) and how
// recovered JavaScript reads require/module/exports. Lookup ownership
// across sections is in graph-typescript-compiler-baseline-scope.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverCompilerBaseline } from "../dist/graph/languages/typescript/compiler-baseline.js";
import { cssEndsOpen } from "../dist/graph/languages/typescript/compiler-baseline-css.js";
import {
  heading,
  indexLinks,
  lines,
  linksOn,
  workspace,
} from "./compiler-baseline-fixtures.mjs";

// ----- section boundaries -----

const hiddenInJson = (open) =>
  heading(
    "//// [tsconfig.json]",
    `{ ${open}`,
    "//// [fake.ts]",
    "function imagined() {}",
    "imagined(); // fictitious",
    "//// [other.json]",
    "*/ }",
    "//// [real.ts]",
    "function real() {}",
    "real(); // real-call",
  );

test("a delimiter inside a JSON block comment establishes no section", () => {
  assert.equal(
    recoverCompilerBaseline("case.js", hiddenInJson("/*")),
    undefined,
  );
  // Control: the same transcript with the comment closed is recovered.
  const text = hiddenInJson("/* closed */");
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// real-call"), [
    ["calls", "real", "definite"],
  ]);
});

test("a filename directive inside a JSON block comment establishes no section", () => {
  const text = (open) =>
    lines(
      "// @filename: tsconfig.json",
      `{ ${open}`,
      "// @filename: fake.ts",
      "function imagined() {}",
      "imagined();",
      "// @filename: other.json",
      "*/ }",
    );
  assert.equal(recoverCompilerBaseline("case.ts", text("/*")), undefined);
  assert.ok(recoverCompilerBaseline("case.ts", text("/* closed */")));
});

test("a delimiter inside a JSON string continued over a line establishes no section", () => {
  const text = heading(
    "//// [tsconfig.json]",
    '{ "a": "line \\',
    "//// [fake.ts]",
    "function imagined() {}",
    "imagined();",
  );
  assert.equal(recoverCompilerBaseline("case.js", text), undefined);
});

test("a delimiter inside a source string continued over a line establishes no section", () => {
  const text = heading(
    "//// [first.ts]",
    'let s = "line \\',
    "//// [fake.ts]",
    "function imagined() {}",
    "imagined(); // fictitious",
    "//// [real.ts]",
    "function real() {}",
    "real();",
  );
  assert.equal(recoverCompilerBaseline("case.js", text), undefined);
});

const hiddenInCss = (open) =>
  workspace(
    "//// [/fixture/main.css] *new* ",
    `body { color: red; } ${open}`,
    "//// [/fixture/fake.ts] *new* ",
    "function imagined() {}",
    "imagined(); // fictitious",
    "//// [/fixture/end.css] *new* ",
    "*/",
    "//// [/fixture/main.ts] *new* ",
    "function main() {}",
    "main(); // real-call",
  );

test("a workspace delimiter inside a CSS comment establishes no section", () => {
  assert.equal(
    recoverCompilerBaseline("case.js", hiddenInCss("/*")),
    undefined,
  );
  const text = hiddenInCss("/* closed */");
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// real-call"), [
    ["calls", "main", "definite"],
  ]);
  assert.deepEqual(linksOn(recovered, text, "// fictitious"), [
    ["calls", "imagined", "definite"],
  ]);
});

test("a workspace delimiter inside a continued CSS string establishes no section", () => {
  assert.equal(
    recoverCompilerBaseline("case.js", hiddenInCss('a::after { content: "\\')),
    undefined,
  );
  // A string without a continuation ends at its line.
  assert.ok(
    recoverCompilerBaseline("case.js", hiddenInCss('a::after { content: "')),
  );
});

test("an escaped quote outside a CSS string leaves the next comment open", async () => {
  // `\"` outside a string is an escaped quote, so `/*` opens a comment
  // that hides the next delimiter.
  const hidden = hiddenInCss('.a\\"/*');
  const links = await indexLinks({ "command.js": hidden });
  assert.deepEqual(
    links.filter((link) => link.text === "imagined"),
    [],
  );
  // Control: the same selector with its comment closed is recovered.
  const closed = await indexLinks({
    "command.js": hiddenInCss('.a\\"/* closed */'),
  });
  assert.deepEqual(
    closed
      .filter((link) => link.kind === "calls")
      .map((link) => [link.text, link.resolution])
      .sort(),
    [
      ["imagined", "resolved"],
      ["main", "resolved"],
    ],
  );
});

test("CSS entries end open only inside a comment, string or url", () => {
  for (const [css, open] of [
    ["a { color: red; }\n", false],
    ["/* note */ a {}\n", false],
    ["a {} /* open\n", true],
    ['a::after { content: "text" }\n', false],
    ['a::after { content: "unterminated\n', false],
    ['a::after { content: "continued \\\n', true],
    ['a::after { content: "continued \\\r\n', true],
    ['.a\\"/* escaped quote\n', true],
    ['.a\\"/* escaped quote */\n', false],
    ["\\/* escaped slash\n", false],
    ["a { b: url(x.png) }\n", false],
    ["a { b: url(/*not-a-comment) }\n", false],
    ['a { b: url( "x.png" ) }\n', false],
    ["a { b: url(x\n", true],
    ['a { b: url(x"y /* \n', true],
    ['a { b: URL(x"y) }\n', false],
    ["a { b: \\75 rl(x\n", true],
    ["a { b: my-url(x\n", false],
    // Maximal munch: a CDO or CDC token ends where `url(` begins.
    ["<!--url(foo\n", true],
    ["<!--url(foo)\n", false],
    ["-->url(foo\n", true],
    ["--url(foo\n", false],
    ["@--url(foo\n", false],
    ["#url(foo\n", false],
    ["1url(foo\n", false],
    ["+url(foo\n", true],
    ["u\\rl(foo\n", true],
    ["\\55 RL(foo\n", true],
  ])
    assert.equal(cssEndsOpen(css), open, JSON.stringify(css));
});

test("a url after a CDO token hides the next workspace delimiter", async () => {
  const fictitious = (links) =>
    links.filter((link) => link.text === "imagined");
  assert.deepEqual(
    fictitious(await indexLinks({ "command.js": hiddenInCss("<!--url(foo") })),
    [],
  );
  // Control: the url closes before the delimiter.
  assert.deepEqual(
    fictitious(
      await indexLinks({ "command.js": hiddenInCss("<!--url(foo)") }),
    ).map((link) => link.resolution),
    ["resolved"],
  );
});

test("a delimiter inside open JSX text establishes no section", async () => {
  const transcript = (element) =>
    heading(
      "//// [a.tsx]",
      element,
      "//// [fake.ts]",
      "function imagined() {}; imagined();",
      "//// [b.tsx]",
      "</div>;",
      "//// [c.ts]",
      "export {};",
      "let typed = <number>1;",
    );
  const fictitious = async (element) =>
    (await indexLinks({ "case.js": transcript(element) }))
      .filter((link) => link.kind === "calls" && link.text === "imagined")
      .map((link) => link.resolution);
  assert.deepEqual(await fictitious("const x = <div>"), []);
  // Control: the element closes in its own section.
  assert.deepEqual(await fictitious("const x = <div></div>;"), ["resolved"]);
});

test("an entry of an unread format proves no following workspace boundary", () => {
  const entries = (vue) =>
    vue === "first"
      ? [
          "//// [/fixture/App.vue] *new* ",
          "<template><div/></template>",
          "//// [/fixture/main.ts] *new* ",
          "function main() {}",
          "main();",
        ]
      : [
          "//// [/fixture/main.ts] *new* ",
          "function main() {}",
          "main();",
          "//// [/fixture/App.vue] *new* ",
          "<template><div/></template>",
        ];
  assert.equal(
    recoverCompilerBaseline("case.js", workspace(...entries("first"))),
    undefined,
  );
  // Control: nothing follows the last entry, so nothing rests on its format.
  assert.ok(recoverCompilerBaseline("case.js", workspace(...entries("last"))));
});

test("a workspace symlink entry with content establishes no section", () => {
  const text = (content) =>
    workspace(
      "//// [/fixture/main.ts] *new* ",
      "function main() {}",
      "main();",
      "//// [/fixture/alias.ts] -> /fixture/main.ts *new*",
      content,
      "//// [/fixture/other.ts] *new* ",
      "main();",
    );
  assert.equal(recoverCompilerBaseline("case.js", text("main();")), undefined);
  assert.ok(recoverCompilerBaseline("case.js", text("")));
});

// ----- require, module and exports in recovered JavaScript -----

const commonJs = lines(
  "const dep = require('./dep'); // real-require",
  "function load(require) { return require('./dep'); } // shadowed-require",
  "function wrap(module) { module.exports = load; } // shadowed-module",
  "function fill(exports) { exports.value = 1; } // shadowed-exports",
  "load(); wrap(); fill(); // calls",
);

test("recovered JavaScript reads shadowed require, module and exports as ordinary JavaScript does", async () => {
  const text = heading("//// [case.js]", commonJs, "//// [case.d.ts]", "");
  const recovered = recoverCompilerBaseline("transcript.js", text);
  assert.ok(recovered);
  const ordinary = await indexLinks({ "ordinary.js": commonJs, "dep.js": "" });
  for (const marker of [
    "// real-require",
    "// shadowed-require",
    "// shadowed-module",
    "// shadowed-exports",
  ]) {
    const kinds = (links) => links.map(([kind, name]) => [kind, name]).sort();
    const start = commonJs.indexOf(marker);
    const lineStart = commonJs.lastIndexOf("\n", start) + 1;
    const expected = ordinary
      .filter(
        (link) =>
          link.file === "ordinary.js" &&
          link.kind !== "contains" &&
          link.range.start >= lineStart &&
          link.range.end <= start,
      )
      .map((link) => [link.kind, link.text]);
    assert.deepEqual(
      kinds(linksOn(recovered, text, marker)),
      kinds(expected),
      marker,
    );
  }
  // Recovered names are the source's own, never the compiler's fresh ones.
  for (const link of recovered.links.filter((link) => link.kind === "calls"))
    assert.equal(link.targetName, text.slice(link.range.start, link.range.end));
});

test("an escaped require in recovered JavaScript fails its section", () => {
  const text = heading(
    "//// [case.js]",
    "function load(\\u0072equire) { return require('./dep'); }",
    "//// [other.js]",
    "function other() {}",
    "other(); // other-call",
  );
  const recovered = recoverCompilerBaseline("transcript.js", text);
  assert.equal(recovered.status, "partial");
  assert.match(recovered.diagnostics[0].message, /^case\.js: .*escape/);
  assert.equal(
    recovered.links.filter((link) =>
      text.slice(link.range.start).startsWith("require"),
    ).length,
    0,
  );
  assert.deepEqual(linksOn(recovered, text, "// other-call"), [
    ["calls", "other", "definite"],
  ]);
});
