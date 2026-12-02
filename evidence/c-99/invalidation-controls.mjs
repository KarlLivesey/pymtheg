// SPDX-License-Identifier: MIT
// C-99: which later changes to an installed lookup a persisted answer would
// notice. The base state has no nearer provider and a root link, which Deno
// 2.9.8 answers with the root provider (presence-controls.sh, root-only).
// For each mutation, compares the current dependency stamps
// (checkDependencyInputs over DependencyInputs records) with the prototype's
// trace and verdict. Deno's answer for each mutated state is the matching
// presence-controls.sh case.
// Usage: node invalidation-controls.mjs DIST SCRATCH
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, scratch] = process.argv.slice(2);
const { DependencyInputs, checkDependencyInputs } = await import(pathToFileURL(join(dist, "graph/dependency-inputs.js")));
const { selectProvider } = await import(pathToFileURL(new URL("./presence-prototype.mjs", import.meta.url).pathname));

const stage = realpathSync(mkdtempSync(join(scratch, "c99-invalidation-")));
const provider = (dir, label) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}\n');
  writeFileSync(join(dir, "index.ts"), `export function helper() { return "${label}"; }\n`);
};
provider(join(stage, "outside"), "external");
const close = "packages/app/node_modules/@trial/kit";
const mutations = {
  "closer link inside the checkout": (root) => symlinkSync("../../../../libs/closer", join(root, close)),
  "closer link outside the checkout": (root) => symlinkSync(join(stage, "outside"), join(root, close)),
  "closer dangling link": (root) => symlinkSync("../../../../libs/missing", join(root, close)),
  "closer plain file": (root) => writeFileSync(join(root, close), "x\n"),
  "root link retargeted outside": (root) => { unlinkSync(join(root, "node_modules/@trial/kit")); symlinkSync(join(stage, "outside"), join(root, "node_modules/@trial/kit")); },
  "root link retargeted inside": (root) => { unlinkSync(join(root, "node_modules/@trial/kit")); symlinkSync("../../libs/closer", join(root, "node_modules/@trial/kit")); },
  "nearer node_modules made an outside link": (root) => { rmSync(join(root, "packages/app/node_modules"), { recursive: true }); symlinkSync(join(stage, "outside-nm"), join(root, "packages/app/node_modules")); },
};
mkdirSync(join(stage, "outside-nm/@trial"), { recursive: true });
symlinkSync(join(stage, "outside"), join(stage, "outside-nm/@trial/kit"));
// Deno 2.9.8 answers for the mutated states (presence-controls.sh cases).
const deno = {
  "closer link inside the checkout": "closer",
  "closer link outside the checkout": "external",
  "closer dangling link": "root",
  "closer plain file": "root",
  "root link retargeted outside": "external",
  "root link retargeted inside": "closer",
  "nearer node_modules made an outside link": "external",
};
try {
  for (const [label, mutate] of Object.entries(mutations)) {
    const root = join(stage, label.replace(/\W+/g, "-"));
    mkdirSync(join(root, "packages/app/node_modules/@trial"), { recursive: true });
    mkdirSync(join(root, "node_modules/@trial"), { recursive: true });
    for (const p of ["root", "closer"]) provider(join(root, "libs", p), p);
    symlinkSync("../../libs/root", join(root, "node_modules/@trial/kit"));
    // What a run that selected the root provider records today.
    const inputs = new DependencyInputs(root, "typescript");
    inputs.realpath(close);
    inputs.realpath("node_modules/@trial/kit");
    const records = inputs.records();
    const before = selectProvider(root, "packages/app", "@trial/kit");
    assert.equal(before.provider, "libs/root");
    mutate(root);
    const current = checkDependencyInputs(root, records).changed;
    const after = selectProvider(root, "packages/app", "@trial/kit");
    const traceMoved = JSON.stringify(after.trace) !== JSON.stringify(before.trace);
    const answerMoved = after.state !== "present" || after.provider !== before.provider;
    console.log(JSON.stringify({
      mutation: label,
      deno: deno[label],
      currentStampsNotice: current.length > 0,
      prototype: after.state === "present" ? after.provider : `${after.state}:${after.reason}`,
      prototypeTraceNotices: traceMoved,
      answerMoved,
    }));
    // Whenever Deno's answer leaves the root provider, the prototype trace
    // must notice (it is the persisted input set).
    if (deno[label] !== "root") assert.ok(traceMoved, label);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
