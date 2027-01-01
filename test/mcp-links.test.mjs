// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import { describe, test as nodeTest } from "node:test";

import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { initializeWorkspace } from "../dist/project/workspace.js";

// The tests share no state (each copies its own project), so they run at
// once: the file takes as long as its slowest test, not their sum.
const cases = [];
const test = (...args) => cases.push(args);
const sources = {
  "go.mod": "module example.test/links\n\ngo 1.22\n",
  "a.go":
    "package p\nfunc SaveGo(n int) int { return n + 1 }\nfunc CallerGo() int { return SaveGo(1) }\n",
  "a.rs":
    "pub fn save_rs(n: u32) -> u32 { n + 1 }\npub fn caller_rs() -> u32 { save_rs(1) }\n",
  "a.ts":
    "export function SaveTS(n: number): number { return n + 1; }\nexport function CallerTS() { return SaveTS(1); }\n",
};
/** Follows a running job to its end: each result wait is bounded. */
async function settle(call, tool, reply, extra = {}) {
  while (reply.state === "running")
    reply = await call(tool, { jobId: reply.jobId, wait: true, ...extra });
  return reply;
}
async function session(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-links-"));
  let client;
  try {
    await initializeWorkspace(root, "MCP links");
    for (const [path, text] of Object.entries(sources))
      await writeFile(join(root, path), text);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli/main.js"), "mcp", root],
      stderr: "pipe",
      env: { ...process.env },
    });
    client = new Client({
      name: "links-agent",
      title: "Links agent",
      version: "1",
    });
    await client.connect(transport);
    const raw = async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(
        Buffer.byteLength(JSON.stringify(r)) <= 65536 ||
          !["requirement_links", "link_result"].includes(name),
      );
      return r;
    };
    const call = async (name, args) => {
      const r = await raw(name, args);
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return r.structuredContent;
    };
    const link = async (action, args = {}) => {
      const first = await call("requirement_links", { action, ...args });
      return settle(call, "link_result", first, {
        section: args.section ?? "items",
        limit: args.limit ?? 20,
      });
    };
    await run({ root, client, transport, raw, call, link });
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
}

/** A server started in `src/` before the project above it is initialised,
 * then a record created at the root and edited outside Pymtheg: the
 * subdirectory server's read shows the edit, as a root server's does. */
async function subdirectoryReadSeesOutsideEdit() {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-subdir-"));
  const clients = [];
  const connect = async (dir) => {
    const client = new Client({ name: "subdir-agent", version: "1" });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", dir],
        stderr: "pipe",
        env: { ...process.env },
      }),
    );
    return async (args, name = "plan_versions") => {
      const r = await client.callTool({ name, arguments: args });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return r.structuredContent;
    };
  };
  try {
    await mkdir(join(root, "src"));
    const inSrc = await connect(join(root, "src"));
    await initializeWorkspace(root, "MCP subdirectory");
    const atRoot = await connect(root);
    await atRoot({
      action: "start",
      id: "v0",
      items: [{ item: "S1", title: "Original title" }],
    });
    // read_architecture, its store already open, loads the edit first
    // too: the new title, under the revision that loaded it.
    const record = () =>
      atRoot({ section: "record", id: "plan:S1" }, "read_architecture");
    const before = await record();
    const file = join(root, ".pymtheg/design/plan/records/S1.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        '"title": "Original title"',
        '"title": "Edited title"',
      ),
    );
    const after = await record();
    assert.equal(after.data.title, "Edited title");
    assert.notEqual(after.revision, before.revision);
    // The subdirectory server reads the project above it, as plan_versions
    // does.
    assert.equal(
      (await inSrc({ section: "record", id: "plan:S1" }, "read_architecture"))
        .data.title,
      "Edited title",
    );
    const shown = await inSrc({ action: "item", item: "S1" });
    const writer = await atRoot({ action: "item", item: "S1" });
    for (const read of [shown, writer]) {
      assert.equal(read.title, "Edited title");
      assert.equal(read.revision, after.revision);
    }
    assert.equal(writer.contentHash, shown.contentHash);
    await atRoot({
      action: "plan",
      items: [{ item: "S1", expectedHash: writer.contentHash, note: "First" }],
    });
    const current = await atRoot({ action: "item", item: "S1" });
    assert.equal(current.note, "First");
    // Only the root client can write. Submit the subdirectory reader's old copy.
    const stale = await clients[1].callTool({
      name: "plan_versions",
      arguments: {
        action: "plan",
        items: [
          { item: "S2", title: "Other edit" },
          { item: "plan:S1", expectedHash: shown.contentHash, note: "Second" },
        ],
      },
    });
    assert.equal(stale.structuredContent.error.code, "record-conflict");
    assert.deepEqual(stale.structuredContent.conflict, {
      item: "S1",
      currentHash: current.contentHash,
      attemptedFields: ["note"],
    });
    assert.equal(
      (await inSrc({ action: "item", item: "S1" })).revision,
      current.revision,
    );
  } finally {
    for (const client of clients) await client.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("real stdio links: Go/Rust/TS edit-check-refresh; rename suggestions, failures, move confirmation, queries, history and graph rebuild", async () =>
  session(async ({ root, link, call, raw }) => {
    const graph = async (action, query) => {
      const first = await call("code_graph", {
        action,
        ...(query ? { query } : {}),
      });
      return settle(call, "graph_result", first);
    };
    assert.equal((await graph("index")).summary.sync.complete, true);
    // Planning writes land in call order: a version planned right after a
    // requirement (its reply not awaited) finds the requirement.
    const [created, version] = await Promise.all([
      call("requirement_links", {
        action: "requirement",
        id: "R0",
        title: "Created first",
      }),
      call("plan_versions", {
        action: "start",
        id: "v0",
        title: "First",
        items: [
          { item: "R0" },
          {
            item: "N0",
            title: "Planned over MCP",
            note: "A".repeat(33_000),
            kind: "decision",
            owner: "design",
          },
        ],
      }),
    ]);
    assert.equal(created.items[0].id, "plan:R0");
    assert.equal(version.error, undefined, JSON.stringify(version.error));
    const decisions = await call("plan_versions", {
      action: "next",
      work: "decide",
      owner: "design",
    });
    assert.deepEqual(
      decisions.items.map((r) => [r.item, r.work, r.owner]),
      [["N0", "decide", "design"]],
    );
    assert.deepEqual(decisions.all, { total: 2, ready: 2 });
    assert.match(decisions.next, /accepted/);
    // An oversized read can be followed at the same revision.
    const large = (await raw("plan_versions", { action: "item", item: "N0" }))
      .structuredContent;
    assert.equal(large.error.code, "response-too-large");
    assert.equal(large.recordRead.revision, version.revision);
    assert.equal(
      (await call("read_architecture", large.recordRead)).data.detail.length,
      33_000,
    );
    // A repeated ID must not overwrite the first edit or save its neighbours.
    const duplicate = await raw("plan_versions", {
      action: "plan",
      items: [
        { item: "N0", note: "Other edit" },
        { item: "R0", note: "First edit" },
        { item: "plan:R0", note: "Second edit" },
      ],
    });
    assert.deepEqual(duplicate.structuredContent.items, ["R0"]);
    assert.match(
      duplicate.structuredContent.error.message,
      /items\[1\].*items\[2\]/,
    );
    // With no code links or planned locations, status reads no code, so it
    // neither syncs the graph nor waits for one.
    const unchanged = await call("plan_versions", {});
    assert.equal(unchanged.graphUpdate, undefined);
    assert.equal(unchanged.revision, version.revision);
    // Drift with nothing compared claims no agreement.
    assert.match(
      (await call("plan_versions", { action: "drift" })).next,
      /^Nothing could be compared yet/,
    );
    // A drop, carry or replan names the entry a status row showed; a
    // changed entry is refused with advice to read it again.
    const row = version.version.items.find((i) => i.item === "R0");
    const staleEntry = await raw("plan_versions", {
      action: "drop",
      item: "R0",
      expectedEntry: "0".repeat(16),
    });
    assert.equal(staleEntry.structuredContent.error.code, "entry-changed");
    assert.match(
      staleEntry.structuredContent.error.action,
      /read plan_versions status again/,
    );
    const replanned = await call("plan_versions", {
      action: "replan",
      item: "R0",
      expectedEntry: row.entry,
    });
    assert.equal(replanned.error, undefined, JSON.stringify(replanned));
    // The revision says where it was made.
    const summary = await call("read_architecture", { section: "summary" });
    // An empty revision means the active one, as leaving it out does.
    assert.deepEqual(
      await call("read_architecture", { section: "summary", revision: "" }),
      summary,
    );
    assert.equal(
      summary.revisions[0].source,
      "Saved by Links agent over MCP (plan_versions)",
    );
    // remove deletes a record nothing depends on, as the CLI does.
    const removed = await call("plan_versions", {
      action: "remove",
      item: "N0",
    });
    assert.equal(removed.removed, "N0", JSON.stringify(removed));
    const ids = [];
    for (const [i, path, selector] of [
      [1, "a.go", "SaveGo"],
      [2, "a.rs", "save_rs"],
      [3, "a.ts", "SaveTS"],
    ]) {
      const requirement = await link("requirement", {
        id: `R${i}`,
        title: `Store values ${i}`,
      });
      assert.equal(requirement.items[0].id, `plan:R${i}`);
      const selected = await graph("symbol", selector);
      const ref = selected.items[0].ref;
      assert.match(ref, /^symbol:[0-9a-f]{64}$/);
      const added = await link("add", { record: `R${i}`, selector: ref });
      assert.equal(added.items[0].symbol.ref, ref);
      assert.equal(added.summary.status, "created");
      assert.equal(added.progress.phase, "complete");
      const id = added.items[0].id;
      ids.push(id);
      assert.match(added.items[0].symbol.ref, /^symbol:[0-9a-f]{64}$/);
      assert.equal((await link("check")).summary.passed, true);
      let text = sources[path].replace("n + 1", "n + 2");
      await writeFile(join(root, path), text);
      if (path === "a.ts") {
        const stale = await link("check", { noSync: true });
        assert.equal(stale.summary.passed, false);
        assert.equal(stale.summary.verificationComplete, false);
        assert.ok(stale.summary.graph.staleFiles.includes(path));
      }
      const changed = await link("check");
      assert.equal(changed.summary.passed, false);
      assert.equal(changed.items[0].id, id);
      assert.equal(changed.items[0].state, "changed");
      assert.ok(changed.items[0].differs.includes("body"));
      assert.match(changed.items[0].next, /Review/);
      assert.equal(
        (await link("refresh", { link: id })).summary.status,
        "refreshed",
      );
      assert.equal((await link("check")).summary.passed, true);
      // Renamed, broken and refused handling is the same for every language.
      if (path !== "a.ts") continue;
      const renamed = text.replaceAll(selector, selector + "Renamed");
      await writeFile(join(root, path), renamed);
      const missing = await link("check");
      assert.equal(missing.items[0].state, "missing");
      assert.ok(
        missing.items[0].suggestions.some(
          (s) => s.name === selector + "Renamed",
        ),
      );
      assert.equal(
        (await link("refresh", { link: id })).summary.status,
        "refused",
      );
      await writeFile(join(root, path), "this is { broken code\n");
      const broken = await link("check");
      assert.equal(broken.summary.passed, false);
      assert.equal(broken.summary.verificationComplete, false);
      assert.equal(broken.items[0].state, "unverifiable");
      assert.equal(broken.items[0].unverifiableFile.path, path);
      assert.equal(broken.failedFiles.items[0].path, path);
      const refused = await link("add", {
        record: `R${i}`,
        selector: path + ":1",
      });
      assert.notEqual(refused.summary.status, "created");
      assert.equal(refused.failedFiles.items[0].path, path);
      await writeFile(join(root, path), text);
      assert.equal((await link("check")).summary.passed, true);
    }
    await writeFile(join(root, "ambiguous.rs"), "pub fn Same() {}\n");
    await writeFile(join(root, "ambiguous.ts"), "export function Same() {}\n");
    const ambiguous = await link("add", {
      record: "R1",
      selector: "Same",
    });
    assert.equal(ambiguous.summary.status, "ambiguous-selector");
    assert.equal(ambiguous.total, 2);
    assert.ok(ambiguous.items.every((m) => m.path && m.line));
    assert.equal((await link("list")).total, 3);
    // Without auto-sync a change checks files; a status reads the graph as
    // indexed only when its sync finished.
    const planned = await call("plan_versions", {
      action: "plan",
      limit: 2,
      items: [
        { item: "R1" },
        { item: "W1", title: "Whole", owner: "integration" },
        {
          item: "W2",
          title: "Clause",
          parent: "W1",
          connections: [{ kind: "depends-on", to: "W1" }],
        },
      ],
    });
    assert.equal(planned.graph.asIndexed, undefined, JSON.stringify(planned));
    // The whole waits for its part. The new dependency back to the
    // whole blocks both, even though the part is on the second page.
    assert.deepEqual(planned.receipt.dependencyCycle, {
      edge: { from: "W2", to: "W1", because: "depends-on" },
      path: ["W2", "W1", "W2"],
      omitted: 0,
    });
    const disconnected = await call("plan_versions", {
      action: "plan",
      items: [{ item: "W2", disconnect: [{ kind: "depends-on", to: "W1" }] }],
    });
    assert.equal(disconnected.receipt.dependencyCycle, undefined);
    const more = await call("plan_versions", planned.receipt.next);
    assert.deepEqual(
      more.receipt.dependencyCycle,
      planned.receipt.dependencyCycle,
    );
    assert.equal(more.receipt.revision, planned.revision);
    assert.equal(more.receipt.next, null);
    assert.deepEqual(
      [...planned.receipt.items, ...more.receipt.items].map((r) => [
        r.item,
        r.created,
        r.changed,
      ]),
      [
        ["R1", false, []],
        ["W1", true, ["title", "owner"]],
        ["W2", true, ["title", "parent", "connections"]],
      ],
    );
    // Restricting the queue cannot release a wait on another owner's work.
    const integration = await call("plan_versions", {
      action: "next",
      owner: "integration",
    });
    assert.deepEqual(
      [
        integration.total,
        integration.ready,
        integration.items[0].waitsFor[0].item,
      ],
      [1, 0, "W2"],
    );
    assert.match(integration.next, /without work or owner filters/);
    // Same revision and count, different work: a bare offset would skip
    // the second record after the first is exchanged for a later one.
    const scope = (action, item) => call("plan_versions", { action, item });
    const disabled = await call("plan_versions", {
      action: "disable",
      item: "plan:W2",
      limit: 1,
      toBuildOnly: true,
    });
    assert.equal(disabled.version.items[0].item, "R0");
    assert.equal(disabled.version.nextOffset, 1);
    const saved = disabled.receipt.items[0];
    assert.equal(saved.item, "W2");
    assert.equal(saved.state, "disabled");
    const workPage = await call("plan_versions", {
      toBuildOnly: true,
      limit: 1,
    });
    const order = await call("plan_versions", {
      action: "next",
      work: "implement",
      limit: 1,
    });
    assert.equal(order.nextPage.work, "implement");
    assert.equal(
      (await raw("plan_versions", { ...order.nextPage, work: "decide" }))
        .structuredContent.error.code,
      "version-changed",
    );
    assert.equal(
      (await call("plan_versions", workPage.nextPage)).version.items[0].item,
      "R1",
    );
    await scope("disable", "R0");
    const swapped = await call("plan_versions", {
      action: "select",
      item: "W2",
      expectedEntry: saved.entry,
    });
    assert.equal(swapped.receipt.items[0].state, "planned");
    assert.equal(swapped.revision, workPage.revision);
    assert.equal(swapped.version.toBuildTotal, workPage.version.itemsTotal);
    for (const args of [workPage.nextPage, order.nextPage]) {
      const reply = await raw("plan_versions", args);
      assert.equal(reply.structuredContent.error.code, "version-changed");
    }
    await scope("select", "R0");
    const status = await call("plan_versions", {});
    // A read checks the design folder once per call, and still sees a
    // change made to it outside Pymtheg (a pull) since the last call.
    const clauseFile = join(root, ".pymtheg/design/plan/records/W2.json");
    await writeFile(
      clauseFile,
      (await readFile(clauseFile, "utf8")).replace(
        '"title": "Clause"',
        '"title": "Clause changed outside"',
      ),
    );
    assert.equal(
      (await call("plan_versions", {})).version.items.find(
        (i) => i.item === "W2",
      ).title,
      "Clause changed outside",
    );
    // So does a server started in a subdirectory before the project was
    // initialised: its read checks the folder of the project it reads.
    await subdirectoryReadSeesOutsideEdit();
    // A record made of parts names, over MCP too, the parts it waits on.
    const whole = status.version.items.find((i) => i.item === "W1");
    assert.deepEqual(
      [whole.missingParts?.map((p) => p.item), whole.missingPartsTotal],
      [["W2"], 1],
    );
    assert.equal(
      status.graph.asIndexed === true,
      status.graphUpdate.state === "updated",
      JSON.stringify(status),
    );
    const one = await link("list", { record: "R1", limit: 1 });
    assert.equal(one.total, 1);
    assert.equal((await link("list", { symbol: "SaveGo" })).total, 1);
    assert.equal((await link("list", { file: "a.go" })).total, 1);
    const touched = await link("requirements_for", {
      symbol: "SaveGo",
      impact: true,
    });
    assert.ok(
      touched.items.some((r) => r.record === "plan:R1" && r.via === "direct"),
    );
    assert.equal(
      (await link("requirements_for", { file: "a.ts" })).items[0].record,
      "plan:R3",
    );
    const paged = await link("list", { limit: 1 });
    assert.equal(paged.truncated, true);
    assert.equal(paged.total, 3);
    const next = await call("link_result", {
      jobId: paged.jobId,
      offset: paged.nextOffset,
      limit: 1,
    });
    assert.equal(next.offset, 1);
    await rename(join(root, "a.go"), join(root, "moved.go"));
    const moved = await link("check");
    assert.equal(moved.items[0].state, "moved");
    assert.equal(moved.summary.passed, false);
    assert.equal(
      (await link("check", { allowMoved: true })).summary.passed,
      true,
    );
    assert.equal(
      (await link("refresh", { link: ids[0] })).summary.status,
      "refreshed",
    );
    const history = await link("history");
    const own = history.items.filter((e) => e.link === ids[0]);
    assert.equal(own[0].symbol.path, "a.go");
    assert.equal(own.at(-1).symbol.path, "moved.go");
    assert.ok(own.every((e) => e.pathKnown));
    await rm(join(root, ".pymtheg", "rebuildable"), {
      recursive: true,
      force: true,
    });
    const rebuilt = await link("check");
    assert.equal(rebuilt.summary.passed, true);
    assert.deepEqual(rebuilt.items.map((i) => i.id).sort(), ids.slice().sort());
    // A remove names the target the list showed; a changed link is kept.
    const shown = (await link("list", { file: "a.ts" })).items[0];
    const stale = await raw("requirement_links", {
      action: "remove",
      link: ids[2],
      expectedTarget: "0".repeat(64),
    });
    assert.equal(stale.structuredContent.error.code, "link-changed");
    assert.match(stale.structuredContent.error.action, /list it again/);
    await link("remove", { link: ids[2], expectedTarget: shown.target });
    // Candidates come from a record's words, with the words that matched.
    // Test code (by its language's rule) and a data member match more
    // words, but do not implement a requirement: they rank after.
    await writeFile(
      join(root, "save_value_test.go"),
      "package p\nfunc TestSaveValue() {}\n",
    );
    await writeFile(
      join(root, "limits.go"),
      "package p\nvar SaveValueLimit = 3\n",
    );
    await graph("index");
    await link("requirement", { id: "R9", title: "Save a value" });
    const candidates = (await link("candidates", { record: "R9" })).items[0];
    assert.equal(candidates.clear, false);
    // Equal scores, in a stable order: by path (a.go was moved to moved.go).
    assert.deepEqual(
      candidates.candidates.map((c) => [c.identity, c.reason]),
      [
        ["save_rs", "its name has save"],
        ["SaveTS", "its name has save"],
        ["SaveGo", "its name has save"],
        ["TestSaveValue", "its name has value, save; its path has value, save"],
        ["SaveValueLimit", "its name has value, save"],
      ],
    );
    // A record whose note names the code exactly points to it.
    await link("requirement", {
      id: "R13",
      title: "Limitations of totals",
      text: "Implemented by CallerGo.",
    });
    const wrapper = (await link("candidates", { record: "R13" })).items[0];
    assert.equal(wrapper.clear, true);
    const named = wrapper.candidates[0];
    // The reason has the word as the code has it.
    assert.equal(
      wrapper.candidates.find((c) => c.identity === "SaveValueLimit").reason,
      "its name has limit; its path has limit",
    );
    assert.deepEqual(
      [named.identity, named.named, named.reason],
      ["CallerGo", true, "the record names it; its name has caller"],
    );
    // A record that calls a linked one is near that code's callers, even
    // with no word in common.
    const callsR1 = await call("plan_versions", {
      action: "plan",
      items: [
        {
          item: "R10",
          title: "Zzz tally",
          connections: [{ kind: "calls", to: "R1" }],
        },
      ],
    });
    assert.equal(callsR1.error, undefined, JSON.stringify(callsR1.error));
    const near = (await link("candidates", { record: "R10" })).items[0];
    assert.deepEqual(
      near.candidates.map((c) => [c.identity, c.near]),
      [["CallerGo", "near R1's linked code (calls it)"]],
    );
    // A planned item can name its code: created and linked in one change,
    // or, when a selector is refused, neither.
    const functionDesign = {
      inputs: "An integer",
      outputs: "The next integer",
    };
    const withCode = await call("plan_versions", {
      action: "plan",
      limit: 1,
      items: [
        {
          item: "R11",
          title: "Calls the Go save",
          kind: "function",
          functionDesign,
          code: ["CallerGo"],
        },
      ],
    });
    assert.deepEqual(
      (await call("plan_versions", { action: "item", item: "R11" }))
        .functionDesign,
      functionDesign,
    );
    assert.deepEqual(withCode.receipt.items[0].code, { ok: 1 });
    assert.deepEqual(
      withCode.version.items
        .find((i) => i.item === "R11")
        .code.map((c) => c.identity),
      ["CallerGo"],
    );
    // A record names tickets, and is found by one. That is no change of what
    // it says: its code asks for no review.
    const naming = (item, more) =>
      call("plan_versions", { action: "plan", items: [{ item, ...more }] });
    const withTickets = await naming("R11", { tickets: ["SHOP-142", "#7"] });
    assert.deepEqual(withTickets.receipt.items[0].changed, ["tickets"]);
    await naming("R11", { tickets: ["shop-142"], dropTickets: ["#7"] });
    const byTicket = await call("plan_versions", {
      action: "item",
      item: "shop-142",
    });
    assert.deepEqual(
      [byTicket.item, byTicket.tickets, byTicket.code.map((c) => c.state)],
      ["R11", ["SHOP-142"], ["ok"]],
    );
    await naming("R10", { tickets: ["SHOP-142"] });
    for (const [asked, says] of [
      [
        { action: "item", item: "SHOP-142" },
        /^2 records name the ticket SHOP-142: R10 Zzz tally; R11 Calls the/,
      ],
      [
        { action: "plan", items: [{ item: "R10", dropTickets: ["#7"] }] },
        /^R10 does not name the ticket #7\. Nothing was saved\.$/,
      ],
    ])
      assert.match(
        (await raw("plan_versions", asked)).structuredContent.error.message,
        says,
      );
    // A comma parts two names wherever they are typed.
    const twoInOne = await raw("plan_versions", {
      action: "plan",
      items: [{ item: "R10", tickets: ["A-1,A-2"] }],
    });
    assert.match(
      twoInOne.content[0].text,
      /without spaces or commas, such as SHOP-142/,
    );
    const refusedCode = await raw("plan_versions", {
      action: "plan",
      items: [{ item: "R12", title: "Nowhere", code: ["NoSuchSymbol"] }],
    });
    assert.equal(refusedCode.structuredContent.error.code, "code-refused");
    assert.equal(
      (await raw("plan_versions", { action: "item", item: "R12" }))
        .structuredContent.error.code,
      "item-not-found",
    );
    // A batch add writes every pair, or none when one is refused.
    const batch = await link("add", {
      links: [
        { record: "R9", selector: "SaveGo" },
        { record: "R9", selector: "CallerGo" },
      ],
    });
    assert.deepEqual(
      [batch.summary.status, batch.items.map((i) => i.status)],
      ["created", ["created", "created"]],
    );
    const refusedBatch = await link("add", {
      links: [
        { record: "R9", selector: "SaveTS" },
        { record: "R9", selector: "NoSuchSymbol" },
      ],
    });
    assert.deepEqual(
      [refusedBatch.summary.status, refusedBatch.items.map((i) => i.status)],
      ["refused", ["not-written", "selector-not-found"]],
    );
    assert.equal((await link("list", { record: "R9" })).total, 2);
    // Drift says what to do next and offers one plan change; sent, its
    // answer gives the drift left. R9 and R11 call into R1's code.
    const drift = await call("plan_versions", { action: "drift" });
    const unplanned = drift.unplanned.find(
      (u) => u.from === "plan:R11" && u.to === "plan:R1",
    );
    assert.match(
      unplanned.next,
      /plan the connection \(calls; it is in the offered change\)/,
    );
    assert.ok(
      drift.fix.items.some(
        (i) =>
          i.item === "R11" &&
          i.connections.some((c) => c.kind === "calls" && c.to === "R1"),
      ),
      JSON.stringify(drift.fix),
    );
    const fixed = await call("plan_versions", {
      action: "plan",
      items: drift.fix.items,
    });
    assert.deepEqual(fixed.driftAfter, {
      unplanned: 0,
      missing: 0,
      unconfirmed: 0,
    });
    // Code planned at a place it was not written (a.go moved to moved.go)
    // is still proposed, and one change links every proposal.
    await call("plan_versions", {
      action: "plan",
      items: [
        {
          item: "R14",
          title: "Call the Go save",
          kind: "function",
          location: { path: "a.go", symbol: "CallerGo" },
        },
      ],
    });
    const proposing = await call("plan_versions", { action: "status" });
    assert.match(
      proposing.version.items.find((i) => i.item === "R14").proposedLink.reason,
      /^Moved\? Planned as CallerGo in a\.go/,
    );
    // Candidates know the planned location too.
    const located = (await link("candidates", { record: "R14" })).items[0]
      .candidates[0];
    assert.deepEqual(
      [located.identity, located.planned],
      ["CallerGo", "named as planned"],
    );
    // With no record, the first 100 records with no link are ranked, in
    // plan order; the last page's nextAfter ranks the next ones.
    await call("plan_versions", {
      action: "plan",
      items: Array.from({ length: 120 }, (_, i) => ({
        item: `B${i}`,
        title: `Save value ${i}`,
      })),
    });
    const first = await link("candidates");
    assert.equal(first.total, 100);
    assert.equal(first.summary.nextAfter, undefined);
    // A page cut to fit the response bound says so.
    const cut = await call("link_result", { jobId: first.jobId, limit: 100 });
    assert.equal(cut.limitReduced.asked, 100);
    assert.equal(cut.items.length, cut.limitReduced.given);
    // The last page carries it.
    let tail = await call("link_result", { jobId: first.jobId, offset: 80 });
    while (tail.nextOffset !== null)
      tail = await call("link_result", {
        jobId: first.jobId,
        offset: tail.nextOffset,
      });
    const { nextAfter } = tail.summary;
    assert.match(nextAfter, /^\d+:plan:/);
    const second = await link("candidates", { after: nextAfter });
    assert.equal(second.total, Math.min(100, first.summary.recordsLeft));
    assert.equal(
      second.summary.recordsLeft,
      first.summary.recordsLeft - second.total,
    );
    assert.ok(!first.items.some((i) => i.id === second.items[0].id));
    // A cursor whose record is gone resumes after its place in plan order;
    // one that is not a cursor is refused with the way to start again.
    const gone = nextAfter.replace(/:plan:.*/, ":plan:Gone");
    assert.equal(
      (await link("candidates", { after: gone })).items[0].id,
      second.items[0].id,
    );
    await assert.rejects(
      link("candidates", { after: "B3" }),
      /without after to start again/,
    );
    const accepted = await call("plan_versions", proposing.acceptProposals);
    assert.equal(
      accepted.version.items.find((i) => i.item === "R14").state,
      "built",
    );
    const unlinked = await link("unlinked", { symbols: true });
    assert.ok(unlinked.items.some((i) => i.id === "plan:R3"));
    const syms = await call("link_result", {
      jobId: unlinked.jobId,
      section: "symbols",
    });
    assert.ok(syms.items.some((s) => s.name === "SaveTS"));
    const conflict = await raw("requirement_links", {
      action: "requirement",
      id: "R1",
      title: "Conflict",
    });
    assert.equal(conflict.isError, true);
    assert.equal(conflict.structuredContent.error.code, "record-conflict");
    // An ID that is already used needs a different request, not a retry.
    assert.equal(conflict.structuredContent.error.retryable, false);
    // Finishing still confirms the new version when its full page cannot fit.
    const finished = await call("plan_versions", {
      action: "finish",
      version: "v0",
      next: { id: "v1", note: "計画".repeat(4500) },
      rest: "carry",
      limit: 100,
    });
    assert.equal(finished.version.id, "v1");
    assert.ok(finished.version.progress.planned > 0);
    assert.ok(finished.leftOpen.drift);
  }));

test("MCP impact names candidate callers it did not follow, and does not promote them; check_design's first response has bounded actionable findings with a read_run continuation; graph and requirement-link selectors and file queries preview the requested failed file first", async () =>
  session(async ({ root, link, call, raw }) => {
    {
      await writeFile(
        join(root, "a.go"),
        "package p\ntype Putter interface{ Put() }\ntype A struct{}\nfunc (A) Put() {}\ntype B struct{}\nfunc (B) Put() {}\nfunc Use(p Putter) { p.Put() }\n",
      );
      await link("requirement", { id: "CALLER", title: "Caller requirement" });
      await link("add", { record: "CALLER", selector: "Use" });
      const impact = await link("requirements_for", {
        symbol: "(A).Put",
        impact: true,
      });
      assert.equal(impact.summary.impactIncomplete, true);
      assert.equal(impact.summary.impactWithheld, false);
      assert.ok(impact.summary.notFollowedCount >= 1);
      assert.ok(!impact.items.some((r) => r.record === "plan:CALLER"));
      const skipped = await call("link_result", {
        jobId: impact.jobId,
        section: "not_followed",
      });
      assert.ok(
        skipped.items.some(
          (s) =>
            s.identity === "Use" &&
            ["candidate", "possible"].includes(s.certainty),
        ),
      );
    }
    // check_design's first response includes bounded actionable findings.
    {
      await writeFile(
        join(root, "bad.pym"),
        Array.from(
          { length: 35 },
          (_, i) => `flow broken${i}(n: Nat) -> Nat { return n - 1; }`,
        ).join("\n"),
      );
      const reply = await raw("check_design", { file: "bad.pym" });
      assert.equal(reply.isError, undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(reply)) <= 262144);
      const first = reply.structuredContent;
      assert.ok(first.findings.errors > 0);
      assert.ok(
        first.findings.items.length > 0 && first.findings.items.length <= 10,
      );
      assert.ok(first.findings.total > first.findings.items.length);
      assert.equal(first.findings.truncated, true);
      assert.equal(first.findings.nextOffset, first.findings.items.length);
      assert.ok(
        first.findings.items.some(
          (f) =>
            f.code === "T002" &&
            f.message &&
            f.why &&
            f.nextStep &&
            f.location.file === "bad.pym",
        ),
      );
      const more = await call("read_run", {
        runId: first.runId,
        section: "findings",
        offset: first.findings.nextOffset,
        limit: 10,
      });
      assert.ok(more.items.length > 0);
    }
    // Selectors and file queries preview the requested failed file first.
    {
      for (const file of ["a-broken.go", "z-broken.go"])
        await writeFile(join(root, file), "package p\nfunc broken( {\n");
      for (const [action, query] of [
        ["file", "z-broken.go"],
        ["symbol", "z-broken.go:2"],
        ["callers", "z-broken.go:2"],
      ]) {
        const first = await call("code_graph", { action, query });
        const answer = await settle(call, "graph_result", first);
        assert.equal(answer.failedFiles.total, 2);
        assert.equal(answer.failedFiles.items[0].path, "z-broken.go");
      }
      await link("requirement", {
        id: "BROKEN",
        title: "Must name targeted broken file",
      });
      const refused = await link("add", {
        record: "BROKEN",
        selector: "z-broken.go:2",
      });
      assert.notEqual(refused.summary.status, "created");
      assert.equal(refused.failedFiles.items[0].path, "z-broken.go");
      const filtered = await link("list", { file: "z-broken.go" });
      assert.equal(filtered.failedFiles.items[0].path, "z-broken.go");
    }
  }));

test("MCP Go toolchain decisions/state/warnings agree with CLI JSON", async () =>
  session(async ({ root, call, link }) => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const run = promisify(execFile);
    // D22 (C-44): the route runs on this machine's trusted answer, given
    // over MCP by the tool for it alone.
    assert.equal(
      (await call("answer_trust", { answer: "trusted" })).trust,
      "trusted",
    );
    const answered = await call("code_graph", { action: "status" });
    assert.equal(answered.summary.trust, "trusted");
    const graph = async (action, query, extra = {}) => {
      const first = await call("code_graph", {
        action,
        ...(query ? { query } : {}),
        ...extra,
      });
      return settle(call, "graph_result", first, {
        section: extra.section ?? "answer",
      });
    };
    const index = await graph("index");
    assert.equal(
      index.summary.toolchain.go.state,
      "used",
      JSON.stringify(index.summary),
    );
    const mcp = await graph("callees", "CallerGo", { section: "links" });
    const cli = JSON.parse(
      (
        await run(
          process.execPath,
          [
            resolve("dist/cli/main.js"),
            "graph",
            "callees",
            "CallerGo",
            "--root",
            root,
            "--json",
          ],
          { maxBuffer: 1024 * 1024 },
        )
      ).stdout,
    );
    // MCP carries the route's state and counts; the cache key and probe are
    // in section detail.
    assert.equal(mcp.summary.toolchain.go.state, cli.toolchain.go.state);
    assert.equal(
      mcp.summary.toolchain.go.upgradedLinks,
      cli.toolchain.go.upgradedLinks,
    );
    assert.equal(mcp.summary.toolchain.go.key, undefined);
    assert.equal(mcp.summary.toolchain.detailRef, "toolchain");
    assert.ok(cli.data.links.some((l) => l.decidedBy === "toolchain"));
    for (const l of cli.data.links) {
      const row = mcp.items.find((r) => r.ref === l.id);
      assert.ok(row);
      assert.equal(row.certainty, l.certainty);
      assert.equal(row.decidedBy, l.decidedBy);
    }
    const stale = await graph("callees", "CallerGo", {
      noSync: true,
      section: "warnings",
    });
    const raw = JSON.parse(
      (
        await run(
          process.execPath,
          [
            resolve("dist/cli/main.js"),
            "graph",
            "callees",
            "CallerGo",
            "--root",
            root,
            "--no-sync",
            "--json",
          ],
          { maxBuffer: 1024 * 1024 },
        )
      ).stdout,
    );
    assert.equal(stale.summary.toolchain.go.state, raw.toolchain.go.state);
    assert.ok(
      raw.warnings.some((w) => w.code === "toolchain-inputs-not-rechecked"),
    );
    assert.ok(
      stale.summary.warnings.includes("toolchain-inputs-not-rechecked"),
    );
    assert.ok(
      stale.items.some((w) => w.code === "toolchain-inputs-not-rechecked"),
    );
    // A link check on this trusted project passes: that warning only informs,
    // so it is shown without blocking (an incomplete, failed or stale graph
    // still blocks, as the first test checks).
    await link("requirement", { id: "R9", title: "Calls Go" });
    await link("add", { record: "R9", selector: "CallerGo" });
    const checked = await link("check", { noSync: true });
    assert.equal(checked.summary.passed, true, JSON.stringify(checked.summary));
    assert.ok(
      checked.summary.graph.warnings.some((w) =>
        w.startsWith("toolchain-inputs-not-rechecked"),
      ),
      JSON.stringify(checked.summary.graph),
    );
  }));

test("two stdio servers indexing the same project return completion or actionable retry, then recover", async () =>
  session(async ({ root, client, call }) => {
    const second = new Client({ name: "second-agent", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli/main.js"), "mcp", root],
      env: { ...process.env },
      stderr: "pipe",
    });
    try {
      await second.connect(transport);
      // Jobs belong to one connection, including after a bounded wait expires.
      const index = async (server) => {
        let reply = await server.callTool({
          name: "code_graph",
          arguments: { action: "index", wait: false },
        });
        while (reply.structuredContent.state === "running")
          reply = await server.callTool({
            name: "graph_result",
            arguments: { jobId: reply.structuredContent.jobId, wait: true },
          });
        return reply;
      };
      const replies = await Promise.all([index(client), index(second)]);
      for (const r of replies)
        if (r.isError) {
          assert.equal(
            r.structuredContent.error.retryable,
            true,
            JSON.stringify(r),
          );
          assert.match(r.structuredContent.error.action, /retry/i);
          assert.doesNotMatch(
            r.structuredContent.error.message,
            /SQLITE|constraint failed/i,
          );
        } else assert.equal(r.structuredContent.state, "complete");
      const recovered = await call("code_graph", {
        action: "symbol",
        query: "SaveGo",
      });
      const answer = await settle(call, "graph_result", recovered);
      assert.equal(answer.summary.sync.complete, true);
      assert.ok(answer.items.length);
    } finally {
      await second.close();
    }
  }));

describe("MCP links", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
