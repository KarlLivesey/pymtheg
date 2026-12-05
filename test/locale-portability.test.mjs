// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
const module = (path) => JSON.stringify(pathToFileURL(resolve(path)).href);
const docs = [
  { path: "ä.md", text: "A" },
  { path: "z.md", text: "Z" },
];
const locales = ["en_US.UTF-8", "sv_SE.UTF-8"];
function run(locale, args, values = {}) {
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...process.env, LANG: locale, LC_ALL: locale, ...values },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const child = (locale, source, values) =>
  run(locale, ["--input-type=module", "-e", source], values);

test("architecture, project and exported history identities are independent of locale", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-locale-"));
  try {
    const index = `import {indexArchitecture} from ${module("dist/architecture/model.js")}; console.log(JSON.stringify({locale:Intl.DateTimeFormat().resolvedOptions().locale,id:indexArchitecture(${JSON.stringify(docs)}).id}));`;
    const [en, sv] = locales.map((locale) => child(locale, index));
    assert.notEqual(en.locale, sv.locale);
    assert.equal(en.id, sv.id);
    await writeFile(
      join(root, "entry.pym"),
      'import "ä.pym"; import "z.pym"; flow main() -> Unit {}',
    );
    await writeFile(join(root, "ä.pym"), "rule first() -> Bool = true;");
    await writeFile(join(root, "z.pym"), "rule second() -> Bool = false;");
    const load = `import {loadProject} from ${module("dist/language/project.js")}; const s=loadProject(process.env.TEST_FILE); console.log(JSON.stringify({id:s.id,files:s.sources.map(s=>s.file)}));`;
    const env = { TEST_FILE: join(root, "entry.pym") };
    assert.deepEqual(
      child(locales[0], load, env),
      child(locales[1], load, env),
    );
    const store = await openArchitectureStore(root);
    await saveStoreCheckpoint(store, "Original", "test", docs);
    closeArchitectureStore(store);
    const exported = `import {openArchitectureStore,exportStoreHistory,closeArchitectureStore} from ${module("dist/architecture/store.js")}; const s=await openArchitectureStore(process.env.TEST_ROOT,{readOnly:true});try{console.log(JSON.stringify(exportStoreHistory(s)));}finally{closeArchitectureStore(s);}`;
    assert.deepEqual(
      child(locales[0], exported, { TEST_ROOT: root }),
      child(locales[1], exported, { TEST_ROOT: root }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unchanged folder refreshed under a different locale does not create a checkpoint", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-locale-refresh-"));
  try {
    const source = join(root, "source"),
      workspace = join(root, "workspace");
    await mkdir(source);
    await mkdir(workspace);
    for (const doc of docs) await writeFile(join(source, doc.path), doc.text);
    const [original, refreshed] = locales.map((locale) =>
      run(locale, [
        resolve("dist/cli/main.js"),
        "import-architecture",
        source,
        "--into",
        workspace,
      ]),
    );
    assert.equal(refreshed.unchanged, true);
    assert.equal(refreshed.committed, false);
    assert.equal(refreshed.revision, original.revision);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
