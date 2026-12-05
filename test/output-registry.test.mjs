// SPDX-License-Identifier: MIT
import { controlledClock } from "./controlled-clock.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  loadOutputRegistry,
  outputRegistryTargets,
  outputRegistryLaunchArguments,
  emitOutput,
  closeOutputRegistry,
} from "../dist/contracts/registry.js";
import { analyseFile } from "../dist/analysis/index.js";
import { contractDocument } from "../dist/contracts/document.js";
import { scaffold } from "../dist/contracts/scaffold.js";
import { emitPlugin } from "../dist/contracts/plugins.js";

const loadRegistry = (specs) =>
  loadOutputRegistry(specs, new AbortController().signal, {
    clock: controlledClock(),
  });
test("only explicitly registered targets run and changed emitter entries require a new launch", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-registered-output-"));
  let registry;
  try {
    const source = join(root, "main.pym");
    await writeFile(source, "op result() -> Bool;");
    const doc = contractDocument(analyseFile(source).ir);
    const plugin = join(root, "emitter.mjs");
    const text = await (
      await import("node:fs/promises")
    ).readFile(resolve("examples/plugins/javascript.mjs"), "utf8");
    await writeFile(plugin, text);
    registry = await loadRegistry(["javascript=" + plugin]);
    assert.ok(
      outputRegistryTargets(registry).some(
        (t) => t.id === "javascript" && !t.builtin,
      ),
    );
    const output = await emitOutput(
      registry,
      doc,
      "javascript",
      "fail-fast",
      new AbortController().signal,
    );
    assert.equal(output.implementation, "fail-fast");
    await assert.rejects(
      emitOutput(
        registry,
        doc,
        "unregistered",
        "fail-fast",
        new AbortController().signal,
      ),
      /Unknown output target/,
    );
    await writeFile(plugin, text + "\n// changed entry");
    await assert.rejects(
      emitOutput(
        registry,
        doc,
        "javascript",
        "fail-fast",
        new AbortController().signal,
      ),
      /changed after launch/,
    );
    await assert.rejects(
      loadRegistry(["typescript=" + plugin]),
      /already registered/,
    );
  } finally {
    if (registry) await closeOutputRegistry(registry);
    await rm(root, { recursive: true, force: true });
  }
});

test("closing the output registry cancels and reaps an active emitter", async () => {
  const { watch } = await import("node:fs");
  const { readFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "pym-registry-cancel-"));
  let registry, watcher, operation;
  try {
    const path = join(root, "main.pym"),
      ready = join(root, "ready"),
      plugin = join(root, "busy.mjs");
    await writeFile(path, "op run() -> Unit;");
    const document = contractDocument(analyseFile(path).ir);
    await writeFile(
      plugin,
      `import {writeFileSync,renameSync} from 'node:fs'; export const apiVersion='pymtheg.emitter/v1',target='busy',extension='.txt';export function emit(){writeFileSync(${JSON.stringify(ready + ".staging")},String(process.pid));renameSync(${JSON.stringify(ready + ".staging")},${JSON.stringify(ready)});while(true){}}`,
    );
    registry = await loadRegistry(["busy=" + plugin]);
    const started = new Promise((resolve) => {
      watcher = watch(root, (_, name) => {
        if (name === "ready") resolve();
      });
    });
    operation = emitOutput(
      registry,
      document,
      "busy",
      "fail-fast",
      new AbortController().signal,
    );
    const rejected = assert.rejects(operation, /cancelled/);
    await Promise.race([
      started,
      operation.then(() => {
        throw Error("Emitter finished before readiness");
      }),
    ]);
    // The final path is published only after the complete PID has been written.
    const pid = Number(await readFile(ready, "utf8"));
    assert.ok(
      Number.isSafeInteger(pid) && pid > 0,
      "Readiness must contain a complete PID",
    );
    await closeOutputRegistry(registry);
    await rejected;
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await assert.rejects(
      emitOutput(
        registry,
        document,
        "busy",
        "fail-fast",
        new AbortController().signal,
      ),
      /cancelled/,
    );
  } finally {
    watcher?.close();
    if (registry) await closeOutputRegistry(registry);
    await operation?.catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test("registration rejects invalid APIs, mismatched targets and invalid extensions before advertising them", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-register-check-"));
  try {
    const path = join(root, "bad.mjs");
    for (const [source, message] of [
      [
        'export const apiVersion="old",target="custom",extension=".txt"; export function emit(){}',
        /implement/,
      ],
      [
        'export const apiVersion="pymtheg.emitter/v1",target="different",extension=".txt"; export function emit(){}',
        /emitter declares different/,
      ],
      [
        'export const apiVersion="pymtheg.emitter/v1",target="custom",extension="../bad"; export function emit(){}',
        /metadata/,
      ],
      ["export INVALID JAVASCRIPT", /Cannot register/],
    ]) {
      await writeFile(path, source);
      await assert.rejects(loadRegistry(["custom=" + path]), message);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plugin budget is explicitly configurable and included in the agent launch configuration", async () => {
  const { outputPluginArguments } = await import(
    "../dist/contracts/registry.js"
  );
  const parsed = outputPluginArguments([
    "project",
    "--plugin-timeout",
    "30s",
    "--plugin",
    "javascript=" + resolve("examples/plugins/javascript.mjs"),
  ]);
  assert.equal(parsed.timeoutMs, 30000);
  assert.deepEqual(parsed.rest, ["project"]);
  assert.throws(
    () => outputPluginArguments(["--plugin-timeout", "121s"]),
    /120s/,
  );
  const registry = await loadOutputRegistry(
    parsed.specifications,
    new AbortController().signal,
    { timeoutMs: parsed.timeoutMs, clock: controlledClock() },
  );
  try {
    assert.deepEqual(outputRegistryLaunchArguments(registry).slice(-2), [
      "--plugin-timeout",
      "30000ms",
    ]);
  } finally {
    await closeOutputRegistry(registry);
  }
});

test("output documents, named references and plugin mappings share portable coordinates", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-portable-output-"));
  try {
    await mkdir(join(root, "nested"));
    const file = join(root, "nested/design.pym");
    await writeFile(
      file,
      "type Input = { name: String }; op send(input: Input) -> Bool;",
    );
    const ir = analyseFile(file).ir,
      doc = contractDocument(ir);
    assert.ok(
      doc.declarations.every(
        (d) => !d.symbolId.startsWith("/") && !d.span.file.startsWith("/"),
      ),
    );
    const input = doc.declarations.find((d) => d.name === "Input"),
      send = doc.declarations.find((d) => d.name === "send");
    assert.equal(send.parameters[0].type.symbolId, input.symbolId);
    for (const target of ["typescript", "rust", "go"]) {
      const out = scaffold(ir, target);
      assert.deepEqual(
        out.symbols.map((s) => s.symbolId),
        doc.declarations.map((d) => d.symbolId),
      );
      assert.ok(out.symbols.every((s) => !s.span.file.startsWith("/")));
      assert.deepEqual(
        out.contractManifest.entries.map((e) => e.id).sort(),
        out.symbols.map((s) => s.symbolId).sort(),
      );
    }
    const plugin = join(root, "inspect.mjs");
    await writeFile(
      plugin,
      `export const apiVersion='pymtheg.emitter/v1',target='inspect',extension='.txt';export function emit(d){return {source:JSON.stringify(d),bodyPolicy:d.bodyPolicy,symbols:d.declarations.map(x=>({name:x.name,symbolId:x.symbolId})),notes:[],dependencies:[]};}`,
    );
    const output = await emitPlugin(
      doc,
      plugin,
      "inspect",
      new AbortController().signal,
    );
    const received = JSON.parse(output.source);
    assert.equal(received.sourceRoot, ".");
    assert.deepEqual(received.declarations, doc.declarations);
    assert.ok(!output.source.includes(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
