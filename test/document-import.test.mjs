// SPDX-License-Identifier: MIT
import test from "node:test";
import { takenBack } from "../dist/architecture/plan-compared.js";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  closeArchitectureStore,
  exportStoreBundle,
  exportStoreHistory,
  openArchitectureStore,
  readArchitectureFolder,
  readStoreIndex,
} from "../dist/architecture/store.js";
import {
  indexArchitecture,
  architectureDetail,
} from "../dist/architecture/model.js";
import { architectureHeadings } from "../dist/architecture/headings.js";
import {
  folderInventory,
  withImportInventory,
} from "../dist/architecture/import-policy.js";
import { createHash } from "node:crypto";
import {
  readAttachmentPage,
  revisionAttachments,
  selectAttachment,
} from "../dist/architecture/attachments.js";
import { recordImportLocation } from "../dist/architecture/import-locations.js";
import {
  mergeArchitectureImport,
  sourceRegistry,
} from "../dist/architecture/import-merge.js";
import {
  privateConflicts,
  sharedDesign,
  withLocalDesign,
} from "../dist/architecture/design-local.js";
import { storeHeadDocuments } from "../dist/architecture/design-next.js";
import { existsSync } from "node:fs";
import {
  documentationDirectory,
  projectDocumentationPath,
} from "../dist/shared/document-selection.js";
import { renderImportSummary } from "../dist/cli/import-summary.js";
const fixtures = resolve("test/fixtures/document-import");
const defaults = {
  directory: documentationDirectory,
  file: projectDocumentationPath,
};

test("default project selection imports doc/RST with linkable sections and unchanged docs/Markdown", async () => {
  const loaded = await readArchitectureFolder(fixtures, defaults);
  assert.deepEqual(
    loaded.documents.map((d) => d.path),
    ["doc/guide.rst", "docs/legacy.md"],
  );
  const index = indexArchitecture(loaded.documents);
  const headings = index.entities.filter((e) => e.kind === "heading");
  assert.deepEqual(
    headings.map((e) => e.name),
    [
      "Project guide",
      "Requirements",
      "Operations",
      "Existing guide",
      "Details",
    ],
  );
  const requirement = headings.find((e) => e.name === "Requirements");
  const rst = loaded.documents[0];
  assert.equal(
    architectureDetail(rst, requirement.pointer),
    "Requirements\n------------\n\nKeep the original document.\n",
  );
  assert.equal(
    headings.find((e) => e.name === "Existing guide").id,
    "heading:docs/legacy.md#existing-guide",
  );
  assert.equal(loaded.skipped.counts["unsupported-type"], 1);
  assert.equal(loaded.skipped.counts["outside-selection"], 1);
});

test("a single named file imports with original source text and sections", async () => {
  const loaded = await readArchitectureFolder(join(fixtures, "doc/guide.rst"));
  assert.equal(loaded.documents[0].path, "guide.rst");
  assert.match(loaded.documents[0].text, /Project guide\n=============/);
  assert.equal(
    indexArchitecture(loaded.documents).entities.filter(
      (e) => e.kind === "heading",
    ).length,
    3,
  );
  assert.equal(loaded.skipped.total, 0);
});

test("explicit include overrides default scope; exclude wins and is reported", async () => {
  const options = {
    ...defaults,
    include: ["engineering/**", "doc/", "docs/*.md"],
    exclude: ["doc/**"],
  };
  const loaded = await readArchitectureFolder(fixtures, options);
  assert.deepEqual(
    loaded.documents.map((d) => d.path),
    ["docs/legacy.md", "engineering/plan.txt"],
  );
  assert.ok(
    loaded.skipped.paths.some(
      (p) => p.path === "doc/guide.rst" && p.reason === "excluded",
    ),
  );
  const inventory = folderInventory(
    [
      { path: "doc/guide.rst", bytes: 10 },
      { path: "docs/legacy.md", bytes: 20 },
      { path: "engineering/plan.txt", bytes: 30 },
    ],
    "project-documents",
    options,
  );
  assert.deepEqual(
    inventory.included,
    loaded.documents.map((d) => d.path),
  );
  assert.equal(inventory.skipped.counts.excluded, 1);
  assert.deepEqual(inventory.excluded, [
    "doc/guide.rst (outside text-document import formats)",
  ]);
  assert.ok(
    loaded.excluded.every((path) =>
      path.endsWith(" (outside text-document import formats)"),
    ),
  );
  assert.deepEqual(
    (await readArchitectureFolder(fixtures, { include: [] })).documents,
    [],
  );
});

test("skip reports group reasons, bound paths, and state directory counts", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-document-import-"));
  try {
    for (let i = 0; i < 105; i++)
      await writeFile(
        join(scratch, `${i}.pdf`),
        "original unsupported fixture",
      );
    const loaded = await readArchitectureFolder(scratch);
    assert.equal(loaded.documents.length, 0);
    assert.equal(loaded.skipped.counts["unsupported-type"], 105);
    assert.equal(loaded.skipped.total, 105);
    assert.equal(loaded.skipped.paths.length, 100);
    assert.equal(loaded.skipped.truncated, 5);
    const rendered = renderImportSummary({
      committed: false,
      changes: { added: [], changed: [], removed: [] },
      skipped: loaded.skipped,
    });
    assert.match(rendered, /unsupported-type: 105/);
    assert.match(rendered, /path limit 100/);
    assert.match(rendered, /5 paths omitted/);
    assert.match(rendered, /directory counts exclude uninspected descendants/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("RST section hierarchy and duplicate slugs preserve original spans", () => {
  const text =
    "=========\nTop title\n=========\n\nBody.\n\nChild\n-----\n\nChild body.\n\nChild\n-----\n\nOther body.\n";
  const headings = architectureHeadings(text, "plan.rst");
  assert.deepEqual(
    headings.map((h) => [h.title, h.level, h.slug]),
    [
      ["Top title", 1, "top-title"],
      ["Child", 2, "child"],
      ["Child", 2, "child-1"],
    ],
  );
  assert.equal(headings[0].text, text);
  assert.equal(headings[1].end, headings[2].line);
  assert.equal(
    architectureHeadings(
      "Literal::\n\n    Example\n    =======\n",
      "example.rst",
    ).length,
    0,
  );
});

test("glob matching supports zero-depth **, ?, literals, and rejects escaping paths", async () => {
  const loaded = await readArchitectureFolder(fixtures, {
    include: ["**/legac?.md"],
  });
  assert.deepEqual(
    loaded.documents.map((d) => d.path),
    ["docs/legacy.md"],
  );
  assert.throws(
    () =>
      folderInventory([{ path: "docs/legacy.md", bytes: 1 }], "all-text", {
        include: ["**/*.md", "../*"],
      }),
    /relative paths/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    readArchitectureFolder(fixtures, { signal: controller.signal }),
    { name: "AbortError" },
  );
});

test("RST heading identities survive a refresh with an unrelated section inserted", async () => {
  const { prepareHeadingIdentities, identifiedHeadings } = await import(
    "../dist/architecture/heading-identities.js"
  );
  const loaded = await readArchitectureFolder(join(fixtures, "doc/guide.rst"));
  const current = prepareHeadingIdentities([], loaded.documents);
  const before = identifiedHeadings(current).headings.get("guide.rst");
  const next = prepareHeadingIdentities(current, [
    {
      path: "guide.rst",
      text:
        loaded.documents[0].text +
        "\nAppendix\n--------\n\nAdditional information.\n",
    },
  ]);
  const after = identifiedHeadings(next).headings.get("guide.rst");
  for (const heading of before)
    assert.equal(after.find((h) => h.title === heading.title).id, heading.id);
  assert.equal(after.length, 4);
});

test("oversized documents are rejected with a too-large discovery reason", async () => {
  const tooLarge = (error) => {
    assert.match(
      error.message,
      /large.rst exceeds the 16 MiB document limit|16 MiB/,
    );
    assert.equal(error.skipped.counts["too-large"], 1);
    assert.equal(error.skipped.paths[0].path, "large.rst");
    return true;
  };
  assert.throws(
    () => folderInventory([{ path: "large.rst", bytes: 16 * 1024 * 1024 + 1 }]),
    tooLarge,
  );
  const scratch = await mkdtemp(
    join(tmpdir(), "pymtheg-document-import-size-"),
  );
  try {
    const file = join(scratch, "large.rst");
    await writeFile(file, "");
    await truncate(file, 16 * 1024 * 1024 + 1);
    for (const input of [scratch, file])
      await assert.rejects(readArchitectureFolder(input), tooLarge);
    // A folder import keeps it as an attachment: path, size and SHA-256,
    // streamed, never a document; the inventory records it.
    const kept = await readArchitectureFolder(scratch, { attachLarge: true });
    const sha256 = createHash("sha256")
      .update(Buffer.alloc(16 * 1024 * 1024 + 1))
      .digest("hex");
    assert.deepEqual(kept.documents, []);
    assert.deepEqual(kept.attachments, [
      { path: "large.rst", bytes: 16 * 1024 * 1024 + 1, sha256 },
    ]);
    const [inventory] = withImportInventory(
      [],
      "docs",
      [],
      "folder:docs",
      0,
      kept.attachments,
    );
    assert.deepEqual(JSON.parse(inventory.text).attachments, kept.attachments);
    // read_architecture reads it from the source a page at a time, only
    // while the file still holds the recorded content.
    const [recorded] = revisionAttachments([
      { ...inventory, text: inventory.text.replace('"docs"', '"."') },
    ]);
    // An attachment is its source plus its path: a path two sources keep
    // is refused without a source, never read from the first.
    assert.equal(recorded.sourceId, "folder:docs");
    // A numeric ending is part of the ID unless the inventory had to
    // take a different name because the first one was already occupied.
    const [twin] = revisionAttachments(
      withImportInventory(
        [],
        "other",
        [],
        "folder:docs-2",
        0,
        kept.attachments,
      ),
    );
    assert.equal(twin.sourceId, "folder:docs-2");
    assert.throws(
      () => selectAttachment([recorded, twin], "large.rst"),
      /large.rst is kept by 2 import sources; choose one with source: "folder:docs", "folder:docs-2"/,
    );
    assert.equal(
      selectAttachment([recorded, twin], "large.rst", "folder:docs-2"),
      twin,
    );
    assert.equal(
      selectAttachment([recorded, twin], "large.rst", "other"),
      twin,
    );
    assert.equal(selectAttachment([recorded], "large.rst"), recorded);
    // A source outside the project is shared by a label: read from where
    // this machine imported it, and never from the label as a path.
    const external = {
      ...recorded,
      source: "External source (machine-local location omitted)",
      sourceId: "folder:external",
    };
    const unknown = await readAttachmentPage(scratch, external, 0);
    assert.equal(unknown.state, "outside-project");
    assert.match(unknown.message, /import that folder again here/);
    await recordImportLocation(scratch, "folder:external", scratch);
    assert.equal(
      (await readAttachmentPage(scratch, external, 0)).state,
      "present",
    );
    // A link out of the source's root is never followed.
    const elsewhere = await mkdtemp(join(tmpdir(), "pymtheg-elsewhere-"));
    await writeFile(join(elsewhere, "secret.txt"), "outside");
    await symlink(join(elsewhere, "secret.txt"), join(scratch, "linked.txt"));
    const linked = await readAttachmentPage(
      scratch,
      { ...recorded, path: "linked.txt", bytes: 7 },
      0,
    );
    assert.deepEqual([linked.state, linked.text], ["outside-project", null]);
    await rm(join(scratch, "linked.txt"));
    await rm(elsewhere, { recursive: true, force: true });
    const page = await readAttachmentPage(scratch, recorded, 0);
    assert.equal(page.state, "present");
    assert.equal(page.text.length, 64 * 1024);
    assert.equal(page.nextByteOffset, 64 * 1024);
    // Rewritten in place with its size and modification time kept: the
    // content no longer matches, so nothing is read.
    const { atime, mtime } = await stat(file);
    const handle = await open(file, "r+");
    await handle.write(Buffer.from("Z"), 0, 1, 0);
    await handle.close();
    await utimes(file, atime, mtime);
    const rewritten = await readAttachmentPage(scratch, recorded, 0);
    assert.deepEqual([rewritten.state, rewritten.text], ["changed", null]);
    await truncate(file, 16 * 1024 * 1024 + 2);
    assert.equal(
      (await readAttachmentPage(scratch, recorded, 0)).state,
      "changed",
    );
    // An attach pattern keeps a matching file as an attachment whatever its
    // size; an excluded one stays out.
    const small = join(scratch, "export.json");
    await writeFile(small, '{"generated":true}');
    const named = await readArchitectureFolder(scratch, {
      attachLarge: true,
      attach: ["*.json"],
    });
    assert.deepEqual(
      named.attachments.map((a) => [a.path, a.bytes]),
      [
        ["export.json", 18],
        ["large.rst", 16 * 1024 * 1024 + 2],
      ],
    );
    assert.deepEqual(named.documents, []);
    const left = await readArchitectureFolder(scratch, {
      attachLarge: true,
      attach: ["*.json"],
      exclude: ["export.json"],
    });
    assert.deepEqual(
      left.attachments.map((a) => a.path),
      ["large.rst"],
    );
    await rm(small);
    // Past the attachment limit the import is refused, before any read.
    await truncate(file, 1024 * 1024 * 1024 + 1);
    await assert.rejects(
      readArchitectureFolder(scratch, { attachLarge: true }),
      /large.rst is larger than the 1 GiB limit for an attachment/,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("RST headings: adornments, titles and the constructs that are not headings", () => {
  for (const [text, titles] of [
    ["=========\n  Title  \n=========\n\nBody\n", ["Title"]],
    ["Long title here\n=====\n\nBody\n", ["Long title here"]],
    ["Title\n=====\nSub\n---\n\nbody\n", ["Title", "Sub"]],
    ["Literal::\n\n    Title\n    =====\n\n    Body\n", []],
    [
      ".. code-block:: text\n\n    =========\n      Title\n    =========\n\n    Body\n",
      [],
    ],
    ["Paragraph.\n\n---------\n\nMore prose.\n", []],
    [
      "=====  =====\nName   Value\n=====  =====\nOne    Two\n=====  =====\n",
      [],
    ],
    ...["* item one", "- item", "+ item"].map((t) => [`${t}\n----\n`, []]),
    ["Ex\n::\n", []],
    ["1. Intro\n========\n", ["1. Intro"]],
    ...[..."?!$%&(),/;@[\\]{|}"].map((p) => [
      `What now?\n${p.repeat(9)}\n\nBody\n`,
      ["What now?"],
    ]),
  ]) {
    const headings = architectureHeadings(text, "document.rst");
    assert.deepEqual(
      headings.map((heading) => heading.title),
      titles,
      text,
    );
    for (const heading of headings)
      assert.equal(
        heading.text,
        text.split("\n").slice(heading.line, heading.end).join("\n"),
      );
  }
  for (const title of ["Title #", "Phase {#one}"]) {
    const text = `${title}\n${"=".repeat(title.length)}\n\nBody\n`;
    const [heading] = architectureHeadings(text, "literal.rst");
    assert.equal(heading.key, title);
    assert.equal(Object.hasOwn(heading, "anchor"), false);
    assert.deepEqual(
      indexArchitecture([{ path: "literal.rst", text }])
        .entities.filter((entity) => entity.kind === "heading")
        .map((entity) => entity.name),
      [title],
    );
  }
});

test("human import preview lists source changes without committing the architecture", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-import-text-"));
  try {
    const source = join(root, "source"),
      project = join(root, "project");
    await mkdir(source);
    await mkdir(project);
    await writeFile(join(source, "decisions.md"), "# Design\nRetain backups.");
    const run = spawnSync(
      process.execPath,
      [
        "dist/cli/main.js",
        "import-architecture",
        source,
        "--into",
        project,
        "--preview",
        "--format",
        "text",
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /preview — no changes saved/);
    assert.match(run.stdout, /Added:/);
    assert.match(run.stdout, /decisions.md/);
    assert.doesNotMatch(run.stdout, /^\{/);
    // A private source: saved in the planning store, never written to the
    // committed design folder, and kept when the folder is loaded again.
    const saved = spawnSync(
      process.execPath,
      [
        "dist/cli/main.js",
        "import-architecture",
        source,
        "--into",
        project,
        "--private",
        "--format",
        "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    const documents = join(project, ".pymtheg/design/documents");
    assert.equal(existsSync(join(documents, "decisions.md")), false);
    for (const name of await readdir(documents, { recursive: true }))
      assert.doesNotMatch(
        await readFile(join(documents, name), "utf8").catch(() => ""),
        /Retain backups|decisions\.md/,
        name,
      );
    const store = await openArchitectureStore(project, { readOnly: true });
    let held;
    try {
      held = storeHeadDocuments(store);
      // Exports leave the private source out as the folder does; the
      // checkpoint that only imported it is exported under a fixed label.
      const head = readStoreIndex(store).id;
      const privateText = /Retain backups|decisions\.md/;
      assert.doesNotMatch(
        JSON.stringify(exportStoreBundle(store, head)),
        privateText,
      );
      const archive = exportStoreHistory(store);
      assert.doesNotMatch(JSON.stringify(archive), privateText);
      assert.equal(
        archive.revisions.find((r) => r.id === head).label,
        "A change to a private design source",
      );
      assert.match(
        JSON.stringify(exportStoreHistory(store, { includePrivate: true })),
        privateText,
      );
    } finally {
      closeArchitectureStore(store);
    }
    assert.ok(held.some((d) => d.path === "decisions.md"));
    const shared = sharedDesign(held);
    assert.equal(
      shared.some((d) => d.path === "decisions.md"),
      false,
    );
    const loaded = withLocalDesign(shared, held);
    assert.ok(loaded.some((d) => d.path === "decisions.md"));
    assert.deepEqual(sharedDesign(loaded), shared);
    // A shared source's own inventory can look like a numbered private one.
    const id = sourceRegistry(held).sources[0].id + "-2";
    const inventory = withImportInventory([], "manual", [], id);
    const combined = mergeArchitectureImport(held, inventory, {
      id,
      kind: "folder",
      label: "Manual",
    });
    assert.deepEqual(
      sharedDesign(combined.documents).filter((d) =>
        d.path.startsWith(".pymtheg-imports/"),
      ),
      inventory,
    );
    // A pulled shared document at the private path keeps its text: the
    // private one never replaces it, and the collision is named.
    const team = "# Team decision\n";
    const pulled = withLocalDesign(
      [...shared, { path: "decisions.md", text: team }],
      held,
    );
    const teamText = (documents) =>
      documents.find((d) => d.path === "decisions.md")?.text;
    assert.equal(teamText(pulled), team);
    assert.equal(teamText(sharedDesign(pulled)), team);
    assert.deepEqual(
      privateConflicts(pulled).map((c) => c.path),
      ["decisions.md"],
    );
    // A source made private since stays private when an earlier checkpoint,
    // which shared it, is restored: its text stays out of the folder.
    const later = join(root, "later");
    await mkdir(later);
    const cli = (...args) => {
      const ran = spawnSync(process.execPath, ["dist/cli/main.js", ...args], {
        encoding: "utf8",
      });
      assert.equal(ran.status, 0, ran.stdout + ran.stderr);
      return ran.stdout;
    };
    const into = (...more) =>
      cli("import-architecture", source, "--into", later, ...more);
    into("--format", "json");
    const sharedAt = JSON.parse(
      cli("plan", "checkpoints", "--root", later, "--json"),
    ).current;
    const laterDocuments = join(later, ".pymtheg/design/documents");
    assert.ok(existsSync(join(laterDocuments, "decisions.md")));
    await writeFile(
      join(source, "decisions.md"),
      "# Design\nRetain backups privately.",
    );
    into("--private", "--format", "json");
    assert.equal(existsSync(join(laterDocuments, "decisions.md")), false);
    // What is private stays as it is: going back is told without it.
    const before = await openArchitectureStore(later, { readOnly: true });
    try {
      const { active, ...undone } = await takenBack(before, sharedAt);
      assert.notEqual(active, sharedAt);
      assert.deepEqual(undone, {
        ...{ changed: 0, back: 0, documents: 0, inUse: [] },
        gone: { count: 0, first: [] },
      });
    } finally {
      closeArchitectureStore(before);
    }
    cli("plan", "restore", sharedAt, "--root", later, "--json");
    assert.equal(existsSync(join(laterDocuments, "decisions.md")), false);
    const laterStore = await openArchitectureStore(later, { readOnly: true });
    try {
      assert.match(
        storeHeadDocuments(laterStore).find((d) => d.path === "decisions.md")
          ?.text ?? "",
        /privately/,
      );
    } finally {
      closeArchitectureStore(laterStore);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
