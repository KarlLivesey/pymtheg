// SPDX-License-Identifier: MIT
// Plan items linked to source declarations: what Studio asks a user to look
// at after the sources change, and what a review or a detached link clears.
import test from "node:test";
import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as sourceCatalogues from "../dist/studio/service-source-catalogue.js";
import {
  designIssues,
  keepDesignIssues,
} from "../dist/studio/design-issues.js";
import {
  designsMark,
  sourceAttention,
} from "../dist/studio/service-source-attention.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import { revisionView } from "../dist/studio/service-revision-index.js";

const signal = new AbortController().signal;
async function project(files, run) {
  const root = await mkdtemp(join(tmpdir(), "pym-source-attention-"));
  const service = { current: studio.createStudioService(root) };
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    await run(root, service);
  } finally {
    await studio.close(service.current);
    await rm(root, { recursive: true, force: true });
  }
}
const item = (id, links) => ({
  ...newPlanItem(id),
  title: id,
  acceptance: "Observe the result",
  links,
});

test("where not all designs fit in what is stored, those that are connected do", () => {
  const design = (name, more) =>
    `flow ${name}() -> Bool {\n${'//""""""\n'.repeat(more)}return true; }`;
  const names = ["a", "b", "c"];
  return project(
    Object.fromEntries(names.map((name) => [name + ".pym", design(name, 0)])),
    async (root, { current: service }) => {
      let revision = "";
      const connect = async (id, name) => {
        revision = (
          await studio.savePlanItem(
            service,
            revision,
            item(id, [
              { kind: "depends-on", target: `source:${name}.pym#${name}` },
            ]),
            "Add " + id,
            signal,
          )
        ).id;
        const { text } = await architectureDocument(
          service.architecture,
          revision,
          ".pymtheg-source-contracts.json",
        );
        return JSON.parse(text).entries.map((entry) => entry.name);
      };
      assert.deepEqual(await connect("P1", "a"), names);
      // Another program can begin a plan with a byte order mark.
      revision = (
        await edits.editArchitectureDocument(
          service.architecture,
          revision,
          "design/other.json",
          "\ufeff" +
            JSON.stringify({
              schema: "pymtheg.plan/v1",
              items: [
                item("P3", [{ kind: "depends-on", target: "source:a.pym#a" }]),
              ],
            }),
          "A plan of another program",
          signal,
        )
      ).id;
      for (const name of names)
        await writeFile(join(root, name + ".pym"), design(name, 210_000));
      assert.deepEqual(await connect("P2", "b"), ["a", "b"]);
    },
  );
});

test("source changes, deletions and parse failures each ask for the right attention, and a review clears it", () =>
  project(
    {
      "changed.pym": "flow changed() -> Bool { return true; }",
      "deleted.pym": "flow gone() -> Bool { return true; }",
      "broken.pym": "flow broken() -> Bool { return true; }",
      "pay.pym":
        "flow keep() -> Bool { return true; } flow refund() -> Bool { return false; }",
      "types.pym": "type Money = { amount: Nat };",
      "uses.pym":
        'import "types.pym"; flow use(money: Money) -> Bool { return true; }',
      "quiet.pym": "flow quiet() -> Bool { return true; }",
      // A folder the project reads only where a design names it.
      "vendor/price.pym": "op price() -> Unit stable;",
      "till.pym":
        'import "vendor/price.pym"; flow ring() -> Unit { call price(); }',
      "shop.pym":
        'import "vendor/price.pym"; flow sell() -> Unit { call price(); }',
      "ring-a.pym": "flow first() -> Bool { return true; }",
      "ring-b.pym": "flow second() -> Bool { return true; }",
    },
    async (root, { current: service }) => {
      // What is kept from save to save says what judging all anew does.
      const kept = keepDesignIssues(new DatabaseSync(":memory:"));
      const isKeptRight = (revision, areChanged = false) =>
        queries.architectureWorkIssues(
          service.architecture,
          service.sources,
          revision,
          signal,
          ...[false, undefined, undefined, undefined],
          async (sources, plans) => {
            const found = await sourceAttention(sources, plans, signal),
              mark =
                kept.on && !areChanged ? designsMark(kept.on.read) : undefined;
            assert.deepEqual(
              (await designIssues(kept, sources, plans, mark, signal)).issues,
              found.issues,
            );
            return found;
          },
        );
      let revision = "";
      for (const [id, target] of [
        ["P1", "source:changed.pym#changed"],
        ["P2", "source:deleted.pym#gone"],
        ["P3", "source:broken.pym#broken"],
        ["P4", "source:pay.pym#refund"],
        ["P5", "source:uses.pym#use"],
        ["P6", "source:quiet.pym#quiet"],
        ["P7", "source:ring-a.pym#first"],
        ["P8", "source:ring-b.pym#second"],
        ["P9", "source:shop.pym#sell"],
        ["P10", "source:till.pym#ring"],
      ])
        revision = (
          await studio.savePlanItem(
            service,
            revision,
            item(id, [{ kind: "depends-on", target }]),
            "Add " + id,
            signal,
          )
        ).id;
      assert.deepEqual(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          revision,
          signal,
        ),
        [],
      );
      await isKeptRight(revision);
      // Of two designs that import each other, which one is incomplete rests on
      // what is connected: with one connection off, the other is judged anew.
      for (const [a, b, name] of [
        ["a", "b", "first"],
        ["b", "a", "second"],
      ])
        await writeFile(
          join(root, `ring-${a}.pym`),
          `import "ring-${b}.pym"; flow ${name}() -> Bool { return true; }`,
        );
      await isKeptRight(revision, true);
      const ring = await queries.architectureRecord(
        service.architecture,
        revision,
        "plan:P7",
      );
      revision = (
        await studio.savePlanItem(
          service,
          revision,
          { ...ring.data, links: [] },
          "Take off",
          signal,
          { document: ring.entity.document, originalId: "P7" },
        )
      ).id;
      await isKeptRight(revision);

      // The work page finds the records linked to a source by their edges
      // to one (`edgesWithTargetPrefix`, from the rows' view): the edges
      // `edges()` holds to a source, in its order.
      const { view } = await revisionView(service.architecture, revision);
      assert.ok(view.nativeRows);
      const toSources = view.edgesWithTargetPrefix("source:");
      assert.ok(toSources.length);
      assert.deepEqual(
        toSources,
        [...view.edges()].filter((e) => e.to.startsWith("source:")),
      );

      await writeFile(
        join(root, "changed.pym"),
        "flow changed() -> Bool { return false; }",
      );
      await unlink(join(root, "deleted.pym"));
      await writeFile(join(root, "broken.pym"), "flow broken( {");
      // A renamed declaration is removed, despite the syntax failure elsewhere.
      await writeFile(
        join(root, "pay.pym"),
        "flow keep() -> Bool { return true; } flow refundOnce() -> Bool { return false; }",
      );
      await unlink(join(root, "types.pym"));
      await writeFile(join(root, "shop.pym"), "flow sell() -> Unit { }");
      // The call is still there, and nobody knows of what.
      await writeFile(
        join(root, "till.pym"),
        "flow ring() -> Unit { call price(); }",
      );
      const work = await queries.architectureWork(
        service.architecture,
        service.sources,
        revision,
        signal,
      );
      await isKeptRight(revision, true);
      const kinds = (id) =>
        work
          .filter((w) => w.id === `plan:${id}`)
          .map((w) => w.kind)
          .sort();
      assert.deepEqual(kinds("P1"), ["changed-target"], JSON.stringify(work));
      assert.ok(kinds("P2").includes("broken-link"));
      assert.deepEqual(kinds("P3"), ["unknown-link-review"]);
      assert.ok(kinds("P4").includes("broken-link"));
      assert.ok(!kinds("P4").includes("unknown-link-review"));
      assert.ok(
        work.some(
          (w) =>
            w.id === "plan:P5" &&
            w.kind === "broken-link" &&
            w.target === "source:types.pym#Money",
        ),
      );
      assert.deepEqual(kinds("P6"), []);
      // What is gone is said to be gone, and what is only not used as that.
      for (const [id, target, brief] of [
        [
          "P2",
          "deleted.pym#gone",
          "is linked to gone of deleted.pym, which is not there any more",
        ],
        [
          "P3",
          "broken.pym#broken",
          "the design broken.pym could not be checked",
        ],
        [
          "P5",
          "types.pym#Money",
          "rested on Money of types.pym, which is not there any more",
        ],
        [
          "P9",
          "vendor/price.pym#price",
          "is linked to sell, which no longer uses price of vendor/price.pym",
        ],
        [
          "P10",
          "vendor/price.pym#price",
          "the design till.pym could not be checked in full, in ring",
        ],
      ])
        assert.equal(
          work.find(
            (w) => w.id === `plan:${id}` && w.target === `source:${target}`,
          )?.brief,
          brief,
        );

      const record = await queries.architectureRecord(
        service.architecture,
        revision,
        "plan:P1",
      );
      const snapshot = await sourceCatalogues.capture(service.sources, signal);
      revision = (
        await studio.savePlanItem(
          service,
          revision,
          { ...record.data, sourceReviewSnapshot: snapshot.snapshotId },
          "Review",
          signal,
          { document: record.entity.document, originalId: "P1" },
        )
      ).id;
      const after = await queries.architectureWork(
        service.architecture,
        service.sources,
        revision,
        signal,
      );
      assert.ok(!after.some((w) => w.id === "plan:P1"), JSON.stringify(after));
      await isKeptRight(revision);

      // Lone surrogates, which SQLite stores as U+FFFD, read as a whole
      // read reads them: a prefix ending in one (a link's target starting
      // with an emoji), and two record IDs that differ only in one.
      await writeFile(
        join(root, "\u{1F600}.pym"),
        "flow smile() -> Bool { return true; }",
      );
      revision = (
        await studio.savePlanItem(
          service,
          revision,
          item("S1", [
            { kind: "depends-on", target: "source:\u{1F600}.pym#smile" },
          ]),
          "Add S1",
          signal,
        )
      ).id;
      // Two IDs a planning save refuses as one: added by a document edit.
      const { path, text } = await architectureDocument(
        service.architecture,
        revision,
        (
          await queries.architectureRecord(
            service.architecture,
            revision,
            "plan:S1",
          )
        ).entity.document,
      );
      const plan = JSON.parse(text);
      for (const id of ["R\uD800", "R\uD801"])
        plan.items.push(
          item(id, [{ kind: "depends-on", target: "source:quiet.pym#quiet" }]),
        );
      revision = (
        await edits.editArchitectureDocument(
          service.architecture,
          revision,
          path,
          JSON.stringify(plan, null, 2) + "\n",
          "Add surrogate IDs",
          signal,
        )
      ).id;
      await isKeptRight(revision);
      const { view: later } = await revisionView(
        service.architecture,
        revision,
      );
      for (const prefix of ["source:\uD83D", "source:"])
        assert.deepEqual(
          later.edgesWithTargetPrefix(prefix),
          [...later.edges()].filter((e) => e.to.startsWith(prefix)),
          prefix,
        );
      await writeFile(
        join(root, "quiet.pym"),
        "flow quiet() -> Bool { return false; }",
      );
      // Each of the two records asks for its own review, once.
      const surrogates = (
        await queries.architectureWork(
          service.architecture,
          service.sources,
          revision,
          signal,
        )
      ).filter(
        (w) => w.target === "source:quiet.pym#quiet" && w.id !== "plan:P6",
      );
      assert.equal(surrogates.length, 2, JSON.stringify(surrogates));
      assert.equal(new Set(surrogates.map((w) => w.id)).size, 2);
    },
  ));

test("detaching one source link drops only that link's expectations and keeps the retained broken one", () =>
  project(
    {
      "a.pym":
        "type Customer = { name: String }; flow a(x: Customer) -> Bool { return true; }",
      "b.pym":
        "type Asset = { id: Nat }; flow b(x: Asset) -> Bool { return true; }",
    },
    async (root, service) => {
      const saved = await studio.savePlanItem(
        service.current,
        "",
        item("P", [
          { kind: "supports", target: "source:a.pym#a" },
          { kind: "supports", target: "source:b.pym#b" },
        ]),
        "Plan",
        signal,
      );
      const original = await queries.architectureRecord(
        service.current.architecture,
        saved.id,
        "plan:P",
      );
      await unlink(join(root, "a.pym"));
      const updated = await studio.savePlanItem(
        service.current,
        saved.id,
        {
          ...original.data,
          status: "superseded",
          links: [{ kind: "supports", target: "source:a.pym#a" }],
        },
        "Detach B",
        signal,
        { document: original.entity.document, originalId: "P" },
      );
      await studio.close(service.current);
      service.current = studio.createStudioService(root);
      const { data } = await queries.architectureRecord(
        service.current.architecture,
        updated.id,
        "plan:P",
      );
      const expected = original.data.sourceExpectations;
      assert.deepEqual(Object.keys(data.sourceExpectations).sort(), [
        "source:a.pym#Customer",
        "source:a.pym#a",
      ]);
      assert.equal(
        data.sourceExpectations["source:a.pym#a"],
        expected["source:a.pym#a"],
      );
      const issues = await queries.architectureWork(
        service.current.architecture,
        service.current.sources,
        updated.id,
        signal,
      );
      assert.ok(
        issues.some(
          (i) => i.kind === "broken-link" && i.target === "source:a.pym#a",
        ),
      );
      assert.ok(!issues.some((i) => i.target?.startsWith("source:b.pym#")));
    },
  ));

test("a new source file in nested folders is created only on save, and never outside the project", () =>
  project({}, async (root, { current: service }) => {
    const outside = await mkdtemp(join(tmpdir(), "pym-outside-dir-"));
    try {
      const file = await studio.path(service, "design/core/main.pym", true);
      assert.equal(file, join(root, "design/core/main.pym"));
      await assert.rejects(access(join(root, "design")));
      const source = "flow main() -> Unit { return unit; }\n";
      await studio.save(service, "design/core/main.pym", source, null);
      assert.equal(await readFile(file, "utf8"), source);
      await symlink(outside, join(root, "escape"));
      await assert.rejects(
        studio.save(service, "escape/nested/bad.pym", source, null),
        /outside project root/,
      );
      await assert.rejects(access(join(outside, "nested")));
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  }));
