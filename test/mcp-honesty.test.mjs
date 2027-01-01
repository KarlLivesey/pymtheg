// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// Honest MCP surfaces: messages, refusals and counts say what is true, over
// real stdio MCP and the CLI where both share the behaviour.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  rm,
  mkdir,
  readdir,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { readLocalTrust } from "../dist/project/local-trust.js";
import { initializeWorkspace } from "../dist/project/workspace.js";

const cli = (root, ...args) =>
  spawnSync(process.execPath, [resolve("dist/cli/main.js"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
async function project(files, run) {
  const root = await mkdtemp(join(tmpdir(), "pym-r1j-"));
  let s;
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    }
    s = await connect(root);
    await run(s, root);
  } finally {
    await s?.close();
    await rm(root, { recursive: true, force: true });
  }
}
const errorText = async (s, name, args) => {
  const { result, body } = await s.raw(name, args);
  assert.equal(result.isError, true, JSON.stringify(body));
  return body.error?.message ?? result.content[0].text;
};
/** Follows a running job to its end: each result wait is bounded. */
const settle = async (s, tool, reply) => {
  while (reply.state === "running")
    reply = await s.call(tool, { jobId: reply.jobId, wait: true });
  return reply;
};
const links = async (s, action, args = {}) => {
  const first = await s.call("requirement_links", { action, ...args });
  return settle(s, "link_result", first);
};
const machine =
  "machine Counter {\n  state n: Nat in 0..2 = 0;\n  event inc when n < 2 { n = n + 1; }\n  invariant small = n <= 2;\n}\n";

test("C: read_source says it reads design files only and refuses code with that reason", async () =>
  project({ "main.go": "package main\n", "d.pym": machine }, async (s) => {
    const { tools } = await s.client.listTools();
    const tool = tools.find((t) => t.name === "read_source");
    assert.match(tool.description, /design file \(\.pym\)/);
    assert.match(tool.description, /does not read code/);
    const message = await errorText(s, "read_source", { file: "main.go" });
    assert.match(message, /design files \(\.pym\) only/);
    assert.match(message, /your own file tools/);
    const ok = await s.call("read_source", { file: "d.pym", limit: 1 });
    assert.deepEqual(ok.lines, ["machine Counter {"]);
    assert.equal(ok.totalLines, 6);
    const tail = await s.call("read_source", { file: "d.pym", startLine: 5 });
    assert.deepEqual(tail.lines, ["}", ""]);
  }));

test("D and H: refusals name the accepted arguments; project_info says files are design files", async () =>
  project({ "d.pym": machine }, async (s) => {
    const { tools } = await s.client.listTools();
    const links_ = tools.find((t) => t.name === "requirement_links");
    assert.match(links_.description, /refresh link, to, expectedTarget;/);
    // Both remove records or links: clients must ask first.
    for (const name of ["plan_versions", "requirement_links"])
      assert.equal(
        tools.find((t) => t.name === name).annotations.destructiveHint,
        true,
        name,
      );
    // The one tool marked as needing a person, whatever a rule for all allows.
    const mark = "anthropic/requiresUserInteraction";
    assert.deepEqual(
      tools.filter((t) => t._meta?.[mark] === true).map((t) => t.name),
      ["answer_trust"],
    );
    assert.match(links_.description, /unlinked symbols, symbolLimit;/);
    const refresh = await errorText(s, "requirement_links", {
      action: "refresh",
      link: "x",
      note: "n",
    });
    assert.equal(
      refresh,
      "note is not accepted by refresh. refresh accepts link, to, expectedTarget, plus wait, section, limit and noSync.",
    );
    const unlinked = await errorText(s, "requirement_links", {
      action: "unlinked",
      file: "a.go",
    });
    assert.match(
      unlinked,
      /^file is not accepted by unlinked\. unlinked accepts symbols, symbolLimit,/,
    );
    const history = await errorText(s, "requirement_links", {
      action: "history",
      record: "R1",
    });
    assert.match(history, /history accepts no action-specific arguments/);
    const info = tools.find((t) => t.name === "project_info");
    assert.match(
      info.description,
      /count Pymtheg design files \(\.pym\) only, never code/,
    );
  }));

test("E: the first MCP planning write initialises the project exactly as pymtheg init would", async () => {
  const reference = await mkdtemp(join(tmpdir(), "pym-r1j-init-"));
  try {
    await initializeWorkspace(reference, undefined, { trust: "source-only" });
    await project(
      {
        "a.go": "package p\nfunc Save(n int) int { return n }\n",
        "go.mod": "module example.test/p\n\ngo 1.22\n",
        ".pymtheg-architecture/old.json": "{}",
      },
      async (s, root) => {
        const before = await s.call("project_info", {});
        assert.equal(before.initialised, false);
        assert.equal(before.workspace, null);
        assert.match(before.initialisation, /not initialised/);
        // A graph index alone does not initialise the project.
        const index = await s.call("code_graph", { action: "index" });
        await settle(s, "graph_result", index);
        assert.equal((await s.call("project_info", {})).initialised, false);
        // D22: without the trust answer the write returns the question and
        // initialises nothing.
        assert.match(
          await errorText(s, "requirement_links", {
            action: "requirement",
            id: "R1",
            title: "Save",
          }),
          /Do you trust this repository\?[\s\S]*answer_trust, or have them run pymtheg init --trust[\s\S]*trust: "source-only"/,
        );
        assert.equal((await s.call("project_info", {})).initialised, false);
        // "Trusted" is answered by its own tool alone: elsewhere it is refused,
        // with both ways to answer it, and nothing is done.
        for (const [name, rest] of [
          ["code_graph", { action: "index" }],
          [
            "requirement_links",
            { action: "requirement", id: "R1", title: "S" },
          ],
          ["plan_versions", { action: "status" }],
          ["questions", { action: "ask", by: "Flint", ask: { title: "S?" } }],
          ["design_documents", { action: "put", path: "a.md", text: "x" }],
          ["design_history", { action: "import", source: "x" }],
        ])
          assert.match(
            await errorText(s, name, { ...rest, trust: "trusted" }),
            /"trusted" is not answered here, and nothing was done\.[\s\S]*answer_trust[\s\S]*pymtheg init --trust/,
            name,
          );
        assert.equal((await s.call("project_info", {})).initialised, false);
        // A first add that fails (no such record), with the answer, also
        // initialises nothing: only a write that proceeds does.
        const failed = await links(s, "add", {
          record: "R9",
          selector: "Save",
          trust: "source-only",
        });
        assert.equal(failed.summary.status, "record-not-found");
        assert.equal((await s.call("project_info", {})).initialised, false);
        const created = await links(s, "requirement", {
          id: "R1",
          title: "Save",
          trust: "source-only",
        });
        assert.equal(created.summary.status, "created");
        const { answered } = await readLocalTrust(root);
        assert.deepEqual(
          [answered.kind, answered.name],
          ["agent", "r1c-agent"],
        );
        const after = await s.call("project_info", {});
        assert.equal(after.initialised, true);
        assert.equal(after.initialisation, undefined);
        assert.equal(after.workspace.name, root.split("/").at(-1));
        for (const file of [
          ".gitignore",
          "settings.json",
          "design/.gitattributes",
          "design/.gitignore",
        ])
          assert.equal(
            await readFile(join(root, ".pymtheg", file), "utf8"),
            await readFile(join(reference, ".pymtheg", file), "utf8"),
            file,
          );
        const top = (await readdir(join(root, ".pymtheg"))).sort();
        assert.deepEqual(top, [
          ".gitignore",
          "design",
          "local",
          "project.json",
          "rebuildable",
          "settings.json",
          "shared",
        ]);
        // Who works on the plan hears beside it that a question was answered.
        // Started as an installed server is: in the folder, which is not said.
        const working = await connect(root, []);
        try {
          await working.call("questions", {
            action: "ask",
            by: "Flint",
            ask: { title: "Save where?" },
          });
          const said = cli(
            root,
            "questions",
            "answer",
            "Q1",
            "--words",
            "Here",
            "--by",
            "Sam",
          );
          assert.equal(said.status, 0, said.stderr);
          const status = () =>
            working.call("plan_versions", { action: "status" });
          assert.deepEqual((await status()).news, [
            "Sam answered Q1 “Save where?”. Read it.",
          ]);
          assert.equal((await status()).news, undefined);
        } finally {
          await working.close();
        }
        const add = await links(s, "add", { record: "R1", selector: "Save" });
        assert.equal(add.summary.status, "created");
        // trust means something only on the first planning writes.
        assert.match(
          await errorText(s, "requirement_links", {
            action: "list",
            trust: "source-only",
          }),
          /trust is not accepted by list/,
        );
      },
    );
  } finally {
    await rm(reference, { recursive: true, force: true });
  }
});

test("E: the CLI link commands initialise the same way (shared path)", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1j-cli-"));
  try {
    const r = cli(
      root,
      "link",
      "requirement",
      "R1",
      "--title",
      "Save",
      "--json",
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).status, "created");
    const marker = JSON.parse(
      await readFile(join(root, ".pymtheg", "project.json"), "utf8"),
    );
    assert.equal(marker.schema, "pymtheg.workspace/v1");
    await readFile(join(root, ".pymtheg", ".gitignore"), "utf8");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("F: callers report the true possible-caller total over MCP, as the CLI does, with a bounded page", async () => {
  const many = 40;
  const lib = [
    "pub struct Engine;",
    "impl Engine { pub fn run(&self) -> u32 { 1 } }",
    "pub trait Runner { fn run(&self) -> u32; }",
    ...Array.from(
      { length: many },
      (_, i) => `pub fn caller${i}<E: Runner>(e: E) -> u32 { e.run() }`,
    ),
    "",
  ].join("\n");
  await project(
    {
      "Cargo.toml":
        '[package]\nname = "f"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": lib,
    },
    async (s, root) => {
      const first = await s.call("code_graph", {
        action: "callers",
        query: "impl Engine::run",
        limit: 20,
      });
      const answer = await settle(s, "graph_result", first);
      assert.deepEqual(answer.summary.query.classCounts, {
        definite: 0,
        unresolved: many,
      });
      assert.equal(answer.summary.query.countsTruncated, false);
      assert.equal(answer.summary.query.countBound, 1000);
      assert.equal(answer.summary.truncated, true);
      const page = await s.call("graph_result", {
        jobId: answer.jobId,
        section: "possible_callers",
        limit: 100,
      });
      assert.equal(page.total, 20);
      const text = cli(root, "graph", "callers", "impl Engine::run", "--json");
      assert.equal(text.status, 0, text.stderr);
      const data = JSON.parse(text.stdout).data;
      assert.equal(data.classCounts.unresolved, many);
      assert.equal(data.countsTruncated, false);
    },
  );
});

test("F: callers count direct calls and calls resolved to several targets in full", async () => {
  const each = 40;
  const source = [
    "export class A { m(): number { return 1; } }",
    "export class B { m(): number { return 2; } }",
    ...Array.from(
      { length: each },
      (_, i) => `export function d${i}(x: A) { return x.m(); }`,
    ),
    ...Array.from(
      { length: each },
      (_, i) => `export function c${i}(x: A | B) { return x.m(); }`,
    ),
    "",
  ].join("\n");
  await project({ "a.ts": source }, async (s, root) => {
    const first = await s.call("code_graph", {
      action: "callers",
      query: "a.ts:1:18",
      limit: 20,
    });
    const answer = await settle(s, "graph_result", first);
    // `x.m()` on `A | B` is resolved to both members: a definite caller.
    assert.deepEqual(answer.summary.query.classCounts, {
      definite: 2 * each,
      unresolved: 0,
    });
    assert.equal(answer.summary.query.countsTruncated, false);
    const text = cli(
      root,
      "graph",
      "callers",
      "a.ts:1:18",
      "--limit",
      "1",
      "--json",
    );
    assert.equal(text.status, 0, text.stderr);
    assert.deepEqual(JSON.parse(text.stdout).data.classCounts, {
      definite: 2 * each,
      unresolved: 0,
    });
  });
});

test("near matches: a selector that selects nothing suggests, never selects; a Rust path selects its impl method; Go T.M selects the method on T or *T", async () =>
  project(
    {
      "Cargo.toml":
        '[package]\nname = "own-name"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs":
        "pub struct B;\nimpl B { pub fn new() -> B { B } }\npub struct W<T> { v: T }\nimpl<T: Clone> W<T> { pub fn get(&self) -> T { self.v.clone() } }\npub mod conn;\n",
      "src/conn/mod.rs": "pub mod http1;\npub mod http2;\npub struct Pool;\n",
      // `conf::Kind` is a re-export; another module `conf` has one itself.
      "src/conf/mod.rs": "mod kind;\npub use kind::Kind;\n",
      "src/conf/kind.rs": "pub struct Kind;\n",
      "src/conn/conf.rs": "pub struct Kind;\n",
      "src/conn/http1.rs":
        "pub struct Maker;\nimpl Maker { pub fn make() -> Maker { Maker } }\n",
      "src/conn/http2.rs":
        "pub struct Maker;\nimpl Maker { pub fn make() -> Maker { Maker } }\n",
      "web/item.ts": "export class Item { put() {} }\n",
      "web/list/index.ts": "export class Item { put() {} }\n",
      "go.mod": "module example.com/n\n\ngo 1.22\n",
      "c/c.go":
        "package c\n\ntype Cache struct{ n int }\n\nfunc (c *Cache) GetOrCompute() int { return c.n }\n\nfunc (c Cache) Size() int { return c.n }\n\nfunc Size() int { return 0 }\n",
    },
    async (s, root) => {
      const ask = async (query) => {
        const first = await s.call("code_graph", { action: "symbol", query });
        return settle(s, "graph_result", first);
      };
      // A Rust path as written in source selects the impl method.
      const plain = await ask("B::new");
      assert.equal(plain.summary.status, "ok");
      assert.deepEqual(
        plain.items.map((i) => [i.type, i.qualifiedName]),
        [["selected", "impl B::new"]],
      );
      const generic = await ask("W::get");
      assert.deepEqual(
        generic.items.map((i) => i.qualifiedName),
        ["impl<T:Clone> W<T>::get"],
      );
      // Go: the natural method spelling selects the pointer- or value-receiver method.
      for (const [query, identity] of [
        ["Cache.GetOrCompute", "(*Cache).GetOrCompute"],
        ["Cache.Size", "(Cache).Size"],
      ])
        assert.deepEqual(
          (await ask(query)).items.map((i) => [i.type, i.qualifiedName]),
          [["selected", identity]],
          query,
        );
      assert.equal((await ask("Cache.Missing")).summary.status, "not-found");
      // In every language, a name with the end of the path to it.
      for (const [query, ...places] of [
        ["http1::Maker", "src/conn/http1.rs:1:1"],
        ["crate::conn::http2::Maker::make", "src/conn/http2.rs:2:14"],
        ["conn::Pool", "src/conn/mod.rs:3:1"],
        ["own_name::conn::http1::Maker", "src/conn/http1.rs:1:1"],
        ["other_name::conn::http1::Maker"],
        ["conn::Maker"],
        ["crate::conf::Kind"],
        ["crate::http1::Maker"],
        ["crate::conn::conf::Kind", "src/conn/conf.rs:1:1"],
        ["conf::Kind", "src/conn/conf.rs:1:1", "src/conf/kind.rs:1:1"],
        ["c.Size", "c/c.go:9:1"],
        ["c.Cache.Size", "c/c.go:7:1"],
        ["item.Item", "web/item.ts:1:1"],
        ["web/list.Item.put", "web/list/index.ts:1:21"],
        ["list.index.Item", "web/list/index.ts:1:1"],
        ["Maker::make", "src/conn/http1.rs:2:14", "src/conn/http2.rs:2:14"],
      ]) {
        const { items } = await ask(query);
        assert.deepEqual(
          items.filter((i) => i.type !== "near-match").map((i) => i.at),
          places,
          query,
        );
      }
      const search = cli(root, "graph", "search", "http1::Maker", "--json");
      assert.deepEqual(
        JSON.parse(search.stdout).data.matches.map((s) => s.file),
        ["src/conn/http1.rs"],
      );
      cli(root, "link", "requirement", "R1", "--title", "Makes");
      assert.equal(cli(root, "link", "add", "R1", "http1::Maker").status, 0);
      // A bare name shared by a top-level declaration and a member is
      // ambiguous, with the top-level declaration listed first.
      const shared = await ask("Size");
      assert.equal(shared.summary.status, "ambiguous");
      assert.deepEqual(
        shared.items.map((i) => [i.kind, i.qualifiedName]),
        [
          ["function", "Size"],
          ["method", "(Cache).Size"],
        ],
      );
      const near = await ask("A::new");
      assert.equal(near.summary.status, "not-found");
      assert.deepEqual(
        near.items.map((i) => [i.type, i.qualifiedName]),
        [["near-match", "impl B::new"]],
      );
      assert.deepEqual(
        (await ask("NEW")).items.map((i) => [i.type, i.qualifiedName]),
        [["near-match", "impl B::new"]],
      );
      assert.deepEqual((await ask("nothing_like_it")).items, []);
      const text = cli(root, "graph", "symbol", "A::new");
      assert.match(
        text.stdout,
        /Near matches \(not selected\):\n {2}.*impl B::new/,
      );
    },
  ));

test("G: messages say what is true", async () =>
  project({ "d.pym": machine }, async (s, root) => {
    const run = await s.call("check_design", { file: "d.pym" });
    assert.equal(run.exitStatus, 0);
    const trial = await s.call("try_inputs", {
      runId: run.runId,
      entry: "Counter",
      inputs: {},
    });
    assert.equal(
      trial.result.message,
      "“Counter” is a machine. try_inputs runs one structured flow (a flow declaration) with its inputs; explore machines with explore_behaviour (simulate or verify).",
    );
    const missing = await s.call("try_inputs", {
      runId: run.runId,
      entry: "nope",
      inputs: {},
    });
    assert.match(missing.result.message, /^No flow is named “nope”\./);
    const scaffold = await s.call("emit_scaffold", {
      runId: run.runId,
      target: "go",
    });
    assert.equal(scaffold.baseline.complete, false);
    assert.equal(
      scaffold.baseline.meaning,
      "Partial contract baseline: 1 declaration is omitted from it (Counter: Behavioural machines are specifications, not callable implementation contracts.). Keep this limitation when comparing later versions.",
    );
    const evict = async () => {
      for (let i = 0; i < 3; i++)
        await s.call("check_design", { file: "d.pym" });
    };
    await evict();
    assert.deepEqual(
      (await s.call("emit_scaffold", { runId: run.runId, target: "go" }))
        .baseline,
      scaffold.baseline,
    );
    await writeFile(join(root, "d.pym"), `${machine}\n// changed\n`);
    await evict();
    assert.equal(
      await errorText(s, "emit_implementation_check", {
        runId: run.runId,
        target: "go",
        implementationType: "Impl",
      }),
      "The typed model for this run cannot be derived again because its source changed. Check the design again and use the new runId.",
    );
    await links(s, "requirement", {
      id: "R1",
      title: "Count",
      trust: "source-only",
    });
  }));
