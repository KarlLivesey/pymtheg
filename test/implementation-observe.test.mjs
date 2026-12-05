// SPDX-License-Identifier: MIT
// Capturing code: the observe command and the observed graph it produces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "../dist/shared/identity.js";
import { observeTypescript } from "../dist/implementation/typescript.js";
import { readObservedGraph } from "../dist/implementation/schema.js";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  symlink,
  mkdir,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { captureImplementation } from "../dist/implementation/capture.js";
import { discoverImplementationFiles } from "../dist/implementation/files.js";
import {
  observationDocuments,
  decodeObservation,
} from "../dist/implementation/storage.js";
import { queryImplementation } from "../dist/implementation/query-runner.js";
import * as studio from "../dist/studio/service.js";

const version = { label: "working tree", gitCommit: null, dirty: true };
const sources = (input) =>
  Object.entries(input).map(([path, text]) => ({
    path,
    text,
    hash: hash(text),
  }));
test("observed graph resolves real imports, calls and methods while distinguishing unfinished code", () => {
  const graph = observeTypescript(
    sources({
      "service.ts":
        'export function charge(id: string): boolean { return true; } export function empty(): void {} export function pending(): boolean { throw new Error("Not implemented"); } export interface Port { send(): void; }',
      "main.ts":
        'import { charge as pay } from "./service.js"; class Checkout { run() { return pay("order"); } } const checkout = new Checkout(); checkout.run();',
    }),
    version,
  );
  assert.equal(graph.coverage.declarations, "complete");
  assert.equal(graph.coverage.relationships, "partial");
  assert.equal(graph.completeness, "partial");
  assert.equal(graph.nodes.find((node) => node.name === "empty").body, "empty");
  assert.equal(
    graph.nodes.find((node) => node.name === "pending").body,
    "fail-fast",
  );
  assert.equal(
    graph.nodes.find((node) => node.name === "Port").body,
    "declaration-only",
  );
  assert.equal(
    graph.nodes.find((node) => node.qualifiedName === "Port.send").body,
    "declaration-only",
  );
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.kind === "calls" &&
        edge.from === "main.ts#method:Checkout.run" &&
        edge.to === "service.ts#function:charge",
    ),
  );
  assert.ok(
    graph.edges.some(
      (edge) => edge.kind === "imports" && edge.to === "file:service.ts",
    ),
  );
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.kind === "calls" && edge.to === "main.ts#method:Checkout.run",
    ),
  );
  assert.ok(
    graph.edges.some(
      (edge) => edge.resolution === "unresolved" && edge.targetName === "Error",
    ),
  );
  assert.ok(graph.nodes.every((node) => !node.span.file.startsWith("/")));
});
test("observation identity comes from source bytes rather than labels or clocks; syntax holes remain partial", () => {
  const input = sources({ "a.ts": "export const ready = () => true;" });
  const first = observeTypescript(input, version);
  const second = observeTypescript(input, { ...version, label: "release 2" });
  assert.equal(first.snapshotId, second.snapshotId);
  const changed = observeTypescript(
    sources({ "a.ts": "export const ready = () => false;" }),
    version,
  );
  assert.notEqual(changed.snapshotId, first.snapshotId);
  const partial = observeTypescript(
    sources({ "a.ts": input[0].text, "broken.ts": "function missing( {" }),
    version,
  );
  assert.equal(partial.completeness, "partial");
  assert.ok(partial.diagnostics.some((item) => item.span.file === "broken.ts"));
  assert.ok(
    partial.nodes.some(
      (node) => node.name === "ready" && node.body === "present",
    ),
  );
  assert.throws(
    () =>
      observeTypescript([{ ...input[0], hash: hash("different") }], version),
    /hash/,
  );
  const malformed = structuredClone(first);
  malformed.nodes[0].span.end = 100000;
  assert.throws(() => readObservedGraph(malformed), /source provenance/);
});

test("a parser-recovered declaration is unparsed, never an empty implementation", () => {
  const text =
    "// Header\r\n// Second line\r\nexport function half(n: number {";
  const good = "export function empty() {}";
  const graph = observeTypescript(
    [
      { path: "broken.ts", text, hash: hash(text) },
      { path: "good.ts", text: good, hash: hash(good) },
    ],
    { label: "Imperfect parse", gitCommit: null, dirty: true },
  );
  const broken = graph.nodes.find((n) => n.name === "half");
  assert.equal(broken.body, "unparsed");
  assert.equal(broken.bodyHash, null);
  assert.match(broken.signature, /Unparsed/);
  assert.equal(graph.nodes.find((n) => n.name === "empty").body, "empty");
  assert.equal(graph.coverage.declarations, "partial");
});

test("observation CLI captures real code without executing it or modifying the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-observed-cli-"));
  try {
    const a = "export function value(): number { return 1; }";
    const b =
      'import { value } from "./a.js"; export function run(): number { return value(); }';
    await writeFile(join(root, "a.ts"), a);
    await writeFile(join(root, "b.ts"), b);
    const cli = (...args) =>
      spawnSync(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          "observe",
          "a.ts",
          "b.ts",
          "--root",
          root,
          "--format",
          "json",
          ...args,
        ],
        { encoding: "utf8" },
      );
    const initial = cli("--label", "Initial code");
    assert.equal(initial.status, 0, initial.stderr + initial.stdout);
    const graph = JSON.parse(initial.stdout);
    assert.equal(graph.version.label, "Initial code");
    assert.ok(
      graph.edges.some(
        (edge) => edge.kind === "calls" && edge.to === "a.ts#function:value",
      ),
    );
    assert.equal(graph.files.find((file) => file.path === "b.ts").text, b);
    assert.equal(await readFile(join(root, "b.ts"), "utf8"), b);
    const unchanged = JSON.parse(cli("--label", "Named version").stdout);
    assert.equal(unchanged.snapshotId, graph.snapshotId);
    await writeFile(join(root, "b.ts"), "export function broken( {");
    const partial = cli();
    assert.equal(partial.status, 2, partial.stderr);
    assert.equal(JSON.parse(partial.stdout).coverage.declarations, "partial");
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      captureImplementation(root, ["a.ts"], "Cancelled", cancelled.signal),
      /abort/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("observe --list discovers candidates without parsing source or retaining metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-list-code-"));
  try {
    await writeFile(join(root, "bad.ts"), Buffer.from([255]));
    const listed = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "observe",
        "--root",
        root,
        "--list",
        "--format",
        "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout).files, ["bad.ts"]);
    const invalid = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "observe",
        "--root",
        root,
        "--list",
        "--retain",
      ],
      { encoding: "utf8" },
    );
    assert.equal(invalid.status, 3);
    assert.match(invalid.stderr, /omit files, --retain/);
    await assert.rejects(
      readFile(join(root, ".pymtheg/shared", "architecture.sqlite")),
      { code: "ENOENT" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("observing a directory explains how to browse its files first", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-observe-folder-"));
  try {
    await assert.rejects(
      captureImplementation(
        root,
        ["."],
        "Folder",
        new AbortController().signal,
      ),
      /Choose source files.*observe --list --directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("oversized code is named and omitted while good files retain exact source and coverage", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-code-oversize-"));
  const signal = new AbortController().signal;
  try {
    const good = "export function ready(){return true;}";
    await writeFile(join(root, "good.ts"), good);
    await writeFile(join(root, "vendor.js"), " ".repeat(2 * 1024 * 1024 + 1));
    const inventory = await discoverImplementationFiles(root, ".", signal);
    assert.ok(inventory.files.includes("vendor.js"));
    assert.match(inventory.warnings.join("\n"), /vendor.js.*2 MiB/);
    const graph = await captureImplementation(
      root,
      ["vendor.js", "good.ts"],
      "Partial",
      signal,
    );
    assert.equal(graph.coverage.declarations, "partial");
    assert.equal(graph.omittedFiles[0].path, "vendor.js");
    assert.ok(graph.scope.files.includes("vendor.js"));
    assert.equal(graph.files.length, 1);
    assert.equal(graph.files[0].text, good);
    assert.equal(graph.files[0].coverage.declarations, "complete");
    assert.deepEqual(decodeObservation(observationDocuments(graph)), graph);
    const overwrite = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "observe",
        "vendor.js",
        "--root",
        root,
        "--out",
        join(root, "vendor.js"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(overwrite.status, 3);
    assert.match(overwrite.stderr, /Refusing to overwrite observed source/);
    assert.equal(
      (await readFile(join(root, "vendor.js"))).length,
      2 * 1024 * 1024 + 1,
    );
    await symlink("vendor.js", join(root, "alias.js"));
    const aliased = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "observe",
        "vendor.js",
        "--root",
        root,
        "--out",
        join(root, "alias.js"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(aliased.status, 3);
    assert.match(aliased.stderr, /Refusing to overwrite observed source/);
    for (const files of [["vendor.js"], ["vendor.js", "good.ts"]]) {
      const run = spawnSync(
        process.execPath,
        [resolve("dist/cli/main.js"), "observe", ...files, "--root", root],
        { encoding: "utf8" },
      );
      assert.equal(run.status, 2, run.stderr);
      assert.match(run.stdout, /vendor.js.*2 MiB/);
      assert.equal(run.stderr, "");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("candidate discovery is root-first, bounded, read-only and does not follow symlinks", async () => {
  const { discoverImplementationFiles } = await import(
    "../dist/implementation/files.js"
  );
  const root = await mkdtemp(join(tmpdir(), "pym-code-files-"));
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "main.ts"), Buffer.from([255]));
    await writeFile(join(root, "src", "worker.go"), "ignored");
    await writeFile(join(root, "src", "worker.tsx"), "not parsed by inventory");
    await writeFile(join(root, "node_modules", "library.js"), "ignored");
    await symlink(join(root, "main.ts"), join(root, "linked.ts"));
    const result = await discoverImplementationFiles(
      root,
      ".",
      new AbortController().signal,
    );
    assert.deepEqual(result.files, ["main.ts", "src/worker.tsx"]);
    assert.equal(result.ignoredSymlinks, 1);
    assert.equal(result.complete, false);
    assert.ok(
      result.warnings.some((warning) =>
        /symbolic link.*not followed/.test(warning),
      ),
    );
    const capped = await discoverImplementationFiles(
      root,
      ".",
      new AbortController().signal,
      { maxFiles: 1 },
    );
    assert.deepEqual(capped.files, ["main.ts"]);
    assert.equal(capped.complete, false);
    assert.ok(capped.warnings.some((warning) => /file limit/.test(warning)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("candidate pages stay pinned, search relative paths, and expire explicitly", async () => {
  const { createImplementationFileCatalog, implementationFilePage } =
    await import("../dist/implementation/files.js");
  const root = await mkdtemp(join(tmpdir(), "orders-project-"));
  try {
    await writeFile(join(root, "a.ts"), "a");
    await writeFile(join(root, "b.ts"), "b");
    const catalog = createImplementationFileCatalog(root),
      signal = new AbortController().signal;
    const first = await implementationFilePage(catalog, { limit: 1 }, signal);
    assert.deepEqual(first.files, ["a.ts"]);
    assert.equal(first.total, 2);
    await writeFile(join(root, "c.ts"), "c");
    const next = await implementationFilePage(
      catalog,
      { inventoryId: first.inventoryId, offset: first.nextOffset, limit: 1 },
      signal,
    );
    assert.deepEqual(next.files, ["b.ts"]);
    assert.equal(next.total, 2);
    assert.equal(
      (
        await implementationFilePage(
          catalog,
          { inventoryId: first.inventoryId, query: "orders" },
          signal,
        )
      ).total,
      0,
    );
    assert.equal((await implementationFilePage(catalog, {}, signal)).total, 3);
    await assert.rejects(
      implementationFilePage(
        catalog,
        { inventoryId: first.inventoryId, directory: "src" },
        signal,
      ),
      /another directory/,
    );
    for (const name of ["one", "two", "three"]) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, "file.ts"), "");
      await implementationFilePage(catalog, { directory: name }, signal);
    }
    await assert.rejects(
      implementationFilePage(
        catalog,
        { inventoryId: first.inventoryId },
        signal,
      ),
      /expired/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("missing discovery folders are actionable requests, not internal server failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-missing-code-folder-"));
  const service = studio.createStudioService(root);
  try {
    await assert.rejects(
      studio.implementationFiles(
        service,
        { directory: "missing" },
        new AbortController().signal,
      ),
      (error) =>
        error.status === 400 && /could not be opened/.test(error.message),
    );
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});

const empty = { index: {}, documents: [] };
const options = { mode: "gaps", query: "", offset: 0, limit: 20 };
test("a CPU-bound graph query is cancelled through its actual owned worker coordinator", async () => {
  const controller = new AbortController();
  const workerURL = new URL(
    "data:text/javascript," +
      encodeURIComponent(
        'import {parentPort} from "node:worker_threads";parentPort.postMessage({kind:"ready"});while(true){}',
      ),
  );
  await assert.rejects(
    queryImplementation(empty, null, options, null, controller.signal, {
      workerURL,
      onReady: () => controller.abort(),
    }),
    /cancelled/,
  );
});
test("a graph worker cannot publish malformed output as a completed result", async () => {
  const workerURL = new URL(
    "data:text/javascript," +
      encodeURIComponent(
        'import {parentPort} from "node:worker_threads";parentPort.postMessage({result:{items:[]}});',
      ),
  );
  await assert.rejects(
    queryImplementation(
      empty,
      null,
      options,
      null,
      new AbortController().signal,
      { workerURL },
    ),
    /invalid|expected/i,
  );
});

const observe = (files) =>
  observeTypescript(
    Object.entries(files).map(([path, text]) => ({
      path,
      text,
      hash: hash(text),
    })),
    { label: "CommonJS", gitCommit: null, dirty: true },
  );

test("parameter-property constructors count their implicit initialization as work", () => {
  const graph = observe({
    "classes.ts":
      "class Stored { constructor(public id: string, readonly count: number) {} } class Empty { constructor(id: string) {} }",
  });
  assert.equal(
    graph.nodes.find((n) => n.qualifiedName === "Stored.constructor").body,
    "present",
  );
  assert.equal(
    graph.nodes.find((n) => n.qualifiedName === "Empty.constructor").body,
    "empty",
  );
});
