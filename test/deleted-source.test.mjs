// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, unlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as studio from "../dist/studio/service.js";

test("deleted source can be checked from its retained buffer and recreated explicitly", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-deleted-source-"));
  const service = studio.createStudioService(root);
  try {
    const file = join(root, "main.pym");
    await writeFile(file, "flow main() -> Bool { return true; }");
    const original = await studio.sourceFile(service, "main.pym");
    await unlink(file);
    const buffer = "flow main() -> Bool { return false; }";
    await assert.rejects(
      studio.save(service, "main.pym", buffer, original.hash),
      (error) =>
        /deleted on disk/.test(error.message) && error.goneAt > original.seen,
    );
    // Whatever says that it is not there says when that was seen.
    await assert.rejects(
      studio.sourceFile(service, "main.pym"),
      (error) => error.status === 404 && error.goneAt > original.seen,
    );
    const complete = Promise.withResolvers();
    const unsubscribe = studio.subscribe(service, (event) => {
      if (
        event.kind === "run" &&
        event.run.request.revision === 1 &&
        event.run.status !== "running"
      )
        complete.resolve(event.run);
    });
    try {
      await studio.start(service, {
        clientId: "deleted-source-test",
        revision: 1,
        file: "main.pym",
        buffers: { "main.pym": buffer },
        kind: "check",
        entry: "main",
        seed: "42",
        maxSteps: 6,
        maxSamples: 10,
      });
      const run = await complete.promise;
      assert.equal(run.status, "completed", JSON.stringify(run));
      assert.equal(run.report.snapshot.files[0].text, buffer);
      await assert.rejects(readFile(file), { code: "ENOENT" });
    } finally {
      unsubscribe();
    }
    await studio.save(service, "main.pym", buffer, null);
    assert.equal(await readFile(file, "utf8"), buffer);
    await assert.rejects(
      studio.save(service, "main.pym", "replacement", null),
      /already exists/,
    );
    assert.equal(await readFile(file, "utf8"), buffer);
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});
