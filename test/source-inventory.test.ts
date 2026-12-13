// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as studio from "../dist/studio/service.js";
test("large source inventories remain usable and defer excess text until a file is opened", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-source-inventory-"));
  let service;
  try {
    for (let i = 0; i < 140; i++)
      await writeFile(join(root, `file${i}.pym`), "flow main() -> Unit {}");
    const big = "//" + "x".repeat(1024 * 1024) + "\nflow main() -> Unit {}";
    for (let i = 0; i < 10; i++)
      await writeFile(join(root, `large${i}.pym`), big);
    // The failed read must leave room to preload the seventh large file.
    await writeFile(
      join(root, "large5-broken.pym"),
      Buffer.alloc(1024 * 1024, 255),
    );
    await mkdir(join(root, "evidence"));
    await writeFile(join(root, "evidence", "old.pym"), "not a source");
    service = studio.createStudioService(root, "file0.pym");
    const project = await studio.project(service);
    assert.equal(project.files.length, 150);
    assert.ok(project.inventoryWarnings?.some((w) => w.includes("broken.pym")));
    const unloaded = project.files.find((f) => f.loaded === false);
    assert.ok(unloaded);
    assert.equal(unloaded.path, "large7.pym");
    assert.equal(unloaded.text, "");
    assert.ok(
      project.files.reduce((n, f) => n + Buffer.byteLength(f.text), 0) <=
        8 * 1024 * 1024,
    );
    const loaded = await studio.sourceFile(service, unloaded.path);
    assert.equal(loaded.text, big);
    assert.equal(loaded.loaded, true);
    assert.ok(!project.files.some((f) => f.path.startsWith("evidence/")));
  } finally {
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

test("an unreadable neighbouring directory warns without taking the selected source offline", async (t) => {
  if (process.getuid?.() === 0) {
    t.skip("Root bypasses filesystem permissions");
    return;
  }
  const { chmod } = await import("node:fs/promises");
  const { analyseFile } = await import("../dist/analysis/index.js");
  const root = await mkdtemp(join(tmpdir(), "pym-inventory-denied-"));
  const restricted = join(root, "restricted");
  let service;
  try {
    await writeFile(
      join(root, "main.pym"),
      "flow main() -> Bool {return true;}",
    );
    await mkdir(restricted);
    await writeFile(join(restricted, "hidden.pym"), "broken source");
    await chmod(restricted, 0);
    service = studio.createStudioService(root, "main.pym");
    const project = await studio.project(service);
    assert.deepEqual(
      project.files.map((f) => f.path),
      ["main.pym"],
    );
    assert.ok(project.inventoryWarnings?.some((w) => w.includes("restricted")));
    const { report } = analyseFile(join(root, "main.pym"), () => {}, {
      root,
      related: true,
    });
    assert.equal(
      report.diagnostics.filter((d) => d.severity === "error").length,
      0,
    );
    assert.ok(
      report.diagnostics.some(
        (d) => d.code === "L003" && d.span.file === restricted,
      ),
    );
  } finally {
    await (service && studio.close(service));
    await chmod(restricted, 0o700);
    await rm(root, { recursive: true, force: true });
  }
});

test("generated Rust and Go folders are excluded by default and can be opted into explicitly", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-generated-inventory-"));
  let service;
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "target"));
    await mkdir(join(root, "vendor"));
    await writeFile(join(root, "src", "main.pym"), "flow main() -> Unit {}");
    await writeFile(
      join(root, "target", "generated.pym"),
      "generated template",
    );
    await writeFile(join(root, "vendor", "api.pym"), "op external() -> Unit;");
    service = studio.createStudioService(root, "src/main.pym");
    assert.deepEqual(
      (await studio.project(service)).files.map((f) => f.path),
      ["src/main.pym"],
    );
    await mkdir(join(root, ".pymtheg"), { recursive: true });
    await writeFile(
      join(root, ".pymtheg/settings.json"),
      JSON.stringify({
        version: 1,
        scenarios: {},
        sources: { include: ["src/**/*.pym", "vendor/**/*.pym"] },
      }),
    );
    assert.deepEqual(
      (await studio.project(service)).files.map((f) => f.path).sort(),
      ["src/main.pym", "vendor/api.pym"],
    );
    const { analyseFile } = await import("../dist/analysis/index.js");
    await writeFile(
      join(root, "src", "main.pym"),
      'import "../vendor/api.pym"; flow main() -> Unit {call external();}',
    );
    const { report } = analyseFile(join(root, "src", "main.pym"), () => {}, {
      root,
      related: true,
    });
    assert.equal(
      report.snapshot.files.length,
      2,
      "Explicit imports remain part of the checked design",
    );
    assert.equal(
      report.diagnostics.filter((d) => d.severity === "error").length,
      0,
    );
  } finally {
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

test("explicit source roots prune unrelated directories before attempting to read them", async (t) => {
  if (process.getuid?.() === 0) {
    t.skip("Root bypasses filesystem permissions");
    return;
  }
  const { chmod } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "pym-root-pruning-")),
    unrelated = join(root, "archive");
  let service;
  try {
    await mkdir(join(root, "src"));
    await mkdir(unrelated);
    await chmod(unrelated, 0);
    await writeFile(join(root, "src", "main.pym"), "flow main() -> Unit {}");
    await mkdir(join(root, ".pymtheg"), { recursive: true });
    await writeFile(
      join(root, ".pymtheg/settings.json"),
      JSON.stringify({
        version: 1,
        scenarios: {},
        sources: { include: ["src/**/*.pym"] },
      }),
    );
    service = studio.createStudioService(root, "src/main.pym");
    const project = await studio.project(service);
    assert.deepEqual(
      project.files.map((f) => f.path),
      ["src/main.pym"],
    );
    assert.deepEqual(project.inventoryWarnings, []);
    const { analyseFile } = await import("../dist/analysis/index.js");
    const { report } = analyseFile(join(root, "src", "main.pym"), () => {}, {
      root,
      related: true,
      sourcePolicy: { include: ["src/**/*.pym"] },
    });
    assert.equal(
      report.diagnostics.some((d) => d.code === "L003"),
      false,
    );
  } finally {
    await (service && studio.close(service));
    await chmod(unrelated, 0o700);
    await rm(root, { recursive: true, force: true });
  }
});
