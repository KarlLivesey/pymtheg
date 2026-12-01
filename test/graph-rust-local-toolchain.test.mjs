// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { SqliteGraphStore } from "../dist/graph/store.js";
import { joinScip } from "../dist/graph/languages/rust/toolchain-join.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { storagePath } from "../dist/storage/local.js";

test("local offers require the exact captured definition, owner and namespace", () => {
  const text = 'fn f<T, const N: usize>(x: T) { "α"; x; { let x = N; x; } }\n';
  const path = "src/lib.rs";
  const symbol = {
    key: "item:0",
    name: "f",
    kind: "function",
    range: { start: 0, end: text.length },
  };
  const span = (phrase, name, fromEnd = false) => {
    const start =
      (fromEnd ? text.lastIndexOf(phrase) : text.indexOf(phrase)) +
      phrase.indexOf(name);
    return { start, end: start + name.length };
  };
  const x = span("x: T", "x");
  const shadow = span("let x", "x");
  const type = span("<T,", "T");
  const constant = span("const N", "N");
  const facts = { procMacroPackages: [] };
  const occurrence = (range, id, roles = 0) => ({
    range: [
      0,
      Buffer.byteLength(text.slice(0, range.start)),
      0,
      Buffer.byteLength(text.slice(0, range.end)),
    ],
    symbol: `local ${id}`,
    roles,
  });
  const definition = (range, id) => occurrence(range, id, 1);
  const reference = (kind, targetName, range, data) => ({
    kind,
    targetName,
    range,
    data,
    sourceKey: symbol.key,
  });
  const local = (name, range) => ({ localBinding: { name, ...range } });
  const generic = (name, range, namespace) => ({
    typeParameter: { name, ...range },
    typeParameterOwner: symbol.key,
    typeParameterNamespace: namespace,
  });
  const useX = reference("values", "x", span("x;", "x"), local("x", x));
  const useShadow = reference(
    "values",
    "x",
    span("x;", "x", true),
    local("x", shadow),
  );
  const useType = reference(
    "types",
    "T",
    span(": T", "T"),
    generic("T", type, "type"),
  );
  const useConst = reference(
    "values",
    "N",
    span("= N", "N"),
    generic("N", constant, "value"),
  );
  const links = [useX, useShadow, useType, useConst];
  const doc = {
    path,
    occurrences: [
      definition(x, 1),
      definition(shadow, 2),
      definition(type, 3),
      definition(constant, 4),
      ...links.map((l, i) => occurrence(l.range, i + 1)),
    ],
  };
  const file = {
    path,
    text,
    result: { symbols: [symbol], links },
    symbolIds: ["owner"],
  };
  const run = (documents, selected = file) =>
    joinScip(
      documents,
      [
        selected,
        {
          ...file,
          path: "src/other.rs",
          result: { symbols: [], links: [] },
          symbolIds: [],
        },
      ],
      facts,
      true,
    );
  assert.deepEqual(run([doc]).reasons.get(path), [
    "answer:local-binding",
    "answer:local-binding",
    "answer:type-parameter",
    "answer:const-parameter",
  ]);
  assert.deepEqual(
    [...run([doc]).answers.get(path)],
    [
      [0, "owner"],
      [1, "owner"],
      [2, "owner"],
      [3, "owner"],
    ],
  );

  const runOne = (link, occurrences, docs = []) =>
    run([{ path, occurrences }, ...docs], {
      ...file,
      result: { ...file.result, links: [link] },
    });
  const use = occurrence(useShadow.range, 2);
  const check = (reason, link, occurrences, docs) => {
    const result = runOne(link, occurrences, docs);
    assert.deepEqual(result.reasons.get(path), [reason]);
    assert.equal(result.answers.size, 0);
  };
  // Both x definitions belong to the same function. Its graph ID and the
  // written name cannot distinguish the shadow from the parameter.
  check("none:local-anchor-mismatch", useShadow, [definition(x, 2), use]);
  check("none:local-definition", useShadow, [
    definition(shadow, 2),
    definition(x, 2),
    use,
  ]);
  check("none:local-definition", useShadow, [
    definition(shadow, 2),
    { ...definition(x, 2), range: [99, 0, 99, 1] },
    use,
  ]);
  check(
    "none:local-definition",
    useShadow,
    [use],
    [{ path: "src/other.rs", occurrences: [definition(shadow, 2)] }],
  );
  check(
    "none:local-duplicate-document",
    useShadow,
    [definition(shadow, 2), use],
    [doc],
  );
  check("none:local-reference-site", useShadow, [
    definition(useShadow.range, 2),
  ]);
  check("none:several-symbols-at-site", useShadow, [
    definition(shadow, 2),
    use,
    occurrence(useShadow.range, 3),
  ]);
  check("none:local-owner", { ...useShadow, sourceKey: "item:99" }, [
    definition(shadow, 2),
    use,
  ]);
  check("none:local-anchor", { ...useShadow, data: {} }, [
    definition(shadow, 2),
    use,
  ]);
  check("none:local-anchor", { ...useType, kind: "values" }, [
    definition(type, 3),
    occurrence(useType.range, 3),
  ]);
  check("none:local", { ...useShadow, kind: "calls" }, [
    definition(shadow, 2),
    use,
  ]);
});

const haveTools = ["cargo", "rust-analyzer"].every((tool) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && existsSync(join(dir, tool))),
);

test(
  "real Rust locals keep precise anchors across warm, edit and route-off",
  { skip: !haveTools },
  async (t) => {
    const work = await mkdtemp(join(tmpdir(), "pym-local-route-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const root = join(work, "crate");
    const write = (file, text) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const pkg = (name) =>
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n`;
    write(
      "Cargo.toml",
      pkg("binding-sites") +
        '[dependencies]\nidentity-macro = { path = "identity-macro" }\n',
    );
    write(
      "identity-macro/Cargo.toml",
      pkg("identity-macro") + "[lib]\nproc-macro = true\n",
    );
    write(
      "identity-macro/src/lib.rs",
      `use proc_macro::TokenStream;
#[proc_macro_attribute]
pub fn opaque(_: TokenStream, item: TokenStream) -> TokenStream { item }
`,
    );
    const file = "src/lib.rs";
    const source = `use std::{fmt as saved, io::*};
pub fn visible<T, const N: usize>(item: T) -> T {
    let saved = item;
    { let saved = N; let _ = saved; }
    saved
}

#[identity_macro::opaque]
pub fn hidden(value: u32) -> u32 { value }
`;
    write(file, source);
    await initializeWorkspace(root, undefined, { trust: "trusted" });
    const settings = (rust) =>
      write(
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { toolchain: { rust } },
        }),
      );
    const index = () => executeGraph({ command: "index", root });
    const query = (noSync = false) =>
      executeGraph({ command: "file", root, args: [file], noSync });
    const rows = () => {
      const store = new SqliteGraphStore(storagePath(root, "graph"));
      try {
        return store
          .moduleLinks("rust")
          .sort((a, b) => a.id.localeCompare(b.id));
      } finally {
        store.close();
      }
    };
    settings(false);
    assert.equal((await index()).sync.complete, true);
    const bare = rows();
    settings(true);
    const cold = await index();
    if (
      cold.toolchain?.rust?.state === "unavailable" &&
      /rust-src|--version/.test(cold.toolchain.rust.reason)
    ) {
      t.skip("pinned Rust analyzer components unavailable");
      return;
    }
    assert.equal(
      cold.toolchain.rust.state,
      "used",
      JSON.stringify(cold.toolchain.rust),
    );
    const used = rows();
    const shadows = used.filter(
      (l) => l.file === file && l.targetName === "saved" && l.kind === "values",
    );
    assert.equal(shadows.length, 2);
    assert.ok(
      shadows.every(
        (l) =>
          l.resolution === "resolved" &&
          l.data.toolchain?.origin === "toolchain",
      ),
    );
    assert.equal(shadows[0].targetId, shadows[1].targetId);
    assert.notEqual(
      shadows[0].data.localBinding.start,
      shadows[1].data.localBinding.start,
    );
    assert.ok(shadows.some((l) => l.data.toolchain.from === "unresolved"));
    for (const l of shadows) {
      const sourceOnly = bare.find((b) => b.id === l.id);
      assert.deepEqual(l.data.localBinding, sourceOnly.data.localBinding);
      if (l.data.toolchain.routeOff)
        assert.deepEqual(l.data.toolchain.routeOff, sourceOnly.data);
    }
    const opaque = used.find(
      (l) => l.file === file && l.targetName === "value" && l.kind === "values",
    );
    assert.equal(opaque.data.toolchainOutcome, "withheld:opaque-expansion");
    assert.equal(opaque.data.toolchain, undefined);
    const launches = [];
    const spawning = channel("child_process");
    const onSpawn = (e) => launches.push(e);
    spawning.subscribe(onSpawn);
    t.after(() => spawning.unsubscribe(onSpawn));
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.deepEqual(rows(), used);
    assert.equal(launches.length, 0);
    const edit = "// changed offsets\n";
    write(file, edit + source);
    assert.equal((await query(true)).data, null);
    assert.equal((await query()).toolchain.rust.state, "stale");
    assert.equal(launches.length, 0);
    assert.equal(
      rows().some((l) => l.data?.toolchain),
      false,
    );
    assert.equal((await index()).toolchain.rust.state, "used");
    const current = rows();
    for (const old of shadows) {
      const updated = current.find((l) => l.id === old.id);
      assert.equal(updated.data.toolchain.origin, "toolchain");
      assert.equal(
        updated.data.localBinding.start,
        old.data.localBinding.start + edit.length,
      );
      assert.equal(
        updated.data.localBinding.end,
        old.data.localBinding.end + edit.length,
      );
    }
    write(file, source);
    settings(false);
    assert.equal((await query()).toolchain, undefined);
    assert.deepEqual(rows(), bare);
  },
);
