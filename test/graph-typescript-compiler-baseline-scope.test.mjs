// SPDX-License-Identifier: MIT
// Lookup ownership across the sections of a recovered compiler test
// transcript (compiler-baseline-scope.ts): an answer stands only when no
// other section can declare the looked-up name in a merged scope the lookup
// searches before its target, nor merge with the target.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverCompilerBaseline } from "../dist/graph/languages/typescript/compiler-baseline.js";
import { heading, indexLinks, linksOn } from "./compiler-baseline-fixtures.mjs";

// Each row gives the section holding a reference marked `// ref`, another
// input section, the reference's text, and whether recovery may answer it.
// Ordinary analysis of the same two files must agree with every definite
// recovered answer: recovery may withhold an answer, never invent one.
const sharedVar = "var shared = () => 1;\nshared(); // ref";
const reopenedN = "declare namespace N { function g(): void; }";
const namespaceReference =
  "export {};\nfunction g() {}\ndeclare global { namespace N { type R = typeof g; } } // ref";
for (const [name, [[file, text], [other, otherText]], reference, definite] of [
  // Global scopes and declarations merged across script sections.
  [
    "an interface another script reopens",
    [
      ["a.ts", "interface I { b: number }\nlet i: I; // ref"],
      ["b.ts", "interface I { a: number }"],
    ],
    "I",
    false,
  ],
  [
    "an interface no other input declares",
    [
      ["a.ts", "interface I { a: number }\nlet i: I; // ref"],
      ["a.d.ts", "interface J { b: number }"],
    ],
    "I",
    true,
  ],
  [
    "an interface merged with a declaration file of the same stem",
    [
      ["a.ts", "interface I { a: number }\nlet i: I; // ref"],
      ["a.d.ts", "interface I { b: number }"],
    ],
    "I",
    false,
  ],
  [
    "a global augmentation in a module section",
    [
      ["a.ts", "function g() {}\ng(); // ref"],
      ["b.ts", "export {};\ndeclare global { function g(): void; }"],
    ],
    "g",
    false,
  ],
  [
    "a name the compiler saw renamed",
    [
      ["b.js", "function exports() {}\nexports(); // ref"],
      ["a.ts", "function exports() {}"],
    ],
    "exports",
    false,
  ],
  // Where a declaration lives: var and functions hoist, let stays in its block.
  [
    "a var in a block",
    [
      ["a.ts", sharedVar],
      ["b.ts", "if (true) { var shared = () => 2; }"],
    ],
    "shared",
    false,
  ],
  [
    "a var loop counter",
    [
      ["a.ts", sharedVar],
      ["b.ts", "for (var shared = 0; shared < 1; shared++) {}"],
    ],
    "shared",
    false,
  ],
  [
    "a var loop key",
    [
      ["a.ts", sharedVar],
      ["b.ts", "for (var shared in {}) {}"],
    ],
    "shared",
    false,
  ],
  [
    "a destructured var in a block",
    [
      ["a.ts", sharedVar],
      ["b.ts", "{ var { shared } = { shared: () => 2 }; }"],
    ],
    "shared",
    false,
  ],
  [
    "a let in a block",
    [
      ["a.ts", sharedVar],
      ["b.ts", "if (true) { let shared = () => 2; }"],
    ],
    "shared",
    true,
  ],
  [
    "a var in a nested function",
    [
      ["a.ts", sharedVar],
      ["b.ts", "function outer() { var shared = () => 2; }"],
    ],
    "shared",
    true,
  ],
  // Merged scopes the lookup searches before its target.
  [
    "a reopened global namespace around a module-local target",
    [
      ["a.ts", namespaceReference],
      ["b.ts", reopenedN],
    ],
    "g",
    false,
  ],
  [
    "a global namespace another section does not reopen",
    [
      ["a.ts", namespaceReference],
      ["b.ts", "declare namespace M { function g(): void; }"],
    ],
    "g",
    true,
  ],
  [
    "a module-local namespace sharing a global namespace's name",
    [
      [
        "a.ts",
        "export {};\nfunction g() {}\nnamespace N { type R = typeof g; } // ref",
      ],
      ["b.ts", reopenedN],
    ],
    "g",
    true,
  ],
  [
    "a reopened script namespace around a global target",
    [
      ["a.ts", "function g() {}\nnamespace N { g(); } // ref"],
      ["b.ts", "namespace N { export function g() {} }"],
    ],
    "g",
    false,
  ],
  [
    "a reopened script namespace named module",
    [
      [
        "a.ts",
        "function g() {}\nnamespace module { export type R = typeof g; } // ref",
      ],
      ["b.ts", "declare namespace module { function g(): void; }"],
    ],
    "g",
    false,
  ],
  [
    "a function's own declaration in a reopened namespace",
    [
      [
        "a.ts",
        "namespace N { export function f() { function g() {} g(); } } // ref",
      ],
      ["b.ts", reopenedN],
    ],
    "g",
    true,
  ],
  [
    "a block's own declaration in a reopened namespace",
    [
      ["a.ts", "namespace N { { let g = () => 1; g(); } } // ref"],
      ["b.ts", reopenedN],
    ],
    "g",
    true,
  ],
  [
    "a reopened enum around a script target",
    [
      ["a.ts", "function g() { return 1; }\nenum E { A = g() } // ref"],
      ["b.ts", "enum E { g = 2 }"],
    ],
    "g",
    false,
  ],
])
  test(`lookup ownership: ${name}`, async () => {
    const transcript = heading(
      `//// [${file}]`,
      text,
      `//// [${other}]`,
      otherText,
      "//// [c.ts]",
      "export {};",
      "let typed = <number>1;",
    );
    const referenced = (links, path) =>
      links.filter(
        (link) =>
          link.file === path &&
          link.kind !== "contains" &&
          link.text === reference &&
          link.line.includes("// ref"),
      );
    const [recovered] = referenced(
      await indexLinks({ "case.js": transcript }),
      "case.js",
    );
    assert.ok(recovered);
    assert.equal(recovered.resolution === "resolved", definite);
    if (!definite) return;
    const [ordinary] = referenced(
      await indexLinks({ [file]: text, [other]: otherText }),
      file,
    );
    assert.equal(ordinary.resolution, "resolved");
    // The recovered target is in the same file's section as the ordinary one.
    assert.ok(recovered.target.includes(`#[${file} #1].`), recovered.target);
    assert.ok(ordinary.target.startsWith(`${file}#`), ordinary.target);
  });

test("module-local answers survive and repeated script globals are withheld", () => {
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
  ])
    assert.deepEqual(
      linksOn(recovered, text, marker),
      [["calls", name, "definite"]],
      marker,
    );
  for (const marker of ["// script-input", "// emitted-output"])
    assert.deepEqual(
      linksOn(recovered, text, marker),
      [["calls", "h", "compiler-baseline-shared-scope"]],
      marker,
    );
});

test("a JavaScript input with the same basename may share a TypeScript global", async () => {
  const javascript = "var shared = () => 2;";
  const forcedTypeScript = "export {};\nlet typed = <number>1;";
  const ordinary = await indexLinks({
    "src/a.ts": sharedVar,
    "other/a.js": javascript,
    "force.ts": forcedTypeScript,
    "tsconfig.json": JSON.stringify({
      compilerOptions: { allowJs: true, noEmit: true },
      files: ["src/a.ts", "other/a.js", "force.ts"],
    }),
  });
  const transcript = heading(
    "//// [a.ts]",
    sharedVar,
    "//// [a.js]",
    javascript,
    "//// [force.ts]",
    forcedTypeScript,
    "",
    "//// [force.js]",
    "let typed = 1;",
    "export {};",
  );
  const site = (links) => {
    const calls = links.filter(
      (link) => link.kind === "calls" && link.line.includes("// ref"),
    );
    assert.equal(calls.length, 1);
    return calls[0];
  };
  assert.equal(site(ordinary).resolution, "ambiguous");
  const recovered = site(await indexLinks({ "case.js": transcript }));
  assert.equal(recovered.resolution, "unresolved");
  assert.equal(recovered.data.reason, "compiler-baseline-shared-scope");
});
