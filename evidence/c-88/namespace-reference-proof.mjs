// Prove the retained C-82 reference differs only in an inapplicable Deno guard.
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
  lstatSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const [referenceTree, landedTree, release, originalInput, referenceDb, out] =
  process.argv.slice(2);
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const walk = (root, p = "") =>
  readdirSync(join(root, p))
    .sort()
    .flatMap((n) => {
      const q = posix.join(p, n);
      return lstatSync(join(root, q)).isDirectory() ? walk(root, q) : [q];
    });
const digest = (root) => {
  const h = createHash("sha256");
  function add(p) {
    if (lstatSync(join(root, p)).isDirectory())
      for (const n of readdirSync(join(root, p)).sort()) add(posix.join(p, n));
    else {
      const b = readFileSync(join(root, p));
      h.update(JSON.stringify([p, b.length])).update(b);
    }
  }
  for (const p of ["package.json", "package-lock.json", "dist", "grammars"])
    if (existsSync(join(root, p))) add(p);
  return h.digest("hex");
};
const diff = (a, b) => {
  const af = walk(join(a, "dist")).filter((p) => p.endsWith(".js")),
    bf = walk(join(b, "dist")).filter((p) => p.endsWith(".js"));
  assert.deepEqual(bf, af);
  return af.filter((p) => sha(join(a, "dist", p)) !== sha(join(b, "dist", p)));
};
const referenceToMain = diff(referenceTree, landedTree);
assert.deepEqual(referenceToMain, ["graph/languages/rust/index.js", "graph/languages/rust/resolve.js", "graph/languages/typescript/deno.js"]);
const mainToCandidate = diff(landedTree, release);
assert.deepEqual(mainToCandidate, [
  "graph/languages/typescript/extract.js",
  "graph/languages/typescript/index.js",
]);
assert.equal(
  sha(join(referenceTree, "package-lock.json")),
  sha(join(release, "package-lock.json")),
);
assert.equal(
  sha(join(referenceTree, "node_modules/typescript/lib/typescript.js")),
  sha(join(release, "node_modules/typescript/lib/typescript.js")),
);
const libs = readdirSync(join(referenceTree, "node_modules/typescript/lib"))
  .filter((p) => p.endsWith(".d.ts"))
  .sort();
assert.deepEqual(
  readdirSync(join(release, "node_modules/typescript/lib"))
    .filter((p) => p.endsWith(".d.ts"))
    .sort(),
  libs,
);
for (const p of libs)
  assert.equal(
    sha(join(referenceTree, "node_modules/typescript/lib", p)),
    sha(join(release, "node_modules/typescript/lib", p)),
  );
const db = new DatabaseSync(referenceDb, { readOnly: true });
db.prepare("ATTACH DATABASE ? AS original").run(
  join(originalInput, "checkout/.pymtheg/rebuildable/graph.sqlite"),
);
for (const t of [
  "graph_meta",
  "graph_files",
  "graph_contexts",
  "graph_symbols",
  "graph_links",
  "graph_candidates",
  "graph_library_targets",
  "graph_parse_failures",
]) {
  assert.equal(
    db
      .prepare(
        `SELECT count(*) n FROM (SELECT * FROM main.${t} EXCEPT SELECT * FROM original.${t})`,
      )
      .get().n,
    0,
    t,
  );
  assert.equal(
    db
      .prepare(
        `SELECT count(*) n FROM (SELECT * FROM original.${t} EXCEPT SELECT * FROM main.${t})`,
      )
      .get().n,
    0,
    t,
  );
}
const contexts = db
  .prepare("SELECT body FROM graph_contexts")
  .all()
  .map((r) => JSON.parse(r.body));
assert.equal(db.prepare("SELECT count(*) n FROM graph_files WHERE path GLOB '*.rs'").get().n, 0);
assert.equal(contexts.filter(c => /(?:^|\/)(?:Cargo\.toml|Cargo\.lock)$|\.rs$/.test(c.path)).length, 0);
const denoPaths = contexts
  .map((c) => c.path)
  .filter((p) =>
    /\/(?:deno|\.deno).*\.jsonc?$|^(?:deno|\.deno).*\.jsonc?$/.test(p),
  );
const load = (tree, p) =>
  import(pathToFileURL(join(tree, "dist/graph/languages/typescript", p)));
const { denoImports: before } = await load(referenceTree, "deno.js"),
  { denoImports: after } = await load(landedTree, "deno.js");
assert.equal(before(contexts).active, false);
assert.equal(after(contexts).active, false);
const result = {
  landedBase: "0855aa70503c1bc81b28b620d6059f9d83344e92",
  retainedBuildSha256: digest(referenceTree),
  candidateBuildSha256: digest(release),
  landedBuildSha256: digest(landedTree),
  referenceToLandedJavaScriptChanges: referenceToMain,
  landedToCandidateJavaScriptChanges: mainToCandidate,
  lockAndCompilerBytesEqual: true,
  compilerLibraryFilesCompared: libs.length,
  referenceAllTablesMatchOriginal: true,
  denoContextPaths: denoPaths,
  denoActive: { reference: false, landed: false },
  finalC82GuardCannotAffectReference: true,
  rustChangesHaveNoCapturedInputs: true,
};
assert.equal(
  result.retainedBuildSha256,
  "ea70f7853178f4485d4de8fd9484686a3d6bc18f3bc929a522464ab20e748fc3",
);
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
db.close();
