// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";

const manifest = (edition = "2024") =>
  `[package]\nname = "example"\nedition = "${edition}"\nversion = "0.1.0"\n`;
const paired = `#![cfg_attr(lint_mode, feature(register_tool))]
#![cfg_attr(lint_mode, register_tool(example_lint))]`;
const body = "mod helpers; pub use helpers::Helper;";
const helpers = "pub struct Helper;";
const write = async (root, file, text) => {
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text + "\n");
};

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-registration-"));
  const store = new SqliteGraphStore(":memory:", "registration");
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  for (const [file, text] of Object.entries(files))
    await write(root, file, text);
  const registry = new LanguageRegistry([rust]);
  const index = async () => {
    const report = await indexProject(root, registry, store);
    assert.deepEqual(
      [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
      [],
    );
    return report;
  };
  await index();
  return { store, index, root };
}

function attributes(store, file, key = "file") {
  const symbol = store
    .findSymbols()
    .find((s) => s.file === file && s.key === key);
  assert.ok(symbol, file);
  return symbol.data?.opaqueAttributes ?? [];
}

test("paired registration is bound to a verified crate, survives warm reuse and is rechecked on edit", async (t) => {
  const file = "src/lib.rs";
  const { store, index, root } = await fixture(t, {
    "Cargo.toml": manifest(),
    [file]: paired + "\n" + body,
    "src/helpers.rs": helpers,
  });
  const links = () => store.links();
  const imported = () =>
    links().find((link) => link.targetName === "helpers::Helper");
  assert.deepEqual(attributes(store, file), []);
  assert.deepEqual(attributes(store, "src/helpers.rs"), []);
  assert.equal(imported()?.resolution, "resolved");
  const coldLinks = links();
  const warm = await index();
  assert.equal(warm.unchanged, 2);
  assert.deepEqual(links(), coldLinks);

  await write(
    root,
    file,
    paired.replace(
      "cfg_attr(lint_mode, register_tool",
      "cfg_attr(different_mode, register_tool",
    ) +
      "\n" +
      body,
  );
  await index();
  assert.deepEqual(attributes(store, file), ["register_tool"]);
  assert.deepEqual(attributes(store, "src/helpers.rs"), ["register_tool"]);
  assert.equal(imported()?.resolution, "unresolved");

  await write(root, file, "// leading comment\n" + paired + "\n" + body);
  await index();
  assert.deepEqual(attributes(store, file), []);
  assert.deepEqual(attributes(store, "src/helpers.rs"), []);
  assert.equal(imported()?.resolution, "resolved");
});

test("paired registration accepts an ordinary binary and a written custom library target", async (t) => {
  const pair = `#![cfg_attr( all(unix, feature = "lint") , feature( register_tool ) )]
#![cfg_attr(all(unix,feature="lint"),register_tool(other_lint))]`;
  for (const [file, cargo] of [
    ["src/main.rs", manifest()],
    ["lib/entry.rs", manifest() + '[lib]\npath = "lib/entry.rs"\n'],
  ]) {
    const { store } = await fixture(t, {
      "Cargo.toml": cargo,
      [file]: pair + "\nfn main() {}",
    });
    assert.deepEqual(attributes(store, file), []);
  }
});

test("the paired rule keeps unmatched, malformed and competing registration origins opaque", async (t) => {
  for (const [name, text, opaque] of [
    [
      "different guard",
      paired.replace(
        "cfg_attr(lint_mode, register_tool",
        "cfg_attr(other, register_tool",
      ),
      "register_tool",
    ],
    ["missing feature", paired.split("\n")[1], "register_tool"],
    [
      "qualified registration",
      paired.replace(
        "register_tool(example_lint)",
        "attrs::register_tool(example_lint)",
      ),
      "attrs::register_tool",
    ],
    [
      "malformed argument",
      paired.replace("(example_lint)", "(123)"),
      "register_tool",
    ],
    [
      "many arguments",
      paired.replace("(example_lint)", "(a, b)"),
      "register_tool",
    ],
    [
      "path argument",
      paired.replace("(example_lint)", "(tools::lint)"),
      "register_tool",
    ],
    [
      "qualified feature",
      paired.replace("feature(register_tool)", "attrs::feature(register_tool)"),
      "register_tool",
    ],
    [
      "named competitor",
      paired + "\nuse outside::foreign as register_tool;",
      "register_tool",
    ],
    [
      "competing feature",
      paired + "\nuse outside::foreign as feature;",
      "register_tool",
    ],
    [
      "macro-use competitor",
      paired + "\n#[macro_use] extern crate outside;",
      "register_tool",
    ],
  ]) {
    const { store } = await fixture(t, {
      "Cargo.toml": manifest(),
      "src/lib.rs": text + "\npub struct Item;",
    });
    assert.ok(attributes(store, "src/lib.rs").includes(opaque), name);
  }
});

test("the registration proof validates cfg token shape before comparing the guards", async (t) => {
  const file = "src/lib.rs";
  for (const [name, left, right, eligible, tool = "example_lint"] of [
    ["review", "lint_mode junk", "lint_mode junk", false],
    ["one malformed", "lint_modejunk", "lint_mode junk", false],
    ["nested adjacent", "all(lint_mode junk)", "all(lint_mode junk)", false],
    [
      "comment adjacency",
      "lint_mode /* trivia */ junk",
      "lint_modejunk",
      false,
    ],
    ["adjacent list name", "a ll(lint_mode)", "all(lint_mode)", false],
    ["adjacent key", 'all(feat ure = "lint")', 'all(feature = "lint")', false],
    ["adjacent value", 'feature = "lint" "extra"', 'feature = "lint"', false],
    ["separator", "all(lint_mode,,other)", "all(lint_mode,,other)", false],
    ["delimiter", "all[lint_mode]", "all[lint_mode]", false],
    ["not arity", "not(lint_mode,other)", "not(lint_mode,other)", false],
    ["doc comment", "lint_mode /** doc */", "lint_mode", false],
    ["byte string", 'feature = b"lint"', 'feature = b"lint"', false],
    ["raw byte string", 'feature = br"lint"', 'feature = br"lint"', false],
    [
      "invalid escape",
      String.raw`feature = "\q"`,
      String.raw`feature = "\q"`,
      false,
    ],
    [
      "invalid unicode",
      String.raw`feature = "\u{110000}"`,
      String.raw`feature = "\u{110000}"`,
      false,
    ],
    ["literal mismatch", 'feature = "a b"', 'feature = "ab"', false],
    ["strict keyword flag", "dyn", "dyn", false],
    ["reserved keyword key", 'yield = "lint"', 'yield = "lint"', false],
    ["edition keyword guard", "all(gen)", "all(gen)", false],
    ["strict keyword tool", "lint_mode", "lint_mode", false, "move"],
    ["reserved keyword tool", "lint_mode", "lint_mode", false, "virtual"],
    ["weak keyword flag", "union", "union", true],
    ["weak keyword key", 'safe = "lint"', 'safe = "lint"', true],
    ["weak keyword tool", "lint_mode", "lint_mode", true, "raw"],
    ["single flag", "lint_modejunk", "lint_modejunk", true],
    ["ordinary comment", "lint_mode /* trivia */", "lint_mode", true],
    [
      "nested control",
      'all(lint_mode, not(other), feature = "lint")',
      'all(lint_mode,not(other),feature="lint")',
      true,
    ],
    ["raw control", 'feature = r#"lint"#', 'feature=r#"lint"#', true],
    [
      "escape control",
      String.raw`feature = "a\u{42}\x43\n"`,
      String.raw`feature="a\u{42}\x43\n"`,
      true,
    ],
  ]) {
    const { store } = await fixture(t, {
      "Cargo.toml": manifest(),
      [file]:
        "#![cfg_attr(" +
        left +
        ", feature(register_tool))]\n" +
        "#![cfg_attr(" +
        right +
        `, register_tool(${tool}))]\n` +
        "pub fn target() {} pub fn caller() { target(); }\n",
    });
    assert.deepEqual(
      attributes(store, file),
      eligible ? [] : ["register_tool"],
      name,
    );
    assert.equal(
      store
        .links()
        .find((link) => link.kind === "calls" && link.targetName === "target")
        ?.resolution,
      eligible ? "resolved" : "unresolved",
      name,
    );
  }
});

test("only one verified edition-2024 crate-root placement is eligible", async (t) => {
  for (const [name, files] of [
    ["unplaced", { "src/lib.rs": paired + "\npub struct Item;" }],
    [
      "edition",
      {
        "Cargo.toml": manifest("2021"),
        "src/lib.rs": paired + "\npub struct Item;",
      },
    ],
    [
      "absolute manifest path",
      {
        "Cargo.toml": manifest() + '[lib]\npath = "/src/lib.rs"\n',
        "src/lib.rs": paired + "\npub struct Item;",
      },
    ],
    [
      "two targets",
      {
        "Cargo.toml":
          manifest() +
          '[[bin]]\nname = "secondary"\npath = "src/lib.rs"\nedition = "2021"\n',
        "src/lib.rs": paired + "\npub struct Item;",
      },
    ],
    [
      "also a module",
      {
        "Cargo.toml": manifest() + '[workspace]\nmembers = ["other"]\n',
        "src/lib.rs": paired + "\npub struct Item;",
        "other/Cargo.toml": manifest().replace("example", "other"),
        "other/src/lib.rs": '#[path = "../../src/lib.rs"] pub mod reused;',
      },
    ],
    [
      "recursive root used as a module",
      {
        "Cargo.toml": manifest(),
        "src/lib.rs":
          paired + '\n#[cfg(reuse)] #[path = "lib.rs"] pub mod reused;',
      },
    ],
    [
      "module",
      {
        "Cargo.toml": manifest(),
        "src/lib.rs": "pub mod child;",
        "src/child.rs": paired + "\npub struct Item;",
      },
    ],
  ]) {
    const { store } = await fixture(t, files);
    const file = name === "module" ? "src/child.rs" : "src/lib.rs";
    assert.ok(attributes(store, file).includes("register_tool"), name);
  }
});

test("registration leaves qualified and other item opacity intact", async (t) => {
  const file = "src/lib.rs";
  const { store } = await fixture(t, {
    "Cargo.toml": manifest(),
    [file]: paired + "\n#![other]\n" + body,
    "src/helpers.rs": "#![example_lint::custom]\n" + helpers,
  });
  assert.deepEqual(attributes(store, file), ["other"]);
  assert.deepEqual(attributes(store, "src/helpers.rs"), [
    "example_lint::custom",
    "other",
  ]);
  const second = await fixture(t, {
    "Cargo.toml": manifest(),
    [file]:
      paired + "\n" + body + "\n#[register_tool(another)] pub struct Other;",
    "src/helpers.rs": helpers,
  });
  assert.deepEqual(attributes(second.store, file), ["register_tool"]);
});

test("an explicit Cargo binary path wins over same-named implicit paths", async (t) => {
  const { store } = await fixture(t, {
    "Cargo.toml":
      manifest() +
      '[[bin]]\nname = "example"\npath = "entry.rs"\n' +
      '[[bin]]\nname = "other"\npath = "other.rs"\n',
    "entry.rs": paired + "\nfn main() {}",
    "other.rs": paired + "\nfn main() {}",
    "src/main.rs": paired + "\nfn main() {}",
    "src/bin/other.rs": paired + "\nfn main() {}",
    "src/bin/keep.rs": paired + "\nfn main() {}",
  });
  assert.deepEqual(attributes(store, "entry.rs"), []);
  assert.deepEqual(attributes(store, "other.rs"), []);
  assert.deepEqual(attributes(store, "src/bin/keep.rs"), []);
  assert.deepEqual(attributes(store, "src/main.rs"), ["register_tool"]);
  assert.deepEqual(attributes(store, "src/bin/other.rs"), ["register_tool"]);
});
