// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
const [base, candidate, scratch] = process.argv.slice(2).map(resolvePath);
function resolvePath(p) {
  return resolve(p);
}
const builds = {};
for (const [name, root] of Object.entries({ base, candidate })) {
  const load = (p) => import(pathToFileURL(join(root, "dist", p)));
  builds[name] = {
    core: await load("graph/index.js"),
    rust: (await load("graph/languages/rust/index.js")).default,
  };
}
const common = `mod source { pub fn hit() {} }\n`;
const cases = {
  contradictorySibling: {
    source:
      common +
      `mod other { pub fn hit() {} }\n#[cfg(flag)] use source::*;\n#[cfg(not(flag))] use other::*;\n#[cfg(not(flag))] pub fn call() { hit(); }`,
    flags: [[], ["flag"]],
    success: [true, true],
  },
  contradictory: {
    source:
      common +
      `#[cfg(flag)] use source::*;\n#[cfg(not(flag))] pub fn call() { hit(); }`,
    flags: [[], ["flag"]],
    success: [false, true],
  },
  feasible: {
    source:
      common +
      `#[cfg(flag)] use source::*;\n#[cfg(flag)] pub fn call() { hit(); }`,
    flags: [[], ["flag"]],
    success: [true, true],
  },
  complementary: {
    source:
      common +
      `mod other { pub fn hit() {} }\n#[cfg(flag)] use source::*;\n#[cfg(not(flag))] use other::*;\npub fn call() { hit(); }`,
    flags: [[], ["flag"]],
    success: [true, true],
  },
  unknown: {
    source:
      common +
      `#[cfg(custom)] use source::*;\n#[cfg(other)] pub fn call() { hit(); }`,
    flags: [[], ["custom", "other"], ["other"]],
    success: [true, true, false],
  },
  private: {
    source: `mod source { fn hit() {} }\nuse source::*;\npub fn call() { hit(); }`,
    flags: [[]],
    success: [false],
  },
  explicit: {
    source:
      common +
      `mod other { pub fn hit() {} }\n#[cfg(flag)] use other::*;\nuse source::hit;\n#[cfg(not(flag))] pub fn call() { hit(); }`,
    flags: [[], ["flag"]],
    success: [true, true],
  },
  placement: {
    source: `#[cfg_attr(flag, path="a.rs")]\n#[cfg_attr(not(flag), path="b.rs")] mod selected;\npub fn call() { selected::run(); }`,
    extra: {
      "a.rs":
        common +
        `#[cfg(not(flag))] use source::*;\nmod stable { pub fn hit() {} }\nuse stable::*;\npub fn run() { hit(); }`,
      "b.rs": common + `use source::*;\npub fn run() { hit(); }`,
    },
    flags: [[], ["flag"]],
    success: [true, true],
  },
  sibling: {
    source: `mod source { pub fn hit() {} }\nmod left { #[cfg(flag)] use super::source::*;\n#[cfg(not(flag))] pub fn run() { hit(); } }`,
    flags: [[], ["flag"]],
    success: [false, true],
  },
  alternativeGuard: {
    source:
      common +
      `#[cfg(any(flag, second))] use source::*;\n#[cfg(not(flag))] pub fn call() { hit(); }`,
    flags: [["second"], ["flag"], []],
    success: [true, true, false],
  },
};
async function index(build, dir) {
  const { core, rust } = build;
  globalThis.c114Meters = [];
  const store = new core.SqliteGraphStore(":memory:", "c114-control");
  try {
    const report = await core.indexProject(
      dir,
      new core.LanguageRegistry([rust]),
      store,
    );
    assert.deepEqual(report.analysisErrors ?? [], []);
    assert.deepEqual(report.resolutionErrors ?? [], []);
    const symbols = store.findSymbols();
    const byId = new Map(symbols.map((s) => [s.id, `${s.file}:${s.identity}`]));
    const links = store.links().map((l) => ({
      ...l,
      targetId: l.targetId ? byId.get(l.targetId) : l.targetId,
      candidates: l.candidates.map((c) => ({ ...c, id: byId.get(c.id) })),
    }));
    return {
      links,
      lookups: globalThis.c114Meters.reduce(
        (n, m) => n + m.report().entries,
        0,
      ),
      skipped: globalThis.c114Meters.reduce(
        (n, m) => n + (m.stats?.skipped ?? 0),
        0,
      ),
    };
  } finally {
    store.close();
  }
}
const result = {
  rustc: spawnSync("rustc", ["--version"], { encoding: "utf8" }).stdout.trim(),
  cases: [],
};
for (const [name, c] of Object.entries(cases)) {
  const dir = join(scratch, name);
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(
    join(dir, "Cargo.toml"),
    '[package]\nname="cfg_control"\nversion="0.1.0"\nedition="2024"\n',
  );
  await writeFile(join(dir, "src/lib.rs"), c.source);
  for (const [file, content] of Object.entries(c.extra ?? {}))
    await writeFile(join(dir, "src", file), content);
  const compilers = c.flags.map((flags, i) => {
    const run = spawnSync(
      "rustc",
      [
        "--edition=2024",
        "--crate-type=lib",
        join(dir, "src/lib.rs"),
        "-o",
        join(dir, "out.rlib"),
        ...flags.flatMap((f) => ["--cfg", f]),
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status === 0, c.success[i], `${name} ${flags}`);
    return {
      flags,
      success: run.status === 0,
      codes: [
        ...new Set(
          [...run.stderr.matchAll(/error\[(E\d+)\]/g)].map((m) => m[1]),
        ),
      ],
    };
  });
  globalThis.c114Stats = undefined;
  const before = await index(builds.base, dir);
  globalThis.c114Stats = undefined;
  const after = await index(builds.candidate, dir);
  const compact = (l) => ({
    file: l.file,
    kind: l.kind,
    name: l.targetName,
    range: l.range,
    resolution: l.resolution,
    target: l.targetId,
    candidates: l.candidates,
    conditions: l.data?.conditions,
    reason: l.data?.uncertainty,
  });
  const changes = before.links.flatMap((l, i) =>
    JSON.stringify(l) === JSON.stringify(after.links[i])
      ? []
      : [{ before: compact(l), after: compact(after.links[i]) }],
  );
  assert.equal(before.links.length, after.links.length);
  const targetChanges = changes.filter(
    (c) => c.before.target !== c.after.target,
  );
  if (name === "contradictorySibling" || name === "placement") {
    assert.equal(changes.length, 1);
    assert.equal(targetChanges.length, 1);
    assert.equal(targetChanges[0].before.resolution, "unresolved");
    assert.equal(targetChanges[0].after.resolution, "resolved");
    assert.ok(
      targetChanges[0].after.target.includes(
        name === "placement" ? "stable" : "other",
      ),
    );
  } else if (name === "contradictory" || name === "sibling") {
    assert.equal(changes.length, 1);
    assert.deepEqual(
      [changes[0].before.target, changes[0].after.target],
      [null, null],
    );
    assert.equal(
      changes[0].before.reason,
      "namespace/import/alias structure is unknown",
    );
    assert.equal(changes[0].after.reason, "name-binding-unverified");
  } else assert.deepEqual(changes, []);
  result.cases.push({
    name,
    compilers,
    beforeLookups: before.lookups,
    afterLookups: after.lookups,
    skipped: after.skipped,
    linkCount: before.links.length,
    calls: after.links.filter((l) => /call/.test(l.kind)).map(compact),
    changes,
  });
}
const cfg = await import(
  pathToFileURL(join(candidate, "dist/graph/languages/rust/cfg.js"))
);
result.solver = [
  { name: "contradiction", conditions: ["flag", "not(flag)"], expected: false },
  {
    name: "unknown-marker",
    conditions: ["?opaque", "not(?opaque)"],
    expected: true,
  },
  {
    name: "bounded-expansion",
    conditions: [
      ...Array.from({ length: 8 }, (_, i) => `any(a${i},b${i})`),
      "flag",
      "not(flag)",
    ],
    expected: true,
  },
].map((c) => {
  const possible = cfg.possible(c.conditions);
  assert.equal(possible, c.expected);
  return { ...c, possible };
});
assert.ok(result.cases.some((c) => c.afterLookups < c.beforeLookups));
console.log(JSON.stringify(result, null, 2));
