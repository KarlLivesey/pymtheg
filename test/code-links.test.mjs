// SPDX-License-Identifier: MIT
import { describe, test as nodeTest } from "node:test";

import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkCodeLinks,
  codeLinkDifference,
  codeLinkHistory,
  createCodeLink,
  createCodeLinks,
  createRequirement,
  listCodeLinks,
  refreshCodeLink,
  removeCodeLink,
  linkTargetDigest,
  requirementsFor,
  unlinkedWork,
} from "../dist/architecture/code-links.js";
import {
  planItemDetail,
  plannedAtPath,
  planVersionStatus,
} from "../dist/architecture/plan-versions-store.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  storeCodeLinkRows,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";

import {
  cli,
  pym,
  writer,
  goSource,
  rustSource,
  tsSource,
  copyOf,
  initialized,
  project,
  byIdentity,
} from "./code-links-fixture.ts";

// The tests share no state (each copies its own project), so they run at
// once: the file takes as long as its slowest test, not their sum.
const cases = [];
const test = (...args) => cases.push(args);

test("TypeScript links to nested callbacks and object members keep their declarations after unrelated insertions", async () => {
  const root = await project();
  const options = { root, writer };
  const app = join(root, "ts", "app.ts");
  const member = join(root, "ts", "member.ts");
  const callback = (input) =>
    [
      `  [${input}].map(value => {`,
      "    function helper() { return value; }",
      "    const arrow = () => helper();",
      "    return arrow();",
      "  });",
    ].join("\n");
  const original = callback(10);
  const source = (...callbacks) =>
    ["export function setup() {", ...callbacks, "}"].join("\n");
  const memberSource = [
    "export function make() {",
    "  return { run() { return 7; } };",
    "}",
    "export function run() { return 2; }",
  ].join("\n");
  try {
    await writeFile(app, source(original));
    await writeFile(member, memberSource);
    await createRequirement({ ...options, id: "R1", title: "Callbacks" });
    for (const selector of ["ts/app.ts:3", "ts/app.ts:4", "ts/member.ts:2"])
      assert.equal(
        (await createCodeLink({ ...options, record: "R1", selector })).status,
        "created",
      );
    const locations = async () =>
      (await listCodeLinks(options)).links
        .map(({ link, state, current }) => [
          link.symbol.name,
          state,
          current?.line,
        ])
        .sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(await locations(), [
      ["arrow", "ok", 4],
      ["helper", "ok", 3],
      ["run", "ok", 2],
    ]);
    await writeFile(app, source(callback(20), original));
    await writeFile(
      member,
      "export const earlier = { run() { return 9; } };\n" + memberSource,
    );
    assert.deepEqual(await locations(), [
      ["arrow", "ok", 9],
      ["helper", "ok", 8],
      ["run", "ok", 3],
    ]);
    // The linked callback gone, or present twice: ambiguous, never guessed.
    for (const edited of [source(callback(20)), source(original, original)]) {
      await writeFile(app, edited);
      assert.deepEqual((await locations()).slice(0, 2), [
        ["arrow", "ambiguous", undefined],
        ["helper", "ambiguous", undefined],
      ]);
    }
    // In a minified file they are not in the graph: not known, never missing.
    const more = Array.from(
      { length: 1200 },
      (_, i) => `function f${i}(){g()}`,
    );
    await writeFile(
      app,
      [source(original), ...more].join("").replace(/\n/g, ""),
    );
    assert.deepEqual((await locations()).slice(0, 2), [
      ["arrow", "unverifiable", undefined],
      ["helper", "unverifiable", undefined],
    ]);
    assert.equal(
      (await checkCodeLinks({ ...options, allowMoved: true })).passed,
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("requirement ↔ Go/Rust/TypeScript links: states, rebuild, removal and history", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    // A planning record created without document import.
    const created = await createRequirement({
      root,
      id: "R1",
      title: "Saved values are readable",
      text: "Values written by Save can be found again.",
    });
    assert.equal(created.record.id, "plan:R1");

    // Ambiguous selector: Rust struct Index and TypeScript class Index.
    const ambiguous = await createCodeLink({
      ...options,
      record: "R1",
      selector: "Index",
    });
    assert.equal(ambiguous.status, "ambiguous-selector");
    assert.equal(ambiguous.link, null);
    assert.deepEqual(ambiguous.matches.map((m) => m.language).sort(), [
      "rust",
      "typescript",
    ]);
    assert.equal((await listCodeLinks(options)).links.length, 0);
    assert.equal(
      (await createCodeLink({ ...options, record: "R9", selector: "Save" }))
        .status,
      "record-not-found",
    );

    const go = await createCodeLink({
      ...options,
      record: "R1",
      selector: "Save",
    });
    const rust = await createCodeLink({
      ...options,
      record: "plan:R1",
      selector: "impl Index::lookup",
    });
    const ts = await createCodeLink({
      ...options,
      record: "Saved values are readable",
      selector: "ts/app.ts:1",
    });
    for (const result of [go, rust, ts])
      assert.equal(result.status, "created", result.message);
    assert.deepEqual(
      [go, rust, ts].map((r) => [r.link.symbol.language, r.link.symbol.path]),
      [
        ["go", "gopkg/store.go"],
        ["rust", "rs/src/lib.rs"],
        ["typescript", "ts/app.ts"],
      ],
    );
    assert.equal(
      (await createCodeLink({ ...options, record: "R1", selector: "Save" }))
        .status,
      "already-linked",
    );
    let listed = await listCodeLinks(options);
    assert.deepEqual(
      listed.links.map((r) => r.state),
      ["ok", "ok", "ok"],
    );
    assert.equal((await checkCodeLinks(options)).passed, true);
    assert.equal((await checkCodeLinks(options)).passed, true);

    // Body edit → changed.
    await writeFile(
      join(root, "gopkg", "store.go"),
      goSource.replace("return x + 1", "return x + 2"),
    );
    listed = await listCodeLinks(options);
    assert.equal(byIdentity(listed, "Save").state, "changed");
    assert.deepEqual(byIdentity(listed, "Save").differs, ["body"]);
    let check = await checkCodeLinks(options);
    assert.equal(check.passed, false);
    assert.deepEqual(check.failing, [go.link.id]);
    // What changed since the link was made: the reviewed text against now.
    const change = await codeLinkDifference({ ...options, link: go.link.id });
    assert.equal(change.available, true);
    assert.deepEqual(
      change.difference.entries
        .filter((row) => row.kind !== "context")
        .map((row) => [row.kind, row.text.trim()]),
      [
        ["removed", "return x + 1"],
        ["added", "return x + 2"],
      ],
    );
    // Explicit acceptance after review keeps the same link ID.
    const refreshed = await refreshCodeLink({ ...options, link: go.link.id });
    assert.equal(refreshed.status, "refreshed");
    assert.equal(refreshed.link.id, go.link.id);
    assert.equal(byIdentity(await listCodeLinks(options), "Save").state, "ok");

    // Rename → missing, with the renamed function as a suggestion only.
    await writeFile(
      join(root, "ts", "app.ts"),
      tsSource.replaceAll("start", "begin"),
    );
    listed = await listCodeLinks(options);
    const missing = byIdentity(listed, "start");
    assert.equal(missing.state, "missing");
    assert.equal(missing.current, null);
    assert.ok(
      missing.suggestions.some((s) => s.identity === "begin"),
      JSON.stringify(missing.suggestions),
    );
    assert.equal(missing.link.symbol.identity, "start"); // never retargeted

    // File move → moved (unique identity, no failed files).
    await rename(
      join(root, "gopkg", "store.go"),
      join(root, "gopkg", "persist.go"),
    );
    listed = await listCodeLinks(options);
    const moved = byIdentity(listed, "Save");
    assert.equal(moved.state, "moved");
    assert.equal(moved.current.path, "gopkg/persist.go");
    assert.deepEqual(moved.differs, ["path"]);

    // Broken syntax → unverifiable, naming the file.
    await writeFile(
      join(root, "rs", "src", "lib.rs"),
      rustSource.replace("k * 2", "k * * {"),
    );
    listed = await listCodeLinks(options);
    const broken = byIdentity(listed, "impl Index::lookup");
    assert.equal(broken.state, "unverifiable");
    assert.equal(broken.unverifiableFile.path, "rs/src/lib.rs");
    check = await checkCodeLinks(options);
    assert.ok(check.failing.includes(rust.link.id));
    await writeFile(join(root, "rs", "src", "lib.rs"), rustSource);

    // Deleting rebuildable data keeps the links and re-resolves them.
    const before = (await listCodeLinks(options)).links.map((r) => [
      r.link.id,
      r.state,
    ]);
    await rm(join(root, ".pymtheg", "rebuildable"), {
      recursive: true,
      force: true,
    });
    const after = await listCodeLinks(options);
    assert.deepEqual(
      after.links.map((r) => [r.link.id, r.state]),
      before,
    );
    assert.deepEqual(
      after.links.map((r) => r.state),
      ["moved", "ok", "missing"],
    );

    // Queries: requirements touched by a symbol, via definite callers, by file.
    await createRequirement({ root, id: "R2", title: "Repos load" });
    await createRequirement({ root, id: "R3", title: "Not built yet" });
    // Planned code items: one named like a symbol, one with no code yet.
    await createRequirement({
      root,
      id: "F1",
      title: "begin",
      kind: "function",
    });
    await createRequirement({ root, id: "T1", title: "Ledger", kind: "type" });
    // A planned method with an intended location is matched there, not by title.
    assert.equal((await pym(root, "plan", "start", "v1")).code, 0);
    const placed = await pym(
      root,
      "plan",
      "add",
      "M1",
      "--kind",
      "method",
      "--title",
      "Loads a repo",
      "--path",
      "gopkg/persist.go",
      "--symbol",
      "(*Repo).Load",
    );
    assert.equal(placed.code, 0, placed.stdout + placed.stderr);
    await createCodeLink({
      ...options,
      record: "R2",
      selector: "(*Repo).Load",
    });
    const direct = await requirementsFor({ ...options, symbol: "Save" });
    assert.deepEqual(direct.records, ["plan:R1"]);
    const impact = await requirementsFor({
      ...options,
      symbol: "Save",
      impact: true,
      depth: 3,
    });
    assert.deepEqual(impact.records, ["plan:R1", "plan:R2"]);
    assert.equal(
      impact.touched.find((t) => t.record === "plan:R2").via,
      "caller",
    );
    const inFile = await requirementsFor({
      ...options,
      file: "rs/src/lib.rs",
    });
    assert.deepEqual(inFile.records, ["plan:R1"]);
    const unlinked = await unlinkedWork({ ...options, symbols: true });
    assert.deepEqual(
      unlinked.requirements.map((r) => r.id),
      ["plan:R3"],
    );
    assert.deepEqual(
      unlinked.planned.map((p) => [
        p.id,
        p.kind,
        p.suggestions.map((s) => `${s.kind} ${s.identity} ${s.path}`),
      ]),
      [
        ["plan:F1", "function", ["function begin ts/app.ts"]],
        ["plan:T1", "type", []],
        ["plan:M1", "method", ["method (*Repo).Load gopkg/persist.go"]],
      ],
    );
    assert.match(unlinked.planned[0].suggestions[0].graphId, /^symbol:/);
    // Plan status proposes the link at a planned location only when exactly
    // one symbol is there; it is never made by itself.
    assert.equal(
      (
        await pym(
          root,
          "plan",
          "add",
          "M2",
          "--kind",
          "method",
          "--title",
          "Later",
          "--symbol",
          "Repo.Unwritten",
        )
      ).code,
      0,
    );
    // A planned type whose location holds only a method: nothing compatible.
    assert.equal(
      (
        await pym(
          root,
          "plan",
          "add",
          "M3",
          "--kind",
          "type",
          "--title",
          "Loader",
          "--symbol",
          "(*Repo).Load",
        )
      ).code,
      0,
    );
    // A module planned at a file is proposed the file itself; a component
    // planned at a folder is reported present (a folder has no symbol).
    for (const [id, kind, title, path] of [
      ["M4", "module", "Persistence", "gopkg/persist.go"],
      ["M5", "component", "Go code", "gopkg"],
      ["M6", "component", "Go code, spelt with a slash", "gopkg/"],
      // A function placed at its folder is found in the folder's files.
      ["M7", "function", "begin", "ts"],
      // The project root is the folder holding every file.
      ["M8", "component", "Whole project", "."],
    ])
      assert.equal(
        (
          await pym(
            root,
            "plan",
            "add",
            id,
            "--kind",
            kind,
            "--title",
            title,
            "--path",
            path,
          )
        ).code,
        0,
      );
    // A function planned in a folder is found there though more than 20
    // files outside it, sorting first, define the same name.
    await mkdir(join(root, "decoys"), { recursive: true });
    await mkdir(join(root, "zz-target"), { recursive: true });
    for (let n = 10; n < 32; n++)
      await writeFile(
        join(root, "decoys", `d${n}.ts`),
        "export function handle(): number {\n  return 0;\n}\n",
      );
    await writeFile(
      join(root, "zz-target", "entry.ts"),
      "export function handle(): number {\n  return 1;\n}\n",
    );
    assert.equal(
      (
        await pym(
          root,
          "plan",
          "add",
          "M10",
          "--kind",
          "function",
          "--title",
          "Handle",
          "--path",
          "zz-target",
          "--symbol",
          "handle",
        )
      ).code,
      0,
    );
    // A symbol named explicitly that is not there is missing, at the
    // project root as in any folder.
    assert.equal(
      (
        await pym(
          root,
          "plan",
          "add",
          "M9",
          "--kind",
          "function",
          "--title",
          "Absent",
          "--path",
          ".",
          "--symbol",
          "absent",
        )
      ).code,
      0,
    );
    const proposals = Object.fromEntries(
      (await planVersionStatus(options)).version.items
        .filter((i) => i.item.startsWith("M"))
        .map((i) => [
          i.item,
          i.proposal.status === "proposed"
            ? `proposed ${i.proposal.symbol.kind} ${i.proposal.symbol.identity}`
            : `${i.proposal.status}: ${i.proposal.reason.split(" at ")[0]}`,
        ]),
    );
    assert.deepEqual(proposals, {
      M1: "proposed method (*Repo).Load",
      M2: "missing: No symbol",
      M3: "missing: No compatible symbol",
      M4: "proposed file persist.go",
      M5: "present: gopkg is a folder in the code; a folder has no symbol to link. It is built through its parts (records whose parent is this one).",
      M6: "present: gopkg is a folder in the code; a folder has no symbol to link. It is built through its parts (records whose parent is this one).",
      M7: "proposed function begin",
      M8: "present: . is a folder in the code; a folder has no symbol to link. It is built through its parts (records whose parent is this one).",
      M9: "missing: No symbol",
      M10: "proposed function handle",
    });
    // A ticket's name becomes an address by the patterns given here: this
    // machine's before the project's, then the longest. None can send the
    // name to a server of its choice.
    const tickets = (...args) => pym(root, "tickets", ...args);
    const address = async (...args) =>
      assert.equal((await tickets("address", ...args)).code, 0);
    const shownTickets = async () =>
      (await pym(root, "plan", "item", "M8")).stdout
        .split("\n")
        .filter((line) => line.startsWith("  ticket: "))
        .map((line) => line.slice(10));
    const named = ["--ticket", "SHOP-142", "--ticket", "#7"];
    await pym(root, "plan", "add", "M8", ...named);
    assert.deepEqual(await shownTickets(), ["SHOP-142", "#7"]);
    await address("*", "https://all.example/?q={name}", "--in-project");
    await address("SHOP-*", "https://shop.example/{*}/{name}", "--in-project");
    assert.deepEqual(await shownTickets(), [
      "SHOP-142 https://shop.example/142/SHOP-142 (address from the project)",
      "#7 https://all.example/?q=%237 (address from the project)",
    ]);
    await address("s*", "https://mine.example/{name}");
    assert.equal(
      (await shownTickets())[0],
      "SHOP-142 https://mine.example/SHOP-142",
    );
    for (const [pattern, wrong] of [
      ["A-*", "javascript:alert('{name}')"],
      ["A-*", "https://a.example/{name}\n"],
      ["A-*", "https://{*}.example/"],
      ["A-*", "https://a@b.example/{name}"],
      ["A-*", "https://b.example/"],
      ["A-1", "https://b.example/{name}"],
    ])
      assert.match(
        (await tickets("address", pattern, wrong)).stderr,
        /Nothing was changed\.\n$/,
        wrong,
      );
    await writeFile(join(root, ".pymtheg/tickets.json"), "<<<<<<< ours\n");
    assert.deepEqual(await shownTickets(), [
      "SHOP-142 https://mine.example/SHOP-142",
      "#7",
    ]);
    assert.equal((await tickets()).code, 3);
    await rm(join(root, ".pymtheg/tickets.json"));
    // Rows an earlier version wrote hold a root location as written (".")
    // under an older rule: read from the plan documents until rebuilt, so
    // the overlay finds the record placed at the root, and a record an
    // imported plan document defines is found by its path and its ID.
    const importedPlan = join(root, "imported-plan");
    await mkdir(importedPlan, { recursive: true });
    await writeFile(
      join(importedPlan, "extra-plan.json"),
      JSON.stringify({
        schema: "pymtheg.plan/v1",
        items: [
          {
            id: "IX",
            kind: "function",
            title: "Imported",
            owner: "team",
            status: "proposed",
            detail: "",
            acceptance: "",
            evidence: "",
            evidenceRevision: "",
            links: [],
            location: { path: "impl.ts" },
          },
        ],
      }),
    );
    assert.equal(
      (
        await pym(
          root,
          "import-architecture",
          importedPlan,
          "--into",
          ".",
          "--name",
          "imported-plan",
        )
      ).code,
      0,
    );
    const { DatabaseSync } = await import("node:sqlite");
    const old = new DatabaseSync(
      join(root, ".pymtheg", "shared", "architecture.sqlite"),
    );
    old.exec(
      "UPDATE plan_records SET location='.' WHERE location=''; UPDATE meta SET value='2' WHERE key='plan_rows_rule'",
    );
    old.close();
    assert.ok(
      (
        await plannedAtPath({ ...options, path: ".", exact: true, limit: 50 })
      ).items.some((i) => i.item === "M8"),
    );
    assert.deepEqual(
      [
        (
          await plannedAtPath({
            ...options,
            path: "impl.ts",
            exact: true,
            limit: 50,
          })
        ).items.map((i) => i.item),
        (await planItemDetail({ ...options, item: "IX" })).title,
      ],
      [["IX"], "Imported"],
    );
    assert.equal(
      (await listCodeLinks({ ...options, record: "M1" })).links.length,
      0,
    );
    const publicNames = unlinked.symbols.map((s) => s.identity);
    assert.ok(publicNames.includes("Repo"), publicNames.join());
    assert.ok(publicNames.includes("begin"));
    assert.ok(!publicNames.includes("Save")); // linked
    assert.ok(!publicNames.includes("helper")); // private Rust
    assert.ok(!publicNames.includes("inner")); // not exported

    // Relink the renamed symbol explicitly: same link ID, ok again.
    const relinked = await refreshCodeLink({
      ...options,
      link: ts.link.id,
      to: "begin",
    });
    assert.equal(relinked.status, "refreshed");
    assert.equal(relinked.link.id, ts.link.id);
    assert.equal(byIdentity(await listCodeLinks(options), "begin").state, "ok");

    // A removal or an accept naming the target as shown before the relink
    // is refused.
    await assert.rejects(
      refreshCodeLink({
        ...options,
        link: ts.link.id,
        expectedTarget: linkTargetDigest(ts.link),
      }),
      { code: "link-changed" },
    );
    await assert.rejects(
      removeCodeLink({
        ...options,
        link: ts.link.id,
        expectedTarget: linkTargetDigest(ts.link),
      }),
      { code: "link-changed" },
    );
    // Remove, then re-add: a new UUID with a previous reference.
    const removed = await removeCodeLink({
      ...options,
      link: ts.link.id.slice(0, 8),
    });
    assert.equal(removed.link.id, ts.link.id);
    assert.equal(
      (await listCodeLinks({ ...options, record: "R1" })).links.length,
      2,
    );
    await writeFile(join(root, "ts", "app.ts"), tsSource);
    const readded = await createCodeLink({
      ...options,
      record: "R1",
      selector: "start",
    });
    assert.equal(readded.status, "created");
    assert.notEqual(readded.link.id, ts.link.id);
    const history = await codeLinkHistory(options);
    const changes = history.entries.map((e) => [e.change, e.link]);
    assert.deepEqual(changes, [
      ["added", go.link.id],
      ["added", rust.link.id],
      ["added", ts.link.id],
      ["updated", go.link.id],
      ["added", history.entries[4].link],
      ["updated", ts.link.id],
      ["removed", ts.link.id],
      ["added", readded.link.id],
    ]);
    assert.equal(history.entries.at(-1).previous, ts.link.id);
    assert.ok(history.entries.every((e) => e.author === "Link Tester"));

    // A planned item linked to a symbol of a kind that cannot carry it is
    // linked with a warning; a fitting kind gets none.
    const odd = await createCodeLink({
      ...options,
      record: "F1",
      selector: "Repo",
    });
    assert.equal(odd.status, "created");
    assert.match(odd.warning, /planned function but Repo is a struct/);
    const fits = await createCodeLink({
      ...options,
      record: "T1",
      selector: "Repo",
    });
    assert.equal(fits.warning, null);
    // A link whose planning record no longer exists (a damaged or older
    // store) fails the check, which names the record.
    const damaged = await openArchitectureStore(root, { writer });
    const [row] = storeCodeLinkRows(damaged);
    const orphanKey = JSON.stringify([
      "plan:GHOST",
      ...JSON.parse(row.key).slice(1),
    ]);
    const orphan = await writeStoreCodeLink(damaged, orphanKey, {
      ...JSON.parse(row.body),
      record: "plan:GHOST",
    });
    const orphanCheck = await checkCodeLinks(options);
    assert.equal(orphanCheck.passed, false);
    assert.ok(orphanCheck.failing.includes(orphan.id));
    assert.deepEqual(orphanCheck.orphaned, [orphan.id]);
    assert.match(orphanCheck.message, /plan:GHOST/);
    await writeStoreCodeLink(damaged, orphanKey, null);
    closeArchitectureStore(damaged);
    assert.deepEqual((await checkCodeLinks(options)).orphaned, []);
    // A batch add answers each pair as a single add does, though its
    // selectors are read in one graph command and its symbols captured
    // from one view: each refusal the same, and a clean batch stores what
    // single adds store.
    await createRequirement({ root, id: "B1", title: "Batched one" });
    await createRequirement({ root, id: "B2", title: "Batched two" });
    // A selector past the query's bound (1,001 methods of one name): its
    // pair alone carries the bound's warning.
    await writeFile(
      join(root, "ts", "bulk.ts"),
      Array.from(
        { length: 1001 },
        (_, i) =>
          `export class Bulk${i} {\n  go() {\n    return ${i};\n  }\n}\n`,
      ).join(""),
    );
    // Indexed first, so every add below reads the same index.
    await checkCodeLinks(options);
    const pairs = [
      { record: "B1", selector: "Index" },
      { record: "B9", selector: "Save" },
      { record: "B1", selector: "NoSuchSymbolAnywhere" },
      { record: "B1", selector: "go" },
      { record: "B1", selector: "Save" },
    ];
    const singles = [];
    for (const pair of pairs.slice(0, 4))
      singles.push(await createCodeLink({ ...options, ...pair }));
    assert.deepEqual(
      singles.map((r) => r.status),
      [
        "ambiguous-selector",
        "record-not-found",
        "selector-not-found",
        "ambiguous-selector",
      ],
    );
    const bound = (result) =>
      !!result.graph?.warnings.some((w) => w.startsWith("query-bound:"));
    assert.deepEqual(singles.map(bound), [false, false, false, true]);
    const without = (value, keys) =>
      Object.fromEntries(
        Object.entries(value).filter(([key]) => !keys.includes(key)),
      );
    const mixed = await createCodeLinks({ ...options, links: pairs });
    assert.equal(mixed.status, "refused");
    assert.deepEqual(
      mixed.results.slice(0, 4).map((r) => without(r, ["record", "selector"])),
      singles,
    );
    assert.equal(mixed.results[4].status, "not-written");
    assert.equal(bound(mixed.results[4]), false);
    const selectors = ["Save", "ts/app.ts:1"];
    const alone = [];
    for (const selector of selectors)
      alone.push(
        (await createCodeLink({ ...options, record: "B1", selector })).link,
      );
    const batch = await createCodeLinks({
      ...options,
      links: selectors.map((selector) => ({ record: "B2", selector })),
    });
    assert.equal(batch.status, "created", batch.message);
    const stored = (link) =>
      without(link, ["id", "record", "reviewedRecordHash", "created"]);
    assert.deepEqual(
      batch.results.map((r) => stored(r.link)),
      alone.map(stored),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("link CLI: text and JSON shapes, exit codes, nothing created on ambiguity", async () => {
  const root = await project();
  try {
    let out = await pym(
      root,
      "link",
      "requirement",
      "R1",
      "--title",
      "Lookup doubles",
      "--json",
    );
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.equal(JSON.parse(out.stdout).record.id, "plan:R1");
    out = await pym(root, "link", "add", "R1", "Index", "--json");
    assert.equal(out.code, 1);
    const ambiguous = JSON.parse(out.stdout);
    assert.equal(ambiguous.status, "ambiguous-selector");
    assert.equal(ambiguous.matches.length, 2);
    out = await pym(root, "link", "add", "R1", "rs/src/lib.rs:3");
    assert.equal(out.code, 0, out.stdout + out.stderr);
    assert.match(
      out.stdout,
      /Linked plan:R1 to rust method impl Index::lookup/,
    );
    out = await pym(root, "link", "check");
    assert.equal(out.code, 0, out.stdout);
    assert.match(out.stdout, /1 code link: 1 ok/);
    await writeFile(
      join(root, "rs", "src", "lib.rs"),
      rustSource.replace("k * 2", "k * 3"),
    );
    out = await pym(root, "link", "check", "--json");
    assert.equal(out.code, 1);
    const check = JSON.parse(out.stdout);
    assert.equal(check.schema, "pymtheg.code-links/v1");
    assert.equal(check.passed, false);
    assert.equal(check.links[0].state, "changed");
    out = await pym(root, "link", "list");
    assert.match(out.stdout, /^CHANGED/m);
    out = await pym(root, "link", "history");
    assert.match(out.stdout, /1 recorded code-link change/);
    out = await pym(root, "link", "bogus", "--json");
    assert.equal(out.code, 3);
    assert.equal(JSON.parse(out.stdout).status, "error");
    assert.ok(
      (await readFile(join(root, ".pymtheg", "shared", "architecture.sqlite")))
        .length > 0,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---- round 1 review: continuity, fingerprints, concurrency, codes ----

async function goProject(files) {
  const root = await copyOf("go", () =>
    initialized((root) =>
      writeFile(join(root, "go.mod"), "module example.com/m\n\ngo 1.22\n"),
    ),
  );
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await createRequirement({ root, id: "R1", title: "First" });
  return root;
}
const goSave = (pkg, body = "return x + 1") =>
  `package ${pkg}\n\nfunc Save(x int) int {\n\t${body}\n}\n`;
const only = async (root, allowMoved = false) => {
  const check = await checkCodeLinks({ root, writer, allowMoved });
  assert.equal(check.links.length, 1);
  return { check, link: check.links[0] };
};

const putter = `package two

type Putter interface{ Put() }
type A struct{}

func (A) Put() {}

type B struct{}

func (B) Put() {}

func Use(p Putter) { p.Put() }
`;
test("a genuine file move is moved; check fails until refreshed unless --allow-moved; errors carry machine-readable codes; impact names callers it did not follow", async () => {
  const root = await goProject({
    "one/a.go": goSave("one"),
    "two/b.go": putter,
  });
  try {
    const made = await createCodeLink({
      root,
      writer,
      record: "R1",
      selector: "Save",
    });
    await mkdir(join(root, "three"));
    await writeFile(join(root, "three", "c.go"), goSave("three"));
    await rm(join(root, "one"), { recursive: true });
    let { check, link } = await only(root);
    assert.equal(link.state, "moved");
    assert.equal(link.current.path, "three/c.go");
    assert.equal(check.passed, false);
    assert.equal((await only(root, true)).check.passed, true);
    const out = await pym(root, "link", "check");
    assert.equal(out.code, 1, out.stdout);
    assert.equal((await pym(root, "link", "check", "--allow-moved")).code, 0);
    assert.equal(
      (await refreshCodeLink({ root, writer, link: made.link.id })).status,
      "refreshed",
    );
    ({ check, link } = await only(root));
    assert.equal(link.state, "ok");
    assert.equal(link.link.id, made.link.id);
    assert.equal(link.link.symbol.path, "three/c.go");
    // Moved out of a file that remains: followed the same way.
    await writeFile(join(root, "three", "c.go"), "package three\n");
    await mkdir(join(root, "five"));
    await writeFile(join(root, "five", "e.go"), goSave("five"));
    ({ link } = await only(root));
    assert.equal(link.state, "moved");
    assert.equal(link.current.path, "five/e.go");
    await rm(join(root, "five"), { recursive: true });
    // Same name but different text at the only new path: never moved.
    await rm(join(root, "three"), { recursive: true });
    await mkdir(join(root, "four"));
    await writeFile(join(root, "four", "d.go"), goSave("four", "return 0"));
    ({ link } = await only(root));
    assert.equal(link.state, "missing");
    assert.match(link.suggestions[0].reason, /different text/);
    await assert.rejects(
      removeCodeLink({ root, writer, link: "00000000-nope" }),
      (e) => e.code === "link-not-found",
    );
    await assert.rejects(
      requirementsFor({ root, writer }),
      (e) => e.code === "invalid-input",
    );
    // A missing ID can contain the name of a SQLite error.
    const removed = await pym(root, "link", "remove", "SQLITE_BUSY", "--json");
    assert.equal(removed.code, 3);
    assert.equal(JSON.parse(removed.stdout).error.code, "link-not-found");
    await assert.rejects(
      createRequirement({ root, id: "R1", title: "Again" }),
      (e) => e.code === "record-conflict",
    );
    await createCodeLink({ root, writer, record: "R1", selector: "Use" });
    const impact = await requirementsFor({
      root,
      writer,
      symbol: "(A).Put",
      impact: true,
    });
    assert.equal(impact.impactIncomplete, true);
    assert.ok(impact.notFollowedCount >= 1, JSON.stringify(impact));
    assert.ok(
      impact.notFollowed.some((c) => c.identity === "Use"),
      JSON.stringify(impact.notFollowed),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("two link writers wait for a held planning lock and both succeed", async () => {
  const root = await goProject({
    "one/a.go": goSave("one") + "\nfunc Load() int { return Save(1) }\n",
  });
  const { spawn } = await import("node:child_process");
  const { readdir, readlink } = await import("node:fs/promises");
  try {
    await listCodeLinks({ root, writer }); // graph synced before the race
    const database = join(root, ".pymtheg", "shared", "architecture.sqlite");
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("BEGIN EXCLUSIVE");process.stdout.write("ready\\n");process.stdin.once("data",()=>{d.exec("COMMIT");d.close();process.exit(0)});`,
        database,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise((done) => holder.stdout.once("data", done));
    const adds = ["Save", "Load"].map((selector) => {
      const child = spawn(
        process.execPath,
        [cli, "link", "add", "R1", selector, "--json"],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
      );
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      return {
        child,
        // "close", not "exit": the output is whole only once the pipes close.
        done: new Promise((resolve) =>
          child.on("close", (code) => resolve({ code, out })),
        ),
      };
    });
    // Readiness: one writer has the locked database open, and the other
    // has it open too or waits for the design lock that writer holds.
    const designLock = join(root, ".pymtheg", "shared", "design.lock");
    const opened = async (pid) => {
      const files = new Set();
      try {
        for (const fd of await readdir(`/proc/${pid}/fd`))
          files.add(await readlink(`/proc/${pid}/fd/${fd}`).catch(() => ""));
      } catch {
        return { database: true, lock: true }; // exited (result below)
      }
      return { database: files.has(database), lock: files.has(designLock) };
    };
    for (;;) {
      const states = await Promise.all(adds.map((a) => opened(a.child.pid)));
      if (
        states.some((s) => s.database) &&
        states.every((s) => s.database || s.lock)
      )
        break;
      await new Promise((next) => setImmediate(next));
    }
    holder.stdin.write("go\n");
    const results = await Promise.all(adds.map((a) => a.done));
    for (const { code, out } of results) {
      assert.equal(code, 0, out);
      assert.equal(JSON.parse(out).status, "created");
    }
    assert.equal((await listCodeLinks({ root, writer })).links.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---- round 3 review: attributes and directives above a symbol ----

const rustAttributes = `#[repr(C)]
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Header {
    pub len: u32,
}

#[no_mangle]
pub extern "C" fn ffi_entry() -> u32 {
    1
}

#[cfg(unix)]
pub fn platform() -> u32 {
    2
}
#[cfg(windows)]
pub fn platform() -> u32 {
    7
}

pub struct Disk;
impl Disk {
    /// Reads.
    #[cfg(unix)]
    #[inline(always)]
    pub fn read(&self) -> u32 {
        3
    }
}

#[inline] pub fn same_line() -> u32 { 4 }

/// Multi-line attribute with brackets inside a string.
#[cfg_attr(
    feature = "f",
    allow(unused, reason = "has ] and ( inside")
)]
pub fn multi() -> u32 {
    5
}

pub mod m {
    #![allow(dead_code)]
    pub fn h() -> u32 {
        6
    }
}
`;
const nameSource = 'package two\n\nfunc Name() string {\n\treturn "a b"\n}\n';
const goDirectiveSource = `package one

// Fast adds one.
func Fast(x int) int {
	return x + 1
}
`;
test("fingerprint: attributes above a symbol count (Rust #[...], Go //go:), literal contents count; formatting, comments and doc comments do not", async () => {
  const root = await goProject({
    "one/a.go": goDirectiveSource,
    "two/b.go": nameSource,
    "rs/Cargo.toml":
      '[package]\nname = "attrs"\nversion = "0.1.0"\nedition = "2021"\n',
    "rs/src/lib.rs": rustAttributes,
  });
  const file = join(root, "rs", "src", "lib.rs");
  const goFile = join(root, "one", "a.go");
  const nameFile = join(root, "two", "b.go");
  const states = async () =>
    Object.fromEntries(
      (await listCodeLinks({ root, writer })).links.map((r) => [
        r.link.symbol.name,
        r.state === "changed" ? r.differs.join("+") : r.state,
      ]),
    );
  const allOk = {
    Header: "ok",
    ffi_entry: "ok",
    platform: "ok",
    read: "ok",
    same_line: "ok",
    multi: "ok",
    h: "ok",
    Fast: "ok",
    Name: "ok",
  };
  const only = (name, value) => ({ ...allOk, [name]: value });
  const edit = async (
    from,
    to,
    expected,
    path = file,
    base = rustAttributes,
  ) => {
    assert.ok(base.includes(from), from);
    await writeFile(path, base.replace(from, to));
    assert.deepEqual(await states(), expected, `${from} → ${to}`);
    await writeFile(path, base);
  };
  try {
    for (const selector of [
      "Header",
      "ffi_entry",
      "rs/src/lib.rs:13",
      "impl Disk::read",
      "same_line",
      "multi",
      "h",
      "Fast",
      "Name",
    ]) {
      const made = await createCodeLink({
        root,
        writer,
        record: "R1",
        selector,
      });
      assert.equal(made.status, "created", `${selector}: ${made.message}`);
    }
    assert.deepEqual(await states(), allOk);
    // A linked declaration's doc comment comes with its current symbol.
    assert.equal(
      (await listCodeLinks({ root, writer })).links.find(
        (r) => r.link.symbol.name === "Fast",
      ).current.doc,
      "Fast adds one.",
    );
    await edit("#[repr(C)]\n", "", only("Header", "attributes"));
    // Deleting the linked one of two #[cfg] variants: the remaining variant is
    // a different declaration, never the linked one "changed".
    await edit(
      "#[cfg(unix)]\npub fn platform() -> u32 {\n    2\n}\n",
      "",
      only("platform", "ambiguous"),
    );
    await edit(
      "    #[cfg(unix)]\n    #[inline(always)]",
      "    #[cfg(windows)]\n    #[inline(always)]",
      only("read", "attributes"),
    );
    // A same-line attribute; a multi-line attribute string.
    await edit(
      "#[inline] pub fn same_line",
      "#[inline(never)] pub fn same_line",
      only("same_line", "attributes"),
    );
    await edit(
      '"has ] and ( inside"',
      '"has ] and ( inside!"',
      only("multi", "attributes"),
    );
    // Doc comments stay outside the fingerprint.
    await edit("/// Reads.", "/// Reads bytes from disk.", allOk);
    // An inner attribute belongs to its module (inside the module's own range),
    // not to the item that follows it.
    await edit("#![allow(dead_code)]", "#![allow(unused)]", allOk);
    // Go: directives directly above the declaration count; doc comments do not.
    await edit(
      "// Fast adds one.\n",
      "// Fast adds one.\n//go:noinline\n",
      only("Fast", "attributes"),
      goFile,
      goDirectiveSource,
    );
    await edit(
      "// Fast adds one.",
      "// Fast adds one to x.",
      allOk,
      goFile,
      goDirectiveSource,
    );
    // Line endings, trailing spaces, indentation and comments build nothing;
    // a string literal's contents do.
    const name = (to, expected) =>
      edit(nameSource, to, expected, nameFile, nameSource);
    const crlf = nameSource
      .replace('"a b"\n', '"a b"\t\n')
      .replace("{", "{   ")
      .replaceAll("\n", "\r\n");
    await name(crlf, allOk);
    await name(nameSource.replace("a b", "a  b"), only("Name", "body"));
    await name(nameSource.replace("\treturn", "    return"), allOk);
    await name(
      'package two\n\n// Name names.\nfunc Name() string { /* why */ return "a b" }\n',
      allOk,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("code links", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
