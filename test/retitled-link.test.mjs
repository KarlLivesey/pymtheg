// SPDX-License-Identifier: MIT
import { relationshipText } from "../dist/architecture/headings.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareHeadingIdentities } from "../dist/architecture/heading-identities.js";
import { indexArchitecture } from "../dist/architecture/model.js";
import {
  projectEvidenceSnapshot,
  openArchitectureWork,
} from "../dist/architecture/work.js";
import { proposeContractChange } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
const signal = new AbortController().signal;
test("retitled linked heading asks for review; explicit acknowledgement preserves original proposal provenance", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-retitle-review-")),
    app = studio.createStudioService(root);
  try {
    const baseline = await imports.importArchitecture(
      app.architecture,
      "Original architecture",
      [
        {
          path: "decision.md",
          text: "## Write ahead log {#storage}\nUse WAL.",
        },
      ],
      signal,
    );
    const heading = baseline.entities.find((e) => e.kind === "heading");
    const base = proposeContractChange("D1", heading, baseline.id);
    const proposal = {
      ...base,
      title: "Adopt WAL",
      status: "accepted",
      // A second connection kind to the same target still gives one finding.
      links: [...base.links, { kind: "depends-on", target: heading.id }],
    };
    const planned = await studio.savePlanItem(
      app,
      baseline.id,
      proposal,
      "Accept WAL",
      signal,
    );
    assert.deepEqual(
      await queries.architectureWork(app.architecture, app.sources, planned.id),
      [],
    );
    const changed = await edits.editArchitectureDocument(
      app.architecture,
      planned.id,
      "decision.md",
      "## Separate journal {#storage}\nUse a separate journal.",
      "Change storage",
      signal,
    );
    const issues = await queries.architectureWork(
      app.architecture,
      app.sources,
      changed.id,
    );
    assert.equal(issues.length, 1);
    assert.equal(issues[0].kind, "retitled-target");
    assert.equal(issues[0].target, heading.id);
    assert.match(issues[0].message, /Write ahead log/);
    assert.match(issues[0].message, /Separate journal/);
    const accepted = await studio.savePlanItem(
      app,
      changed.id,
      { ...proposal, linkReviewRevision: changed.id },
      "Review linked title",
      signal,
      { document: "architecture/plan.json", originalId: "D1" },
    );
    assert.deepEqual(
      await queries.architectureWork(
        app.architecture,
        app.sources,
        accepted.id,
      ),
      [],
    );
    const record = await queries.architectureRecord(
      app.architecture,
      accepted.id,
      "plan:D1",
    );
    assert.equal(record.data.originRevision, baseline.id);
    assert.equal(record.data.linkReviewRevision, changed.id);
    const newer = await edits.editArchitectureDocument(
      app.architecture,
      accepted.id,
      "decision.md",
      "## Journal with fsync {#storage}\nUse a separate journal.",
      "Another rename",
      signal,
    );
    assert.ok(
      (
        await queries.architectureWork(app.architecture, app.sources, newer.id)
      ).some((i) => i.kind === "retitled-target"),
    );
  } finally {
    await studio.close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("unchanged heading titles still require relationship review after subsection content changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-content-link-review-")),
    app = studio.createStudioService(root);
  try {
    const base = await imports.importArchitecture(
      app.architecture,
      "Durability",
      [
        {
          path: "design.md",
          text: "## NFR-7 Durability\n### Acknowledgement\nfsync before ack",
        },
      ],
      signal,
    );
    const heading = base.entities.find(
      (e) => e.kind === "heading" && e.name.includes("NFR-7"),
    );
    const proposal = {
      ...proposeContractChange("D1", heading, base.id),
      status: "accepted",
      title: "Use durable writes",
    };
    const planned = await studio.savePlanItem(
      app,
      base.id,
      proposal,
      "Accept durability",
      signal,
    );
    const changed = await edits.editArchitectureDocument(
      app.architecture,
      planned.id,
      "design.md",
      "## NFR-7 Durability\n### Acknowledgement\nNO fsync",
      "Relax durability",
      signal,
    );
    const issues = await queries.architectureWork(
      app.architecture,
      app.sources,
      changed.id,
    );
    assert.ok(
      issues.some(
        (i) => i.kind === "changed-target" && i.target === heading.id,
      ),
    );
    const reviewed = await studio.savePlanItem(
      app,
      changed.id,
      { ...proposal, linkReviewRevision: changed.id },
      "Review relationship",
      signal,
      { document: "architecture/plan.json", originalId: "D1" },
    );
    assert.deepEqual(
      await queries.architectureWork(
        app.architecture,
        app.sources,
        reviewed.id,
      ),
      [],
    );
  } finally {
    await studio.close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved linked target retains the reviewed identity and reports its old and new paths", () => {
  const original = {
    path: "ops.md",
    text: "## Backups\nKeep daily backups.\n",
  };
  const baseline = indexArchitecture(prepareHeadingIdentities([], [original]));
  const target = baseline.entities.find((e) => e.kind === "heading");
  const plan = {
    path: "architecture/plan.json",
    text: JSON.stringify({
      schema: "pymtheg.plan/v1",
      items: [
        {
          ...proposeContractChange("D1", target, baseline.id),
          status: "accepted",
        },
      ],
    }),
  };
  const next = indexArchitecture(
    prepareHeadingIdentities(
      [original],
      [
        { ...original, path: "legacy/ops.md" },
        { path: "ops.md", text: "## Backups\nNo backups; rely on replicas.\n" },
        plan,
      ],
    ),
  );
  const issues = openArchitectureWork(
    next,
    new Map([
      [baseline.id, projectEvidenceSnapshot(baseline, new Set([target.id]))],
    ]),
  );
  const moved = issues.find((i) => i.kind === "moved-target");
  assert.ok(moved);
  assert.match(moved.message, /from ops.md to legacy\/ops.md/);
  assert.equal(
    issues.some((i) => i.kind === "changed-target"),
    false,
  );
});

test("relationship review ignores prose formatting but not words, code or preformatted whitespace", () => {
  const original = "# Backups\n\nKeep nightly full backups for thirty days.\n";
  for (const formatted of [
    original.replace("\n\n", "\n\n\n"),
    original.replaceAll("\n", "\r\n"),
    original.replace("days.", "days. ") + "\n",
    original.replace("full backups", "full\nbackups"),
  ])
    assert.equal(relationshipText(formatted), relationshipText(original));
  assert.notEqual(
    relationshipText(original.replace("Keep", "Do not keep")),
    relationshipText(original),
  );
  for (const text of [
    "```\nleft\n\n\nright\n```",
    "<pre>\nleft\n\n\nright\n</pre>",
    "    code\n\n\n    value",
  ])
    assert.equal(relationshipText(text), text);
  assert.notEqual(
    relationshipText("# Data\n\n```yaml\na:\n  b: 1\n```"),
    relationshipText("# Data\n\n```yaml\na:\nb: 1\n```"),
  );
});

test("target comparison shows only the changed lines and bounds retained text", async () => {
  const { textChange, linkedTextChange } = await import(
    "../dist/architecture/text-change.js"
  );
  assert.deepEqual(
    textChange("# Backups\nkeep 30 days\nend", "# Backups\nkeep 60 days\nend"),
    {
      line: 2,
      removed: ["keep 30 days"],
      added: ["keep 60 days"],
      truncated: false,
    },
  );
  assert.equal(
    textChange("x".repeat(13000), "y".repeat(13000)).truncated,
    true,
  );
  const before = "## Requests\n```yaml\nretries: 3\n```\n";
  assert.deepEqual(
    linkedTextChange(
      before,
      before.replace("retries: 3", "retries: 0").replaceAll("\n", "\r\n"),
    ),
    {
      line: 3,
      removed: ["retries: 3"],
      added: ["retries: 0"],
      truncated: false,
      lineEndingsNormalized: true,
    },
  );
});
