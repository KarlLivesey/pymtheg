// SPDX-License-Identifier: MIT
// Recovery of TypeScript compiler test transcripts (compiler-baseline.ts):
// where a section boundary is proved, how recovered JavaScript reads
// require/module/exports, and which answers sections sharing one global
// scope withhold.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { recoverCompilerBaseline } from "../dist/graph/languages/typescript/compiler-baseline.js";
import { cssEndsOpen } from "../dist/graph/languages/typescript/compiler-baseline-css.js";

const lines = (...rows) => rows.join("\n");
const heading = (...rows) =>
  lines("//// [tests/cases/compiler/case.ts] ////", "", ...rows);
const workspace = (...rows) =>
  lines(
    "currentDirectory::/fixture",
    "useCaseSensitiveFileNames::true",
    "Input::",
    ...rows,
    "",
    "tsc",
    "ExitStatus:: Success",
    "Output::",
  );

/** Each recovered link on the line holding `marker`: [kind, text, outcome]. */
function linksOn(result, text, marker) {
  const start = text.indexOf(marker);
  const lineStart = text.lastIndexOf("\n", start) + 1;
  const lineEnd = text.indexOf("\n", start);
  return result.links
    .filter(
      (link) =>
        link.kind !== "contains" &&
        link.range.start >= lineStart &&
        link.range.end <= (lineEnd < 0 ? text.length : lineEnd),
    )
    .map((link) => [
      link.kind,
      text.slice(link.range.start, link.range.end),
      link.data?.targets?.length === 1 ? "definite" : link.data?.reason,
    ]);
}

/** The stored links of an ordinary index, with their source text. */
async function indexLinks(files) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-baseline-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "base");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await indexProject(root, new LanguageRegistry([typescript]), store);
    const texts = new Map(store.files().map((file) => [file.path, file]));
    return store.links().map((link) => ({
      ...link,
      status: texts.get(link.file).result?.status,
      text: texts.get(link.file).text.slice(link.range.start, link.range.end),
    }));
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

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
  ])
    assert.equal(cssEndsOpen(css), open, JSON.stringify(css));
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

// ----- sections that share one global scope -----

test("an interface merged across script sections withholds the local answer", () => {
  const text = heading(
    "//// [a.ts]",
    "interface I { a: number }",
    "//// [b.ts]",
    "interface I { b: number }",
    "let i: I; // merged-reference",
  );
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// merged-reference"), [
    ["references", "I", "compiler-baseline-shared-scope"],
  ]);
});

test("a namespace merged across script sections withholds a lexical answer", () => {
  const text = heading(
    "//// [a.ts]",
    "namespace N { export function g() {} }",
    "//// [b.ts]",
    "function g() {}",
    "namespace N { g(); } // merged-call",
    "function local() { function g() {} g(); } // local-call",
  );
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// merged-call"), [
    ["calls", "g", "compiler-baseline-shared-scope"],
  ]);
  // A function's own declarations cannot merge with another section's.
  assert.deepEqual(linksOn(recovered, text, "// local-call"), [
    ["calls", "g", "definite"],
  ]);
});

test("a global augmentation in a module section withholds a script's answer", () => {
  const text = heading(
    "//// [a.ts]",
    "export {};",
    "declare global { function g(): void; }",
    "//// [b.ts]",
    "function g() {}",
    "g(); // augmented-call",
  );
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// augmented-call"), [
    ["calls", "g", "compiler-baseline-shared-scope"],
  ]);
});

test("a name renamed for the compiler still merges under its own spelling", () => {
  // Only the JavaScript section reaches the compiler with `exports` renamed.
  const text = heading(
    "//// [a.ts]",
    "function exports() {}",
    "//// [b.js]",
    "function exports() {}",
    "exports(); // renamed-call",
  );
  const recovered = recoverCompilerBaseline("case.js", text);
  assert.deepEqual(linksOn(recovered, text, "// renamed-call"), [
    ["calls", "exports", "compiler-baseline-shared-scope"],
  ]);
});

test("module sections and emitted output keep their own answers", () => {
  const text = heading(
    "//// [a.ts]",
    "export function g() {}",
    "g(); // module-a",
    "//// [b.ts]",
    "export function g() {}",
    "g(); // module-b",
    "//// [c.ts]",
    "function h() {}",
    "h(); // script-input",
    "//// [c.js]",
    "function h() {}",
    "h(); // emitted-output",
    "//// [c.d.ts]",
    "declare function h(): void;",
  );
  const recovered = recoverCompilerBaseline("case.js", text);
  for (const [marker, name] of [
    ["// module-a", "g"],
    ["// module-b", "g"],
    ["// script-input", "h"],
    ["// emitted-output", "h"],
  ])
    assert.deepEqual(
      linksOn(recovered, text, marker),
      [["calls", name, "definite"]],
      marker,
    );
});

// A `var` belongs to its function or script scope, wherever it is written;
// `let`, `const` and `class` belong to their block. Ordinary analysis of the
// same two scripts is the oracle: recovery may withhold an answer it gives,
// never give one it withholds.
for (const [name, declaration, definite] of [
  ["a var in a block", "if (true) { var shared = () => 2; }", false],
  [
    "a var loop counter",
    "for (var shared = 0; shared < 1; shared++) {}",
    false,
  ],
  ["a var loop key", "for (var shared in {}) {}", false],
  [
    "a destructured var in a block",
    "{ var { shared } = { shared: () => 2 }; }",
    false,
  ],
  ["a let in a block", "if (true) { let shared = () => 2; }", true],
  [
    "a var in a nested function",
    "function outer() { var shared = () => 2; }",
    true,
  ],
])
  test(`a call beside ${name} in another script section`, async () => {
    const other = lines("var shared = () => 1;", "shared(); // shared-call");
    const transcript = heading(
      "//// [a.ts]",
      declaration,
      "//// [b.ts]",
      other,
      "//// [c.ts]",
      "export {};",
      "let typed = <number>1;",
    );
    const call = (links, file) =>
      links.filter(
        (link) =>
          link.file === file && link.kind === "calls" && link.text === "shared",
      );
    const recovered = call(
      await indexLinks({ "case.js": transcript }),
      "case.js",
    );
    const ordinary = call(
      await indexLinks({ "a.ts": declaration, "b.ts": other }),
      "b.ts",
    );
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].resolution === "resolved", definite);
    if (definite) assert.equal(ordinary[0].resolution, "resolved");
  });
