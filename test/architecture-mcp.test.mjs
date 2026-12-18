// SPDX-License-Identifier: MIT
// The read_architecture MCP tool, through a real `pymtheg mcp` process.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, chmod, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { indexArchitecture } from "../dist/architecture/model.js";
import {
  entitiesInIndexOrder,
  planningRecordsFor,
} from "../dist/architecture/plan-entities.js";
import { sourceCatalogue } from "../dist/architecture/source-contracts.js";
import { analyseFile } from "../dist/analysis/index.js";

async function withMcp(root, run) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/cli/main.js"), "mcp", root],
    stderr: "pipe",
  });
  let errors = "";
  transport.stderr?.on("data", (b) => (errors += b));
  const client = new Client({ name: "architecture-mcp-test", version: "1" });
  await client.connect(transport);
  try {
    const raw = (args) =>
      client.callTool({ name: "read_architecture", arguments: args });
    await run({
      raw,
      read: async (args) => {
        const response = await raw(args);
        assert.equal(response.isError, undefined, JSON.stringify(response));
        return (
          response.structuredContent ?? JSON.parse(response.content[0].text)
        );
      },
    });
  } finally {
    await client.close();
  }
  return errors;
}
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-arch-mcp-"));
  try {
    await run(root);
  } finally {
    await chmod(join(root, ".pymtheg/shared"), 0o700).catch(() => {});
    await chmod(join(root, ".pymtheg/shared/architecture.sqlite"), 0o600).catch(
      () => {},
    );
    await rm(root, { recursive: true, force: true });
  }
}

test("agents search every part of long records in a read-only store without changing it", () =>
  inRoot(async (root) => {
    const padding = "description ".repeat(9000),
      sourceFile = join(root, "design.pym"),
      sourceText = `flow unfinished() -> Unit { // ${padding}\n return unknown "source-body-needle"; }`;
    const catalogue = sourceCatalogue(
      analyseFile(sourceFile, () => {}, {
        buffers: { [sourceFile]: sourceText },
        root,
      }).ir,
      root,
    );
    const store = await openArchitectureStore(root);
    const documents = [
      {
        path: "requirements.md",
        text: "# R03 Durable plans\nKeep each accepted decision.\n",
      },
      {
        path: "long.md",
        text:
          "# Long section\n".padEnd(15999, "description ") +
          "🧭" +
          padding.slice(15999) +
          "heading-tail-needle",
      },
      {
        path: ".pymtheg-source-contracts.json",
        text: JSON.stringify(catalogue),
      },
      {
        path: "native-plan.json",
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            {
              ...newPlanItem("P"),
              title: "Large native plan",
              detail: 'Use "quoted phrase" and C:\\design\\plan.',
              evidence: "x".repeat(70000) + "native-tail-needle",
            },
          ],
        }),
      },
      {
        path: "catalogue.json",
        text: JSON.stringify({
          functions: [
            {
              id: "node.composeServices",
              name: "composeServices",
              owner: "node",
              description: padding,
              args: {
                config: "NodeConfig",
                lifetime: "NodeLifetime",
                // Prose in a descriptor names no type.
                seed: { type: "Nat", description: "Never a NodeSecret value" },
                // A dotted name is one qualified name, never its last segment.
                address: "node.NodeAddress",
                // With no exact definition it stays unresolved.
                fallback: "legacy.NodeAddress",
                // A string-literal type names values, not types.
                mode: '"NodeReady" | "NodeFailed"',
                // A template's placeholder is type text: it names NodeLabel.
                label: "`node-${NodeLabel}`",
                // Qualified by an expression: never the local NodeAddress.
                remote: 'import("./node").NodeAddress',
                // An associated type belongs to its qualified path, not the
                // local NodeItem.
                item: "<NodeIter as Iterator>::NodeItem",
                // Parameter and property labels are no types; their
                // annotations are.
                callback:
                  "(NodeOwner: string, options?: { NodeMode?: NodeSetting }, ...NodeRest: string[]) => void",
                // Go struct fields: their names are labels; an embedded
                // field (one name path, perhaps with a tag) is a type.
                fields:
                  'struct{ NodeHost, NodePort NodeSetting; NodeConn `json:"c"`\n io.NodeReader }',
                // Binders are no types in their scope; their constraints and
                // value types are. An index signature's key is a parameter.
                generic: "<NodeT extends NodeBound>(value: NodeT) => NodeT",
                mapped: "{ [NodeK in keyof NodeShape]: NodeK }",
                index: "{ [NodeKey: string]: NodeShape }",
                // A Go interface's method names and an associated-type
                // binding are labels; signature, bound and embedded types
                // are types.
                methods:
                  "interface{ NodeRead(NodePayload) error; NodeClose() error\n io.NodeReader }",
                values: "impl Iterator<NodeAssoc = NodeElement>",
              },
              // An inline enum: its case names are no types, its payload is.
              returns: {
                kind: "enum",
                variants: "NodeMissing | NodePresent(NodeConfig)",
              },
            },
          ],
          types: {
            NodeSecret: { type: "String" },
            NodeMissing: { type: "String" },
            "node.NodeAddress": { type: "String" },
            NodeAddress: { type: "Nat" },
            NodeReady: { type: "String" },
            NodeLabel: { type: "String" },
            NodeItem: { type: "String" },
            NodeOwner: { type: "String" },
            NodeMode: { type: "String" },
            NodeRest: { type: "String" },
            NodeHost: { type: "String" },
            NodePort: { type: "String" },
            NodeConn: { type: "String" },
            "io.NodeReader": { type: "String" },
            NodeSetting: { type: "String" },
            NodeT: { type: "String" },
            NodeK: { type: "String" },
            NodeKey: { type: "String" },
            NodeBound: { type: "String" },
            NodeShape: { type: "String" },
            NodeRead: { type: "String" },
            NodeClose: { type: "String" },
            NodePayload: { type: "String" },
            NodeAssoc: { type: "String" },
            NodeElement: { type: "String" },
            NodeConfig: { description: padding, lateField: "type-tail-needle" },
          },
          profiles: {
            release: { description: padding, lateField: "profile-tail-needle" },
          },
        }),
      },
      // Two revisions of one catalogue, sharing stable IDs (symbol, number).
      ...[
        [
          "catalogue/v1.json",
          [
            ["svc.keep", "F1"],
            ["svc.legacy", "F3"],
            ["app.run", "F2", { calls: ["svc.keep"] }],
            ["svc.gone", "F6"],
            ["svc.caller", "F7", { calls: ["svc.gone"] }],
            // Calls a function no revision defines; only v1 has a type Foo.
            ["svc.cross", "F8", { calls: ["Foo"] }],
            // The same record as in v2, its keys in another order.
            ["svc.order", "F9", { retries: 3, mode: "fast" }],
            // Its parameters reordered in v2: a change.
            ["svc.params", "F10", { args: { a: "Nat", b: "Nat" } }],
          ],
          {
            Shared: { number: 1, owner: "svc" },
            Legacy: { number: 3, owner: "svc" },
            Foo: { number: 9, owner: "svc" },
          },
        ],
        [
          "catalogue/v2.json",
          [
            ["svc.renamed", "F1"],
            ["app.run", "F2", { calls: ["svc.renamed"], returns: "Shared" }],
            ["svc.added", "F4"],
            // The same text as in v1; what it calls is gone here.
            ["svc.caller", "F7", { calls: ["svc.gone"] }],
            ["svc.cross", "F8", { calls: ["Foo"] }],
            ["svc.order", "F9", { mode: "fast", retries: 3 }],
            ["svc.params", "F10", { args: { b: "Nat", a: "Nat" } }],
          ],
          { Shared: { number: 1, owner: "svc" } },
        ],
        // Another catalogue: one operation called twice, and Duration.
        [
          "catalogue/other.json",
          [
            [
              "svc.twice",
              "T1",
              {
                args: { first: "Nat", second: "Nat" },
                edges: [
                  { callee: "svc.consume", bindings: { value: "first" } },
                  { callee: "svc.consume", bindings: { value: "second" } },
                ],
              },
            ],
            ["svc.consume", "T2", { args: { value: "Nat" } }],
            ["svc.handlers[kind]", "T17", { args: { value: "Nat" } }],
            // Withheld types on both sides: one undefined name, and two
            // identical descriptors the model does not express.
            [
              "svc.opaque",
              "T14",
              {
                args: {
                  token: "Token",
                  label: { type: "String", optional: true },
                },
                edges: [
                  {
                    callee: "svc.takeOpaque",
                    bindings: { token: "token", label: "label" },
                  },
                ],
              },
            ],
            [
              "svc.takeOpaque",
              "T15",
              {
                args: {
                  token: "Token",
                  label: { type: "String", optional: true },
                },
              },
            ],
            // A record that calls itself.
            [
              "svc.again",
              "T16",
              {
                args: { n: "Nat" },
                edges: [{ callee: "svc.again", bindings: { n: "n" } }],
              },
            ],
            // A binding whose value the callee's parameter does not take.
            [
              "svc.mismatch",
              "T13",
              {
                args: { receipt: "crate::Receipt" },
                returns: "Nat",
                edges: [
                  { callee: "svc.consume", bindings: { value: "receipt" } },
                  { callee: "svc.consume" },
                  // An earlier step's result bound, then two calls not
                  // named statically.
                  { callee: "svc.load" },
                  { callee: "svc.consume", bindings: { value: "svc.load" } },
                  { callee: "svc.consume", kind: "event" },
                  // An expression, though a record has it as its ID.
                  {
                    callee: "svc.handlers[kind]",
                    bindings: { value: "svc.load" },
                  },
                  // A dotted name with a non-ASCII letter is a name.
                  { callee: "svc.gonè" },
                ],
              },
            ],
            [
              "svc.lease",
              "T3",
              { args: { delay: "Duration" }, returns: "Duration" },
            ],
            ["svc.settle", "T4", { returns: "Receipt", calls: ["pay.charge"] }],
            // A type as the catalogue's language writes it (a Rust path).
            [
              "svc.keep",
              "T12",
              {
                args: { receipt: "crate::Receipt" },
                returns: "crate::Receipt",
              },
            ],
            // Facts the model does not express: a type modifier and
            // function fields.
            [
              "svc.commit",
              "T11",
              {
                args: {
                  capacity: { type: "Nat", optional: true },
                  label: { type: "Nat", description: "shown to people" },
                },
                errors: ["ENOSPC"],
                idempotent: false,
                edges: ["svc.load"],
              },
            ],
            [
              "svc.merge",
              "T5",
              {
                args: { "user-id": "Nat", user_id: "Nat", step1: "Nat" },
                edges: [
                  { callee: "svc.consume", bindings: { value: "user_id" } },
                ],
              },
            ],
            // Three callees whose names, and one's ID fallback, make one
            // identifier.
            ["svc.collide", "T6", { calls: ["function.S2", "x.y_z", "x.y-z"] }],
            ["function.S2", "S3"],
            // A binding that is both a parameter and an earlier result, and
            // one for a parameter the callee does not have.
            [
              "svc.loaded",
              "T7",
              {
                args: { "svc.load": "Nat" },
                edges: [
                  { callee: "svc.load" },
                  {
                    callee: "svc.consume",
                    bindings: { value: "svc.load", extra: "svc.load" },
                  },
                ],
              },
            ],
            ["svc.load", "T8", { returns: "Nat" }],
            // A built-in's name: catalogue/pay.json's nominal Bool is not
            // this catalogue's.
            ["svc.flag", "T10", { args: { enabled: "Bool" } }],
            // Catalogue text that would end a comment and become source.
            ["svc.inject", "T9", { calls: ["svc.evil"] }],
            [
              "svc.evil",
              "X\nmachine Injected { state n: Nat in 0..0 = 0; invariant i = false; } //",
            ],
            ["x.y_z", "S1"],
            ["x.y-z", "S2"],
          ],
          { Receipt: { number: 60, owner: "svc", rustPath: "crate::Receipt" } },
          // A command pay.json lists too: the two catalogues stay apart.
          { replicatedCommands: { sync: {} } },
        ],
        // A callee's types come from its own catalogue, which defines a
        // different Receipt.
        [
          "catalogue/pay.json",
          [
            ["pay.charge", "P1", { returns: "Receipt" }],
            ["pay.store", "P2", { args: { flag: "Bool" } }],
          ],
          // A nominal type under a built-in's name.
          {
            // Its alias is its own name: still one Receipt.
            Receipt: { number: 50, owner: "pay", rustPath: "Receipt" },
            Bool: { number: 52, owner: "pay" },
          },
          { replicatedCommands: { sync: {} } },
        ],
      ].map(([path, functions, types, more]) => ({
        path,
        text: JSON.stringify({
          functions: functions.map(([id, symbol, extra]) => ({
            id,
            name: id.split(".")[1],
            symbol,
            owner: "svc",
            args: {},
            returns: "Unit",
            ...extra,
          })),
          types,
          ...more,
        }),
      })),
    ];
    const index = await saveStoreCheckpoint(
      store,
      "Large records",
      "test",
      documents,
    );
    closeArchitectureStore(store);
    const dir = join(root, ".pymtheg/shared"),
      file = join(dir, "architecture.sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode=WAL");
    db.close();
    await chmod(file, 0o444);
    await chmod(dir, 0o555);
    const bytes = await readFile(file),
      files = await readdir(dir),
      longHeading = index.entities.find((e) => e.name === "Long section").id;

    const errors = await withMcp(root, async ({ read, raw }) => {
      const document = {
        section: "document",
        path: "long.md",
        revision: index.id,
      };
      const first = await read(document);
      assert.equal(first.text.length, 15999);
      const next = await read({
        ...document,
        characterOffset: first.nextCharacterOffset,
      });
      assert.ok(next.text.startsWith("🧭"));
      const headings = await read({ section: "records", kind: "heading" });
      assert.equal(headings.revision, index.id);
      assert.ok(headings.items.some((e) => e.key === "R03"));
      for (const [query, expected] of [
        ["NodeLifetime", "function:node.composeServices"],
        ['"quoted phrase"', "plan:P"],
        ["C:\\design\\plan", "plan:P"],
        ["type-tail-needle", "type:NodeConfig"],
        ["profile-tail-needle", "profile:release"],
        ["heading-tail-needle", longHeading],
        ["native-tail-needle", "plan:P"],
        ["source-body-needle", "source:design.pym#unfinished"],
      ]) {
        const result = await read({ section: "records", query });
        assert.ok(
          result.items.some((e) => e.id === expected),
          query + JSON.stringify(result),
        );
        assert.ok(result.items.every((e) => !Object.hasOwn(e, "searchText")));
      }
      assert.equal(
        (await read({ section: "records", query: "evidenceRevision" })).items
          .length,
        0,
      );
      // Read as Studio's records page reads the revision (its rows), the
      // listing is the one the whole index gives, page by page: the index
      // as the store reads it back, its documents in path order.
      const whole = indexArchitecture(
        [...documents].sort((x, y) => (x.path < y.path ? -1 : 1)),
      );
      const listed = [];
      for (let offset = 0; offset !== null; ) {
        const page = await read({ section: "records", offset, limit: 50 });
        listed.push(...page.items);
        offset = page.nextOffset;
      }
      const shape = (e) => [
        e.id,
        e.key,
        e.name,
        e.kind,
        e.owner,
        e.status,
        e.summary.slice(0, 1000),
      ];
      assert.deepEqual(
        listed.map(shape),
        [...entitiesInIndexOrder(whole, planningRecordsFor(null, whole))].map(
          shape,
        ),
      );
      // A command named in two independent catalogues makes them no
      // revisions of each other: svc.settle's call to pay.charge resolves.
      const settler = await read({ section: "record", id: "function:T4" });
      assert.ok(
        settler.outgoing.some(
          (edge) => edge.kind === "call" && edge.to === "function:P1",
        ),
        JSON.stringify(settler.outgoing),
      );
      // A type descriptor is read through its type fields only: the seed
      // argument's description mentions NodeSecret, which it does not use.
      const compose = await read({
        section: "record",
        id: "function:node.composeServices",
      });
      const usesTypes = compose.outgoing
        .filter((edge) => edge.kind === "uses-type")
        .map((edge) => edge.to);
      assert.ok(
        usesTypes.includes("type:NodeConfig"),
        JSON.stringify(usesTypes),
      );
      assert.ok(
        !usesTypes.includes("type:NodeSecret"),
        JSON.stringify(usesTypes),
      );
      // A type whose rustPath is its own name is one definition: pay.charge
      // returns Receipt (type:50).
      const charge = await read({ section: "record", id: "function:P1" });
      assert.ok(
        charge.outgoing.some(
          (edge) => edge.kind === "uses-type" && edge.to === "type:50",
        ),
        JSON.stringify(charge.outgoing),
      );
      // node.NodeAddress names the qualified type, not the type NodeAddress.
      assert.ok(
        usesTypes.includes("type:node.NodeAddress") &&
          usesTypes.includes("unresolved:type:legacy.NodeAddress") &&
          !usesTypes.includes("type:NodeAddress"),
        JSON.stringify(usesTypes),
      );
      // "NodeReady" in quotes is a string value, not the type NodeReady.
      assert.ok(
        !usesTypes.includes("type:NodeReady") &&
          usesTypes.includes("type:NodeLabel") &&
          !usesTypes.includes("type:NodeAddress") &&
          !usesTypes.includes("type:NodeItem") &&
          !usesTypes.includes("type:NodeOwner") &&
          !usesTypes.includes("type:NodeMode") &&
          !usesTypes.includes("type:NodeRest") &&
          !usesTypes.includes("type:NodeHost") &&
          !usesTypes.includes("type:NodePort") &&
          usesTypes.includes("type:NodeConn") &&
          usesTypes.includes("type:io.NodeReader") &&
          usesTypes.includes("type:NodeSetting") &&
          !usesTypes.includes("type:NodeT") &&
          !usesTypes.includes("type:NodeK") &&
          !usesTypes.includes("type:NodeKey") &&
          usesTypes.includes("type:NodeBound") &&
          usesTypes.includes("type:NodeShape") &&
          !usesTypes.includes("type:NodeRead") &&
          !usesTypes.includes("type:NodeClose") &&
          usesTypes.includes("type:NodePayload") &&
          !usesTypes.includes("type:NodeAssoc") &&
          usesTypes.includes("type:NodeElement"),
        JSON.stringify(usesTypes),
      );
      // The inline enum's case NodeMissing is a case, not the type NodeMissing.
      assert.ok(
        !usesTypes.includes("type:NodeMissing"),
        JSON.stringify(usesTypes),
      );
      // Two catalogue revisions compared by stable ID, paged.
      const compared = await read({
        section: "compare",
        path: "catalogue/v1.json",
        toPath: "catalogue/v2.json",
      });
      // F8's call is unresolved in both revisions: a type Foo in v1 alone
      // is no candidate for a call, so F8 is unchanged.
      assert.deepEqual(compared.totals, {
        added: 1,
        removed: 4,
        // F10's arguments are reordered: changed. F9 differs from v1 only
        // in its other keys' order: unchanged.
        changed: 4,
        unchanged: 3,
      });
      assert.deepEqual(
        compared.items.map((i) => [i.stableId, i.change, i.changedIn ?? null]),
        [
          ["function:F1", "changed", "content"],
          ["function:F10", "changed", "content"],
          ["function:F2", "changed", "both"],
          ["function:F3", "removed", null],
          ["function:F4", "added", null],
          ["function:F6", "removed", null],
          ["function:F7", "changed", "relationships"],
          ["type:3", "removed", null],
          ["type:9", "removed", null],
        ],
      );
      // A record whose own text is unchanged changes when what it calls
      // resolves differently: here, to nothing.
      const caller = compared.items.find((i) => i.stableId === "function:F7");
      assert.deepEqual(
        [caller.edgesRemoved, caller.edgesAdded],
        [
          ["call function:F6"],
          ["call svc.gone (unresolved: only in catalogue/v1.json)"],
        ],
      );
      const item = (id) => compared.items.find((i) => i.stableId === id);
      const [renamed, run] = [item("function:F1"), item("function:F2")];
      // An argument reorder is shown as the order of the arguments.
      assert.deepEqual(
        item("function:F10").fields.map((f) => [f.path, f.before, f.after]),
        [["/args (order)", "a, b", "b, a"]],
      );
      assert.deepEqual(
        [renamed.renamed, renamed.from.name, renamed.to.name],
        [true, "svc.keep", "svc.renamed"],
      );
      assert.deepEqual(run.edgesAdded, ["uses-type type:1"]);
      assert.ok(run.fields.some((f) => f.path === "/returns"));
      // A function record as a model to check: its callees as ops, the
      // record as a flow calling them; what the catalogue does not give is
      // unknown and listed.
      const model = await read({ section: "model", id: run.to.id });
      assert.ok(
        model.source.includes("op svc_renamed() -> Unit;"),
        model.source,
      );
      assert.ok(
        model.source.includes("call svc_renamed() as step1;"),
        model.source,
      );
      assert.deepEqual(
        model.unresolved.map((u) => u.where),
        ["app_run.returns"],
      );
      // Each step keeps its own bindings, even calling one operation twice.
      const twice = await read({ section: "model", id: "function:T1" });
      assert.ok(
        twice.source.includes(
          "call svc_consume(first) as step1;\n  call svc_consume(second) as step2;",
        ),
        twice.source,
      );
      assert.deepEqual(twice.unresolved, []);
      assert.equal(twice.source.split("op svc_consume(").length, 2);
      // A built-in type is used as it is, never declared or unresolved.
      const lease = await read({ section: "model", id: "function:T3" });
      assert.ok(
        lease.source.includes("flow svc_lease(delay: Duration) -> Duration"),
        lease.source,
      );
      assert.ok(!lease.source.includes("type Duration"), lease.source);
      // A type spelled as the catalogue's language writes it is the type the
      // index resolved that spelling to.
      const keep = await read({ section: "model", id: "function:T12" });
      assert.ok(
        keep.source.includes("flow svc_keep(receipt: Receipt) -> Receipt {"),
        keep.source,
      );
      assert.deepEqual(
        keep.unresolved.map((u) => u.where),
        ["svc_keep.returns"],
      );
      // A fact the model does not express is withheld and named, never
      // dropped: a type modifier, and a function's own fields.
      const commit = await read({ section: "model", id: "function:T11" });
      assert.ok(
        commit.source.includes(
          "flow svc_commit(capacity: Unresolved_svc_commit_capacity, label: Nat) -> Unit {",
        ),
        commit.source,
      );
      assert.deepEqual(
        commit.unresolved.map((u) => u.what),
        [
          'type {"type":"Nat","optional":true}: optional not modelled',
          'svc.commit errors: ["ENOSPC"] is not modelled',
          "svc.commit idempotent: false is not modelled",
          'edges[0] "svc.load": not an edge naming its callee; not modelled',
        ],
      );
      assert.deepEqual(
        lease.unresolved.map((u) => u.where),
        ["svc_lease.returns"],
      );
      // Each signature's types resolve in its own record's catalogue; two
      // catalogues' types of one name are declared apart.
      const settle = await read({ section: "model", id: "function:T4" });
      for (const line of [
        "type Receipt = {};",
        "type Receipt_type_50 = {};",
        "op pay_charge() -> Receipt_type_50;",
        "flow svc_settle() -> Receipt {",
      ])
        assert.ok(settle.source.includes(line), settle.source);
      assert.deepEqual(
        settle.unresolved.map((u) => u.where),
        ["svc_settle.returns"],
      );
      // Argument names that make one identifier are named apart, and a
      // binding names the parameter it means; step results do not reuse one.
      const merge = await read({ section: "model", id: "function:T5" });
      for (const line of [
        "flow svc_merge(user_id: Nat, user_id_2: Nat, step1: Nat) -> Unit {",
        "call svc_consume(user_id_2) as step1_2;",
      ])
        assert.ok(merge.source.includes(line), merge.source);
      assert.deepEqual(merge.unresolved, []);
      // Every top-level name is one entity's: none redeclared or shared.
      const collide = await read({ section: "model", id: "function:T6" });
      assert.ok(
        collide.source.includes(
          "call function_S2() as step1;\n  call x_y_z() as step2;\n  call function_S2_2() as step3;",
        ),
        collide.source,
      );
      for (const op of ["function_S2", "x_y_z", "function_S2_2"])
        assert.equal(collide.source.split(`op ${op}(`).length, 2, op);
      // A binding binds only when it names exactly one value.
      const loaded = await read({ section: "model", id: "function:T7" });
      assert.deepEqual(
        loaded.unresolved.map((u) => u.what),
        [
          "value: svc.load is ambiguous: both a parameter and an earlier call's result",
          "extra: bound, but svc.consume has no parameter of that name",
        ],
      );
      // A built-in's name is another catalogue's type only in that
      // catalogue: here it stays the built-in, in the index and the model.
      const flag = await read({ section: "model", id: "function:T10" });
      assert.ok(
        flag.source.includes("flow svc_flag(enabled: Bool) -> Unit {"),
        flag.source,
      );
      assert.deepEqual(flag.unresolved, []);
      const flagRecord = await read({ section: "record", id: "function:T10" });
      assert.deepEqual(
        flagRecord.outgoing.filter((e) => e.kind === "uses-type"),
        [],
      );
      // Catalogue text stays inside its comment.
      const inject = await read({ section: "model", id: "function:T9" });
      assert.ok(inject.source.includes("call svc_evil() as step1;"));
      assert.ok(
        inject.source
          .split("\n")
          .every((line) => !line.includes("Injected") || line.startsWith("//")),
        inject.source,
      );
      // A catalogue's own type named like a built-in is that type, declared.
      const nominal = await read({ section: "model", id: "function:P2" });
      for (const line of [
        "type Bool_type_52 = {};",
        "flow pay_store(flag: Bool_type_52) -> Unit {",
      ])
        assert.ok(nominal.source.includes(line), nominal.source);
      assert.deepEqual(nominal.unresolved, []);
      // Every call edge's arguments against the signatures they call, paged
      // by function: agrees, disagrees with the checker's message, or
      // unresolved with its reason (never a pass).
      const agreement = [];
      for (let offset = 0; ; ) {
        const page = await read({ section: "contracts", offset });
        agreement.push(...page.functions);
        offset += page.functions.length;
        if (offset >= page.totalFunctions) break;
      }
      const rowsOf = (id) =>
        agreement
          .find((f) => f.id === id)
          .rows.map((r) => [r.step, r.parameter, r.agreement, ...r.reasons]);
      assert.deepEqual(rowsOf("function:T1"), [
        [1, "value", "agrees"],
        [2, "value", "agrees"],
      ]);
      assert.deepEqual(rowsOf("function:T16"), [[1, "n", "agrees"]]);
      assert.deepEqual(
        rowsOf("function:T14").map((r) => [r[2], r[3].split(":")[0]]),
        [
          ["unresolved", "token"],
          ["unresolved", "label"],
        ],
      );
      assert.match(
        rowsOf("function:T14")[1][3],
        /type is withheld: type .*optional not modelled/,
      );
      const mismatch = rowsOf("function:T13");
      assert.deepEqual(
        mismatch.map((r) => r.slice(0, 3)),
        [
          [1, "value", "disagrees"],
          [2, "value", "unresolved"],
          [4, "value", "agrees"],
          [5, "", "unresolved"],
          [6, "", "unresolved"],
          [7, "", "unresolved"],
          [0, "", "unresolved"],
        ],
      );
      // Each row is keyed by its endpoints, digests, branch and role, and
      // typed; calls not named statically are dynamic.
      const typed = agreement.find((f) => f.id === "function:T13");
      const firstPage = await read({ section: "contracts" });
      assert.equal(firstPage.branch, null);
      assert.equal(
        typed.documentHash,
        index.documents.find((d) => d.path === typed.document).hash,
      );
      assert.deepEqual(
        typed.rows.map((r) => [
          r.role,
          r.kind,
          r.type ?? null,
          r.value ?? null,
          r.dynamic ?? false,
        ]),
        [
          [
            "argument",
            "call",
            "Nat",
            { type: "Receipt", from: { parameter: "receipt" } },
            false,
          ],
          ["argument", "call", "Nat", null, false],
          [
            "argument",
            "call",
            "Nat",
            { type: "Nat", from: { step: 3 } },
            false,
          ],
          ["call", "event", null, null, true],
          ["call", "call", null, null, true],
          ["call", "call", null, null, false],
          ["result", "result", "Nat", null, false],
        ],
      );
      assert.match(mismatch[0][3], /Nat/, JSON.stringify(mismatch));
      assert.equal(mismatch[1][3], "value: no binding");
      // The type is named as the model writes it, never by a machine path.
      assert.ok(!mismatch[0][3].includes("/"), mismatch[0][3]);
      assert.deepEqual(
        agreement
          .flatMap((f) => f.rows)
          .filter((r) => r.to === "unresolved:svc.gone")
          .map((r) => [r.parameter, r.agreement, ...r.reasons]),
        [
          [
            "",
            "unresolved",
            "svc.gone: no definition in this revision (removed or skipped)",
          ],
        ],
      );
      const second = await read({
        section: "compare",
        path: "catalogue/v1.json",
        toPath: "catalogue/v2.json",
        offset: 2,
        limit: 2,
      });
      assert.deepEqual(
        [second.items.map((i) => i.stableId), second.nextOffset],
        [["function:F2", "function:F3"], 4],
      );
      const unrelated = await raw({
        section: "compare",
        path: "catalogue/v1.json",
        toPath: "catalogue.json",
      });
      assert.match(
        JSON.stringify(unrelated),
        /not two revisions of one catalogue/,
      );
      // A source contract's function is not a catalogue record to model.
      const contract = await raw({
        section: "model",
        id: "source:design.pym#unfinished",
      });
      assert.equal(contract.isError, true);
      assert.match(
        JSON.stringify(contract),
        /not a function record of an imported catalogue.*check_design/,
      );
    });
    assert.equal(errors, "");
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(await readdir(dir), files);
  }));

test("search pages stay pinned to their revision while the architecture changes", () =>
  inRoot(async (root) => {
    const documents = Array.from({ length: 125 }, (_, i) => ({
      path: `doc${String(i).padStart(3, "0")}.md`,
      text: "# Design\nSearchneedle " + i,
    }));
    let store = await openArchitectureStore(root);
    const initial = await saveStoreCheckpoint(
      store,
      "Initial",
      "test",
      documents,
    );
    closeArchitectureStore(store);
    await withMcp(root, async ({ read, raw }) => {
      const query = { section: "search", query: "Searchneedle", limit: 7 };
      const first = await read(query);
      assert.deepEqual(
        [first.revision, first.total, first.matches.length, first.nextOffset],
        [initial.id, 125, 7, 7],
      );
      store = await openArchitectureStore(root);
      await saveStoreCheckpoint(store, "New document", "test", [
        ...documents,
        { path: "aaa.md", text: "Searchneedle new" },
      ]);
      closeArchitectureStore(store);
      const paths = first.matches.map((m) => m.path);
      for (let offset = first.nextOffset; offset !== null; ) {
        const page = await read({ ...query, revision: first.revision, offset });
        assert.equal(page.total, 125);
        paths.push(...page.matches.map((m) => m.path));
        offset = page.nextOffset;
      }
      assert.equal(new Set(paths).size, 125);
      assert.ok(!paths.includes("aaa.md"));
      assert.equal(
        (await raw({ ...query, offset: 7 })).isError,
        true,
        "a later page needs its revision",
      );
    });
  }));
