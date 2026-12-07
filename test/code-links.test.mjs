// SPDX-License-Identifier: MIT
import { after, describe, test as nodeTest } from "node:test";

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkCodeLinks,
  codeLinkDifference,
  codeLinkHistory,
  createCodeLink,
  createRequirement,
  listCodeLinks,
  refreshCodeLink,
  removeCodeLink,
  linkTargetDigest,
  requirementsFor,
  unlinkedWork,
} from "../dist/architecture/code-links.js";
import {
  changePlanVersion,
  planItemDetail,
  planItemsWithCodeAt,
  plannedAtPath,
  plannedParts,
  plannedAtPaths,
  planItemsWithCodeAtPaths,
  plannedPartsInVersion,
  plannedUnplaced,
  planVersionConnections,
  planVersionStatus,
} from "../dist/architecture/plan-versions-store.js";
import { planDrift } from "../dist/architecture/plan-drift.js";
import { startVersion as startVersionRows } from "../dist/architecture/plan-versions-table.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  storeCodeLinkRows,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";
import {
  connectionsInto,
  planRecord,
  planRecordsPage,
  planRowsFresh,
} from "../dist/architecture/plan-rows.js";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import {
  designText,
  parseDesignText,
  readDesignText,
} from "../dist/architecture/design-text.js";
import { storeDesignContent } from "../dist/architecture/design-sync.js";
import { executeGraph } from "../dist/graph/commands.js";

// The tests share no state (each copies its own project), so they run at
// once: the file takes as long as its slowest test, not their sum.
const cases = [];
const test = (...args) => cases.push(args);

const run = promisify(execFile);
const cli = join(import.meta.dirname, "..", "dist", "cli", "main.js");
const pym = async (cwd, ...args) => {
  try {
    const { stdout } = await run(process.execPath, [cli, ...args], { cwd });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
};
let tick = 0;
const writer = {
  origin: { machine: "machine-1", actor: "actor-1", author: "Link Tester" },
  now: () => new Date(Date.UTC(2026, 10, 15, 12, 0, tick++)).toISOString(),
};
const goSource = `package gopkg

// Save writes.
func Save(x int) int {
	return x + 1
}

type Repo struct{}

func (r *Repo) Load() int { return Save(1) }
`;
const rustSource = `pub struct Index;
impl Index {
    pub fn lookup(&self, k: u32) -> u32 {
        k * 2
    }
}
fn helper() {}
`;
const tsSource = `export function start(n: number): number {
  return n + 1;
}
export class Index {}
function inner() { return start(2); }
`;
/**
 * Projects are set up once per file and copied for each test: the stores keep
 * paths relative to the root, so a copy is fresh at its new path. The copy
 * gets the trust answer `init` records for a new checkout (source only).
 */
const templates = new Map();
after(async () => {
  for (const made of templates.values())
    await rm(await made, { recursive: true, force: true });
});
async function copyOf(name, make) {
  if (!templates.has(name)) templates.set(name, make());
  const root = await mkdtemp(join(tmpdir(), `pym-code-links-${name}-`));
  await cp(await templates.get(name), root, { recursive: true });
  await writeLocalTrust(root, "source-only");
  return root;
}
async function initialized(write) {
  const root = await mkdtemp(join(tmpdir(), "pym-code-links-template-"));
  await write(root);
  const init = await pym(root, "init", ".", "--format", "json");
  assert.equal(init.code, 0, init.stdout + init.stderr);
  return root;
}
/** The Go, Rust and TypeScript project, initialised and indexed. */
const project = () =>
  copyOf("mixed", async () => {
    const root = await initialized(async (root) => {
      await mkdir(join(root, "gopkg"));
      await mkdir(join(root, "rs", "src"), { recursive: true });
      await mkdir(join(root, "ts"));
      await writeFile(
        join(root, "go.mod"),
        "module example.com/demo\n\ngo 1.22\n",
      );
      await writeFile(join(root, "gopkg", "store.go"), goSource);
      await writeFile(
        join(root, "rs", "Cargo.toml"),
        '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      await writeFile(join(root, "rs", "src", "lib.rs"), rustSource);
      await writeFile(join(root, "ts", "app.ts"), tsSource);
    });
    const index = await executeGraph({ command: "index", root });
    assert.equal(index.sync.complete, true);
    return root;
  });
const byIdentity = (list, identity) =>
  list.links.find((r) => r.link.symbol.identity === identity);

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
    });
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
    const removed = await pym(root, "link", "remove", "deadbeef-x", "--json");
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

test("plan versions: built comes from code links; finish needs every item built, dropped or carried", async () => {
  const root = await project();
  const options = { root, writer };
  const app = join(root, "ts", "app.ts");
  const states = (s) => s.version.items.map((i) => [i.item, i.state]);
  try {
    // One call on a project with no plan: start v1, creating its records
    // with notes and a planned connection.
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        {
          item: "R1",
          title: "Start",
          note: "Starts the count.",
          kind: "function",
          group: "core",
        },
        { item: "R2", title: "Later" },
        {
          item: "R3",
          title: "Not needed",
          connections: [{ kind: "depends-on", to: "R1" }],
        },
      ],
    });
    const r1 = await planItemDetail({ ...options, item: "R1" });
    // A plan names a code kind directly; R2 and R3 keep the default kind.
    assert.deepEqual([r1.note, r1.kind], ["Starts the count.", "function"]);
    // Structure: R2 is part of R1, R1 says where it will live; a parent
    // that would make a record part of itself is refused.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "R1", location: { path: "ts/app.ts", symbol: "start" } },
        { item: "R2", parent: "R1" },
      ],
    });
    const structured = await planItemDetail({ ...options, item: "R1" });
    assert.deepEqual(structured.location, {
      path: "ts/app.ts",
      symbol: "start",
    });
    assert.deepEqual(
      structured.connections.filter((c) => c.kind === "part-of"),
      [{ direction: "in", kind: "part-of", target: "plan:R2" }],
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "R1", parent: "R2" }],
      }),
      /part of itself/,
    );
    // null removes the parent; R1's progress is then its own code again.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", parent: null }],
    });
    assert.deepEqual(
      (await planItemDetail({ ...options, item: "R1" })).connections.filter(
        (c) => c.kind === "part-of",
      ),
      [],
    );
    // The CLI writes one record's fields and connections; removing a
    // connection it does not have is refused.
    const add = (...args) => pym(root, "plan", "add", "R3", ...args);
    assert.equal(
      (
        await add(
          "--kind",
          "function",
          "--acceptance",
          "Counts once.",
          "--owner",
          "core-team",
          "--connect",
          "calls:R2",
        )
      ).code,
      0,
    );
    const r3 = await planItemDetail({ ...options, item: "R3" });
    assert.deepEqual(
      [r3.kind, r3.acceptance, r3.owner, r3.connections.map((c) => c.kind)],
      ["function", "Counts once.", "core-team", ["depends-on", "calls"]],
    );
    assert.equal((await add("--disconnect", "calls:R2")).code, 0);
    assert.notEqual((await add("--disconnect", "calls:R2")).code, 0);
    assert.deepEqual(
      (await planItemDetail({ ...options, item: "R3" })).connections.map(
        (c) => c.kind,
      ),
      ["depends-on"],
    );
    await assert.rejects(
      changePlanVersion({ ...options, action: "finish", next: { id: "v2" } }),
      { code: "unfinished-items", items: ["R1", "R2", "R3"] },
    );
    await createCodeLink({ ...options, record: "R1", selector: "start" });
    // A code item's status is read from its code (R1 is a function); a
    // progress status written on it is refused.
    assert.equal(
      (await planItemDetail({ ...options, item: "R1" })).status,
      "built",
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "R1", status: "implemented" }],
      }),
      /built when its code is linked/,
    );
    // Editing a record already in the open version is not new work: R1
    // stays built.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R1", acceptance: "Starts once." }],
    });
    assert.deepEqual(
      states(await planVersionStatus(options)).find(([item]) => item === "R1"),
      ["R1", "built"],
    );
    await changePlanVersion({ ...options, action: "drop", item: "R3" });
    const v1 = await changePlanVersion({
      ...options,
      action: "carry",
      item: "R2",
    });
    assert.deepEqual(states(v1), [
      ["R1", "built"],
      ["R2", "carried"],
      ["R3", "dropped"],
    ]);
    assert.deepEqual(
      v1.version.groups.map((g) => [g.group, g.progress.built]),
      [
        ["core", 1],
        ["", 0],
      ],
    );
    // A finish keeps what it records as built, so it reads only a current
    // graph: with a file changed since the last index (read without a
    // sync), it is refused and nothing changes.
    const extra = join(root, "ts", "extra.ts");
    await writeFile(extra, "export const extra = 1;\n");
    await assert.rejects(
      changePlanVersion({
        ...options,
        noSync: true,
        action: "finish",
        next: { id: "v2" },
      }),
      { code: "graph-not-current" },
    );
    assert.equal(
      (await planVersionStatus({ ...options, noSync: true })).version.id,
      "v1",
    );
    await rm(extra);
    // A failed file that holds none of the built entries' code does not
    // stop a finish; the answer still names it.
    const broken = join(root, "ts", "broken.ts");
    await writeFile(broken, "export function (\n");
    const v2 = await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v2" },
    });
    assert.equal(v2.version.id, "v2");
    assert.ok(
      v2.graph.failedFiles.some((file) => file.path === "ts/broken.ts"),
      JSON.stringify(v2.graph),
    );
    await rm(broken);
    assert.deepEqual(states(v2), [["R2", "planned"]]);
    // A refused change saves nothing: the record it would create is absent.
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "start",
        id: "v9",
        items: [{ item: "R99", title: "Refused" }],
      }),
      { code: "version-open" },
    );
    await assert.rejects(planItemDetail({ ...options, item: "R99" }), {
      code: "item-not-found",
    });
    // plan remove deletes a record nothing depends on, and refuses one that
    // another record connects to or a finished version holds.
    const removeRefused = async (item, reason) => {
      const r = await pym(root, "plan", "remove", item, "--json");
      assert.equal(r.code, 3);
      assert.equal(JSON.parse(r.stdout).error.code, "record-in-use");
      assert.match(JSON.parse(r.stdout).error.message, reason);
      await planItemDetail({ ...options, item });
    };
    await removeRefused("R1", /used by plan:R3/);
    await removeRefused("R3", /finished version v1/);
    assert.equal(
      (await pym(root, "plan", "add", "R5", "--title", "Typo")).code,
      0,
    );
    assert.equal((await pym(root, "plan", "remove", "R5")).code, 0);
    await assert.rejects(planItemDetail({ ...options, item: "R5" }), {
      code: "item-not-found",
    });
    assert.deepEqual(states(await planVersionStatus(options)), [
      ["R2", "planned"],
    ]);
    // v1 keeps its own shape: a note changed in v2 reads as it was in v1.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", note: "Later, in v2." }],
    });
    assert.deepEqual(
      [
        (await planItemDetail({ ...options, item: "R2", version: "v1" })).note,
        (await planItemDetail({ ...options, item: "R2" })).note,
      ],
      ["", "Later, in v2."],
    );
    // A built item planned again is built only once its linked code changes.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R1" }],
    });
    assert.deepEqual(states(await planVersionStatus(options)), [
      ["R2", "planned"],
      ["R1", "planned"],
    ]);
    await writeFile(app, tsSource.replace("n + 1", "n + 2"));
    assert.deepEqual(states(await planVersionStatus(options))[1], [
      "R1",
      "built",
    ]);
    // History: the finished version keeps what it built, dropped and carried.
    const history = await planVersionStatus({ ...options, version: "v1" });
    assert.equal(history.version.status, "finished");
    assert.deepEqual(states(history), [
      ["R1", "built"],
      ["R2", "carried"],
      ["R3", "dropped"],
    ]);
    assert.equal(history.version.items[0].links.length, 1);
    // Drift: code connections the plan lacks, planned ones the code lacks.
    await createCodeLink({ ...options, record: "R2", selector: "inner" });
    await createCodeLink({ ...options, record: "R3", selector: "ts/app.ts:4" });
    const drift = await planDrift(options);
    // R2's call into R1 is not in the plan (its parent was removed);
    // R3 depends on R1 with no code connection.
    assert.deepEqual(
      drift.unplanned.map((d) => [d.from, d.to, d.kinds]),
      [["plan:R2", "plan:R1", ["calls"]]],
    );
    assert.deepEqual(
      drift.missing.map((d) => [d.from, d.to, d.kind, d.codeKinds]),
      [["plan:R3", "plan:R1", "depends-on", undefined]],
      JSON.stringify(drift),
    );
    // CLI: status text, finish, and a refused finish (exit 1, items named).
    assert.match(
      (await pym(root, "plan", "status")).stdout,
      /^Version v2 \(open\): 2 of 2 built/,
    );
    const finished = await pym(root, "plan", "finish", "v3");
    assert.equal(finished.code, 0);
    // The finish names what it left open: the drift above and R1's link.
    assert.match(
      finished.stdout,
      /^Left open: 1 code connection not in the plan, 1 planned connection not in the code, 1 code link changed since review\./m,
    );
    // R1's link still reads "changed" from v2; planned again, it is not
    // built until its code changes again.
    assert.equal((await pym(root, "plan", "add", "R3", "R1")).code, 0);
    const refused = await pym(root, "plan", "finish", "v4", "--json");
    assert.equal(refused.code, 1);
    assert.deepEqual(JSON.parse(refused.stdout).error.items, ["R3", "R1"]);
    // A linked type holds its methods (graph ownership links): Repo's Load
    // calls Save, and a new Repo method makes the type's item built.
    for (const [id, selector] of [
      ["R4", "Repo"],
      ["R5", "Save"],
    ]) {
      await createRequirement({ ...options, id, title: id });
      await createCodeLink({ ...options, record: id, selector });
    }
    assert.ok(
      (await planDrift(options)).unplanned.some(
        (d) => d.from === "plan:R4" && d.to === "plan:R5",
      ),
    );
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R4" }],
    });
    const r4 = async () =>
      (await planVersionStatus(options)).version.items.find(
        (i) => i.item === "R4",
      ).state;
    assert.equal(await r4(), "planned");
    await writeFile(
      join(root, "gopkg", "store.go"),
      goSource + "\nfunc (r *Repo) Count() int { return 0 }\n",
    );
    assert.equal(await r4(), "built");
    // A Rust impl belongs to its type too: editing a method in `impl Index`
    // makes the item linked to the struct built.
    await createRequirement({ ...options, id: "R6", title: "R6" });
    await createCodeLink({
      ...options,
      record: "R6",
      selector: "rs/src/lib.rs:1",
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R6" }],
    });
    const r6 = async () =>
      (await planVersionStatus(options)).version.items.find(
        (i) => i.item === "R6",
      ).state;
    assert.equal(await r6(), "planned");
    await writeFile(
      join(root, "rs", "src", "lib.rs"),
      rustSource.replace("k * 2", "k * 3"),
    );
    assert.equal(await r6(), "built");
    // Two records linking the same symbol both own its connections: R7
    // shares R1's `start`, which R2's `inner` calls, so R7 depends-on R2 holds.
    await createRequirement({ ...options, id: "R7", title: "Shared start" });
    await createCodeLink({ ...options, record: "R7", selector: "start" });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R7", connections: [{ kind: "depends-on", to: "R2" }] }],
    });
    assert.deepEqual(
      (await planDrift(options)).missing.map((d) => [d.from, d.to]),
      [["plan:R3", "plan:R1"]],
    );
    // An unresolved link leaves a planned connection unconfirmed only when
    // it could be that connection: `sink.flush()` cannot reach `start`,
    // `host.start(1)` can, and the reason names it.
    await writeFile(
      join(root, "ts", "report.ts"),
      "declare const sink: any;\nexport function report() { sink.flush(); }\nexport function relay(host: any) { host.start(1); }\n",
    );
    for (const [id, selector] of [
      ["R8", "report"],
      ["R9", "relay"],
    ]) {
      await createRequirement({ ...options, id, title: id });
      await createCodeLink({ ...options, record: id, selector });
    }
    await changePlanVersion({
      ...options,
      action: "plan",
      items: ["R8", "R9"].map((item) => ({
        item,
        connections: [{ kind: "calls", to: "R1" }],
      })),
    });
    const gaps = await planDrift(options);
    assert.deepEqual(
      [
        gaps.missing.map((d) => [d.from, d.to, d.kind]),
        gaps.unconfirmed.map((d) => [d.from, d.to, d.reason]),
      ],
      [
        [
          ["plan:R3", "plan:R1", "depends-on"],
          ["plan:R8", "plan:R1", "calls"],
        ],
        [
          [
            "plan:R9",
            "plan:R1",
            "an unresolved calls to host.start in ts/report.ts",
          ],
        ],
      ],
    );
    // CLI, as MCP: a decision settled by its status; records that connect
    // to each other created in one step; every version listed.
    const decision = await pym(
      root,
      "plan",
      "add",
      "D9",
      "--title",
      "Keep counts",
      "--kind",
      "decision",
      "--status",
      "accepted",
      "--json",
    );
    assert.equal(decision.code, 0, decision.stdout + decision.stderr);
    assert.equal(
      JSON.parse(decision.stdout).version.items.find((i) => i.item === "D9")
        .state,
      "built",
    );
    const records = join(root, "records.json");
    await writeFile(
      records,
      JSON.stringify([
        {
          item: "F1",
          title: "Front",
          connections: [{ kind: "calls", to: "F2" }],
        },
        { item: "F2", title: "Back" },
      ]),
    );
    const both = await pym(root, "plan", "add", "--file", records);
    assert.equal(both.code, 0, both.stdout + both.stderr);
    const versions = JSON.parse(
      (await pym(root, "plan", "versions", "--json")).stdout,
    );
    assert.deepEqual(
      versions.versions.map((v) => [v.id, v.status]),
      [
        ["v3", "open"],
        ["v2", "finished"],
        ["v1", "finished"],
      ],
    );
    // Planned code that is deleted shows in the open version, whether or
    // not its record is in that version (R5 never was).
    await rm(join(root, "gopkg", "store.go"));
    const gone = (await planVersionStatus(options)).version;
    assert.deepEqual(
      [gone.missingCode.map((m) => m.item), gone.missingCodeTotal],
      [["R4", "R5"], 2],
    );
    // Every write left the committed design text whole: a file per record,
    // version, link and change, reading back exactly as the store holds it.
    const text = await readDesignText(root);
    for (const path of ["plan/records/R1.json", "versions/v1/version.json"])
      assert.ok(text.has(path), path);
    const store = await openArchitectureStore(root, { readOnly: true });
    try {
      const held = storeDesignContent(store);
      assert.ok(held.design.codeLinks.length && held.design.changes.length);
      assert.equal(
        [...text.keys()].filter((p) => p.startsWith("links/")).length,
        held.design.codeLinks.length,
      );
      assert.deepEqual(parseDesignText(text), held);
      // Byte for byte what a full rewrite of the store's design gives,
      // though each write wrote only the files it changed.
      assert.deepEqual(text, designText(held));
    } finally {
      closeArchitectureStore(store);
    }
    // A clone has the folder but no database: its first command loads it,
    // with the same versions, links and link history.
    const clone = await mkdtemp(join(tmpdir(), "pym-code-links-clone-"));
    const local = [".pymtheg/shared", ".pymtheg/rebuildable"].map((p) =>
      join(root, p),
    );
    await cp(root, clone, {
      recursive: true,
      filter: (path) => !local.some((p) => path.startsWith(p)),
    });
    const cloned = { root: clone, writer };
    const designAt = async (at) => {
      const s = await openArchitectureStore(at, { readOnly: true });
      try {
        return storeDesignContent(s);
      } finally {
        closeArchitectureStore(s);
      }
    };
    try {
      assert.deepEqual(
        (await codeLinkHistory(cloned)).entries,
        (await codeLinkHistory(options)).entries,
      );
      assert.deepEqual(await designAt(clone), await designAt(root));
      // The clone lacks the checkpoint finished v1 ended on; its rows keep
      // their records' titles.
      const titles = async (o) =>
        (
          await planVersionStatus({ ...o, noSync: true, version: "v1" })
        ).version.items.map((i) => [i.item, i.title]);
      assert.deepEqual(await titles(cloned), await titles(options));
      assert.ok((await titles(cloned)).every(([, title]) => title));
      // A pull that changes a record is loaded by the next command.
      const r2 = join(clone, ".pymtheg/design/plan/records/R2.json");
      const edit = async (title) => {
        const record = JSON.parse(await readFile(r2, "utf8"));
        await writeFile(
          r2,
          JSON.stringify({ ...record, title }, null, 2) + "\n",
        );
      };
      await edit("Pulled title");
      await codeLinkHistory(cloned);
      const titleOf = async () =>
        JSON.parse(
          (await designAt(clone)).documents.find(
            (d) => d.path === "architecture/plan.json",
          ).text,
        ).items.find((i) => i.id === "R2").title;
      assert.equal(await titleOf(), "Pulled title");
      // A merge left Git's conflict markers in a record: reported, not loaded.
      const merged = await readFile(r2, "utf8");
      await writeFile(
        r2,
        `<<<<<<< HEAD\n${merged}=======\n${merged.replace("Pulled title", "Theirs")}>>>>>>> topic\n`,
      );
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /merge conflicts in \.pymtheg\/design\/: plan\/records\/R2\.json/,
      );
      assert.equal(await titleOf(), "Pulled title");
      await writeFile(r2, merged);
      // A merge resolved by dropping R2's line from plan/order: refused
      // naming the file, and R2.json is kept.
      const order = join(clone, ".pymtheg/design/plan/order");
      const lines = await readFile(order, "utf8");
      await writeFile(order, lines.replace(/^R2\n/m, ""));
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /plan\/records\/R2\.json is not in plan\/order/,
      );
      assert.equal(await readFile(r2, "utf8"), merged);
      await writeFile(order, lines);
      // A file that is not the design's is never read (so never removed);
      // an invalid value, an oversized file or the loss of the last
      // document is refused and nothing is loaded.
      const design = join(clone, ".pymtheg/design");
      await writeFile(join(design, "notes.md"), "notes\n");
      assert.ok(!(await readDesignText(clone)).has("notes.md"));
      const v1 = join(design, "versions/v1/version.json");
      const header = await readFile(v1, "utf8");
      await writeFile(
        v1,
        header.replace(/"status": "\w+"/, '"status": "opne"'),
      );
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /invalid status for "v1"/,
      );
      await writeFile(v1, header);
      await mkdir(join(design, "documents"), { recursive: true });
      const big = join(design, "documents/big.md");
      await writeFile(big, Buffer.alloc(16 * 1024 * 1024 + 1, 0x78));
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /larger than the 16 MiB limit/,
      );
      await rm(big);
      const aside = ["plan", "documents"].map((p) => [
        join(design, p),
        join(clone, p + "-aside"),
      ]);
      for (const [from, to] of aside) await rename(from, to);
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /last design document was removed/,
      );
      for (const [from, to] of aside) await rename(to, from);
      assert.equal(await titleOf(), "Pulled title");
      // The database and the folder both changed: refused, nothing changed.
      const direct = await openArchitectureStore(clone, { writer });
      await writeStoreCodeLink(direct, "local-only", { record: "R2" });
      closeArchitectureStore(direct);
      await edit("Pulled again");
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /changed outside Pymtheg/,
      );
      assert.equal(await titleOf(), "Pulled title");
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plan versions have no entry limit: 10,001 items page from the store", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await createRequirement({ ...options, id: "R1", title: "Start" });
    const store = await openArchitectureStore(root, { writer });
    try {
      const items = Array.from({ length: 10001 }, (_, i) => ({
        item: "N" + i,
        group: i % 2 ? "odd" : "even",
      }));
      startVersionRows(store, { id: "v1", startedFrom: "" }, items, () => []);
    } finally {
      closeArchitectureStore(store);
    }
    const page = await planVersionStatus({
      ...options,
      offset: 10000,
      limit: 5,
    });
    assert.equal(page.version.itemsTotal, 10001);
    assert.deepEqual(
      page.version.items.map((i) => i.item),
      ["N10000"],
    );
    assert.equal(page.version.nextOffset, null);
    assert.equal(page.version.toBuildTotal, 10001);
    assert.deepEqual(
      page.version.groups.map((g) => [g.group, g.progress.total]),
      [
        ["even", 5001],
        ["odd", 5000],
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plan versions: a decision or risk is done when settled; a requirement when what satisfies it is built", async () => {
  const root = await project();
  const options = { root, writer };
  const states = async () =>
    Object.fromEntries(
      (await planVersionStatus(options)).version.items.map((i) => [
        i.item,
        i.state,
      ]),
    );
  try {
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "Q1", title: "Where does the count start?", kind: "question" },
        {
          item: "D1",
          title: "Count from one",
          kind: "decision",
          connections: [{ kind: "satisfies", to: "Q1" }],
        },
        { item: "K1", title: "Overflow", kind: "risk" },
        { item: "A1", title: "Counter user", kind: "actor" },
        // Replaced by D1: not to be built, so it does not hold finish back.
        {
          item: "D0",
          title: "Count from zero",
          kind: "decision",
          status: "superseded",
        },
        { item: "R1", title: "Starts the count" },
        { item: "C1", title: "Counter", kind: "component" },
        {
          item: "F1",
          title: "start()",
          kind: "function",
          parent: "C1",
          connections: [{ kind: "satisfies", to: "R1" }],
        },
      ],
    });
    assert.deepEqual(await states(), {
      Q1: "planned",
      D1: "planned",
      K1: "planned",
      A1: "planned",
      D0: "dropped",
      R1: "planned",
      C1: "planned",
      F1: "planned",
    });
    const q1 = async () => {
      const d = await planItemDetail({ ...options, item: "Q1" });
      return [d.status, d.answeredBy];
    };
    assert.deepEqual(await q1(), ["open", []]);
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "D1", status: "accepted" },
        { item: "K1", status: "implemented" },
        { item: "A1", status: "accepted" },
      ],
    });
    await createCodeLink({ ...options, record: "F1", selector: "start" });
    assert.deepEqual(await states(), {
      Q1: "built",
      D1: "built",
      K1: "built",
      A1: "built",
      D0: "dropped",
      R1: "built",
      C1: "built",
      F1: "built",
    });
    // An accepted decision that satisfies a question answers it.
    assert.deepEqual(await q1(), ["answered", ["plan:D1"]]);
    // R1 has no code of its own: status names what built it, F1 and its code.
    const r1 = (await planVersionStatus(options)).version.items.find(
      (i) => i.item === "R1",
    );
    assert.deepEqual(r1.builtThrough, [
      {
        item: "F1",
        title: "start()",
        links: [{ identity: "start", path: "ts/app.ts" }],
      },
    ]);
    // A component built through its parts shows built, not its recorded
    // "proposed".
    assert.equal(
      (await planItemDetail({ ...options, item: "C1" })).status,
      "built",
    );
    const next = await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v2" },
    });
    assert.equal(next.version.id, "v2");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("planning records are rows that follow the active revision, filled for an older store on its next write", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "M1", title: "Pricing", kind: "module" },
        {
          item: "F1",
          title: "Total",
          kind: "function",
          parent: "M1",
          location: { path: "src/pricing/total.ts" },
          connections: [{ kind: "depends-on", to: "M1" }],
        },
      ],
    });
    // What plan-version reads answer; the same from rows and from the plan
    // document (the fallback while rows are behind).
    const answers = async () => ({
      title: (await planItemDetail({ ...options, item: "F1" })).title,
      into: (await planItemDetail({ ...options, item: "M1" })).connections,
      parts: (await plannedParts({ ...options, item: "M1" })).items.map(
        (i) => i.id,
      ),
      atFolder: (
        await plannedAtPath({ ...options, path: "src/pricing" })
      ).items.map((i) => [i.item, i.state, i.inVersion]),
      codeAtCounts: (await planItemsWithCodeAt({ ...options, path: "ts" }))
        .counts,
      connections: (await planVersionConnections(options)).items,
      codeAt: (await planItemsWithCodeAt({ ...options, path: "ts" })).items.map(
        (i) => [i.item, i.state],
      ),
      partsInVersion: (
        await plannedPartsInVersion({ ...options, item: "M1" })
      ).items.map((i) => [i.item, i.state, i.inVersion]),
      atFolderBuilt: (await plannedAtPath({ ...options, path: "src/pricing" }))
        .counts.built,
      exact: [
        (await plannedAtPath({ ...options, path: "src/pricing", exact: true }))
          .total,
        (
          await plannedAtPath({
            ...options,
            path: "src/pricing/total.ts",
            exact: true,
          })
        ).total,
      ],
      batchedPaths: Object.entries(
        (await plannedAtPaths({ ...options, paths: ["src/pricing", "src"] }))
          .byPath,
      ).map(([path, answer]) => [path, answer.total, answer.counts.built]),
      batchedCode: Object.entries(
        (await planItemsWithCodeAtPaths({ ...options, paths: ["ts", "rs"] }))
          .byPath,
      ).map(([path, answer]) => [path, answer.total]),
      unplacedParts: (await plannedUnplaced(options)).items.map((i) => [
        i.item,
        i.parts,
      ]),
    });
    const read = async (use) => {
      const store = await openArchitectureStore(root, { readOnly: true });
      try {
        return use(store.db);
      } finally {
        closeArchitectureStore(store);
      }
    };
    const view = (db) => ({
      fresh: planRowsFresh(db),
      f1: planRecord(db, "F1")?.title,
      modules: planRecordsPage(db, {
        kind: "module",
        offset: 0,
        limit: 10,
      }).items.map((i) => i.id),
      into: connectionsInto(db, "plan:M1", 0, 10).items,
    });
    const expected = {
      fresh: true,
      f1: "Total",
      modules: ["M1"],
      into: [{ source: "plan:F1", kind: "depends-on" }],
    };
    assert.deepEqual(await read(view), expected);
    await createCodeLink({ ...options, record: "F1", selector: "start" });
    const fromRows = await answers();
    assert.deepEqual(fromRows, {
      title: "Total",
      into: [
        { direction: "in", kind: "depends-on", target: "plan:F1" },
        { direction: "in", kind: "part-of", target: "plan:F1" },
      ],
      parts: ["F1"],
      atFolder: [["F1", "built", true]],
      codeAtCounts: {
        total: 1,
        planned: 0,
        built: 1,
        unverified: 0,
        dropped: 0,
        carried: 0,
      },
      connections: [
        { from: "F1", to: "M1", kind: "depends-on" },
        { from: "F1", to: "M1", kind: "part-of" },
      ],
      codeAt: [["F1", "built"]],
      partsInVersion: [["F1", "built", true]],
      atFolderBuilt: 1,
      exact: [0, 1],
      batchedPaths: [
        ["src/pricing", 1, 1],
        ["src", 1, 1],
      ],
      batchedCode: [
        ["ts", 1],
        ["rs", 0],
      ],
      unplacedParts: [["M1", 1]],
    });
    // A later checkpoint moves the rows with it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "F1", title: "Grand total" }],
    });
    assert.equal(
      await read((db) => planRecord(db, "F1")?.title),
      "Grand total",
    );
    // A store from before rows existed: none until its next writable open;
    // meanwhile reads answer the same from the plan document.
    const beforeDrop = await answers();
    const store = await openArchitectureStore(root, { writer });
    store.db.exec("DROP TABLE plan_records; DROP TABLE plan_record_links");
    closeArchitectureStore(store);
    assert.equal(await read(planRowsFresh), false);
    assert.deepEqual(await answers(), beforeDrop);
    closeArchitectureStore(await openArchitectureStore(root, { writer }));
    assert.deepEqual(await read(view), { ...expected, f1: "Grand total" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("drift compares planned connections by kind, and a record's parent with the code's containment", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "T", title: "Repo", kind: "type" },
        {
          item: "L",
          title: "Load",
          kind: "method",
          parent: "T",
          connections: [
            { kind: "calls", to: "S" },
            { kind: "uses-type", to: "S" },
          ],
        },
        {
          item: "S",
          title: "Save",
          kind: "function",
          // Planned the reverse of the code (Load calls Save).
          connections: [
            { kind: "satisfies", to: "Q" },
            { kind: "calls", to: "L" },
          ],
        },
        // A requirement linked to the same code as the function that
        // satisfies it; and an item with no place yet.
        { item: "Q", title: "Saves the count" },
        { item: "U", title: "Undecided" },
      ],
    });
    for (const [record, selector] of [
      ["T", "Repo"],
      ["L", "Load"],
      ["S", "Save"],
      ["Q", "Save"],
    ])
      await createCodeLink({ ...options, record, selector });
    const drift = await planDrift(options);
    // Load's receiver is Repo (part-of met) and Load calls Save (calls met);
    // nothing in the code uses Save as a type, and Save does not call Load
    // (a call is met only the planned way). S and Q share Save, so S
    // satisfies Q holds, and Save's connections are S's, not Q's.
    assert.deepEqual(
      drift.missing.map((d) => [d.from, d.to, d.kind, d.codeKinds]),
      [
        ["plan:L", "plan:S", "uses-type", ["calls"]],
        ["plan:S", "plan:L", "calls", ["calls"]],
      ],
    );
    assert.deepEqual(drift.unplanned, []);
    assert.equal(drift.compared, 5);
    assert.deepEqual(
      (await plannedUnplaced(options)).items.map((i) => [
        i.item,
        i.state,
        i.inVersion,
      ]),
      [["U", "planned", true]],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("code links", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
