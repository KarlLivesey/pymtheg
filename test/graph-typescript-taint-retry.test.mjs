// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { boundStatistics } from "../dist/graph/languages/typescript/checker-bound.js";
import {
  statistics,
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import { taintStatistics } from "../dist/graph/languages/typescript/taint.js";

const input = {
  "broken.ts": "export interface Bad { m(): void }\nconst = ;\n",
  "use.ts": `import type { Bad } from "./broken";
declare class Box<T> { run(): T; }
type Grow<T, N extends unknown[] = []> = N["length"] extends 200
  ? Box<T> : Grow<{ next: T; list: N }, [...N, 0]>;
declare function consume(cb: (parameter: Grow<{ seed: 1 }>) => void): void;
consume((parameter) => parameter.run());
export function ok() { return 1; }
ok();
export function takesBad(value: Bad) { value.m(); }
`,
};

async function analyse(options) {
  const module = typescriptModule(options);
  const files = Object.entries(input).map(([path, text]) => ({
    path,
    text,
    hash: createHash("sha256").update(text).digest("hex"),
    module: module.id,
    version: module.version,
    result: { status: "clean", diagnostics: [], symbols: [], links: [] },
  }));
  const out = await module.analyze({
    projectId: "taint-retry",
    files,
    contextFiles: [],
    changedFiles: files.map(({ path }) => path),
    changedContextFiles: [],
    firstIndex: true,
  });
  const results = Array.isArray(out) ? out : out.files;
  const use = results.find(({ path }) => path === "use.ts").result;
  return new Map(
    use.links
      .filter((link) => link.kind === "calls")
      .map((link) => [link.targetName, link.data]),
  );
}

test("an actual instantiation stop in the failed-file walk rebuilds the checker", async () => {
  const control = await analyse();
  const stops = boundStatistics.stops;
  const programs = statistics.programs;
  const walks = taintStatistics.log.length;
  const result = await analyse({ checkerInstantiations: 1_000 });
  assert.ok(boundStatistics.stops > stops);
  assert.ok(statistics.programs > programs + 1);
  assert.ok(taintStatistics.log.slice(walks).some((walk) => walk.exhausted));
  assert.ok(control.get("ok").targets.length);
  assert.deepEqual(result.get("ok").targets, control.get("ok").targets);
  // The call triggered the walk, but the walk stopped on a different node.
  assert.ok(control.get("consume").targets.length);
  assert.deepEqual(
    result.get("consume").targets,
    control.get("consume").targets,
  );
  assert.equal(result.get("parameter.run").reason, "taint-budget-exhausted");
  assert.equal(result.get("parameter.run").targets?.length ?? 0, 0);
  assert.equal(result.get("value.m").reason, "invalid-code");
  assert.equal(result.get("value.m").targets?.length ?? 0, 0);
  for (const [name, data] of result) {
    if (data.targets?.length)
      assert.deepEqual(data.targets, control.get(name).targets, name);
  }
});
