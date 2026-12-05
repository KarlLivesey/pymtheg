// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadProject, staleFiles } from "../dist/language/project.js";
import * as studio from "../dist/studio/service.js";
test("invalid UTF-8 edits cannot compare equal to an earlier valid replacement character", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-snapshot-bytes-"));
  try {
    const file = join(root, "main.pym"),
      suffix = "\nflow main() -> Unit { return unit; }\n";
    await writeFile(file, "// \uFFFD" + suffix, "utf8");
    const snapshot = loadProject(file);
    assert.deepEqual(staleFiles(snapshot), []);
    await writeFile(
      file,
      Buffer.concat([
        Buffer.from("// "),
        Buffer.from([0xff]),
        Buffer.from(suffix),
      ]),
    );
    assert.deepEqual(staleFiles(snapshot), [file]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("initial and lazy loading reject nonregular and oversized sources with the same byte limit", async () => {
  const { sourceFileByteLimit } = await import("../dist/language/project.js");
  const { readSourceBytesSync, readSourceBytes } = await import(
    "../dist/shared/source-read.js"
  );
  const { spawnSync } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "pym-initial-reader-"));
  const file = join(root, "main.pym"),
    service = studio.createStudioService(root);
  try {
    const exact = "//" + "x".repeat(sourceFileByteLimit - 2);
    await writeFile(file, exact);
    assert.equal(readSourceBytesSync(file).length, sourceFileByteLimit);
    assert.equal(
      (await readSourceBytes(file, new AbortController().signal)).length,
      sourceFileByteLimit,
    );
    await writeFile(file, exact + "x");
    assert.throws(() => readSourceBytesSync(file), /2 MiB/);
    await assert.rejects(
      studio.sourceFile(service, "main.pym"),
      (error) => error.status === 413,
    );
    await rm(file);
    const made = spawnSync("mkfifo", [file], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    assert.throws(() => loadProject(file), /regular file/);
    await assert.rejects(
      studio.sourceFile(service, "main.pym"),
      (error) => error.status === 400 && /regular file/.test(error.message),
    );
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});
