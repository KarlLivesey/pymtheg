// SPDX-License-Identifier: MIT
import { within } from "./process-safety.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { captureImplementation as productionCapture } from "../dist/implementation/capture.js";

function captureImplementation(root, paths, label, signal, execution) {
  const controller = new AbortController();
  const running = productionCapture(
    root,
    paths,
    label,
    AbortSignal.any([signal, controller.signal]),
    execution,
  );
  return within(running, "capture completion or parser readiness", async () => {
    controller.abort();
    await within(
      running.catch(() => {}),
      "capture cancellation cleanup",
    );
  });
}

test("a native fatal child signal falls back without aborting its caller or changing source", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-native-capture-"));
  try {
    const a = "export function a() { return 1; }";
    await writeFile(join(root, "a.ts"), a);
    await writeFile(join(root, "b.ts"), "export function b() { return 2; }");
    const runner = join(root, "force-native-abort.mjs");
    const production = new URL(
      "../dist/implementation/capture-child.js",
      import.meta.url,
    ).href;
    await writeFile(
      runner,
      String.raw`import {readFileSync} from 'node:fs';
const lines=readFileSync(process.argv[2],'utf8').trim().split('\n');
// Native abort is deterministic. Real large-corpus probes independently exercise
// V8 heap failure; this regression must not depend on GC allocation behavior.
if(lines.length>2) process.abort();
else await import(${JSON.stringify(production)});`,
    );
    const graph = await captureImplementation(
      root,
      ["a.ts", "b.ts"],
      "After native failure",
      new AbortController().signal,
      { runnerURL: pathToFileURL(runner), partitionBytes: 1, heapMiB: 128 },
    );
    assert.equal(graph.reader.id, "typescript-ast-partitioned/v15");
    assert.equal(graph.nodes.filter((n) => n.kind === "function").length, 2);
    assert.ok(
      graph.limitations.some(
        (text) =>
          /SIGABRT|exit code 134/.test(text) && /cause is unknown/.test(text),
      ),
    );
    assert.equal(await readFile(join(root, "a.ts"), "utf8"), a);
    const next = await captureImplementation(
      root,
      ["a.ts"],
      "Still usable",
      new AbortController().signal,
    );
    assert.equal(next.files.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("capture cancellation waits for process cleanup after a ready handshake", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-capture-cancel-"));
  try {
    await writeFile(join(root, "a.ts"), "export const a = 1;");
    const runner = join(root, "busy.mjs");
    await writeFile(
      runner,
      String.raw`process.stdout.write('ready\n'); for (;;) {}
`,
    );
    const controller = new AbortController();
    await assert.rejects(
      captureImplementation(root, ["a.ts"], "Cancelled", controller.signal, {
        runnerURL: pathToFileURL(runner),
        onReady: () => controller.abort(),
      }),
      /abort/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
