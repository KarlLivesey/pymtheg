import { createHash } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  lstatSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const [mirror, scratch] = process.argv.slice(2),
  standard = JSON.parse(
    readFileSync(
      join(mirror, "scratch/typescript-cohort/installed/standard.json"),
    ),
  ),
  repo = standard.repos.find((r) => r.id === "drizzle-team/drizzle-orm");
const original = join(mirror, "scratch/paired/installed", repo.attempt),
  input = join(scratch, "input");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const graph = "checkout/.pymtheg/rebuildable/graph.sqlite";
assert.equal(sha(join(original, graph)), sha(join(input, graph)));
assert.equal(sha(join(original, "warm.out")), sha(join(input, "warm.out")));
const h = createHash("sha256");
function capture(name) {
  const p = join(mirror, "tree", name);
  if (lstatSync(p).isDirectory())
    for (const child of readdirSync(p).sort()) capture(join(name, child));
  else {
    const b = readFileSync(p);
    h.update(JSON.stringify([name, b.length])).update(b);
  }
}
for (const name of ["package.json", "package-lock.json", "dist", "grammars"])
  if (existsSync(join(mirror, "tree", name))) capture(name);
const digest = h.digest("hex");
const result = {
  base: "c71f0e28d104f7052e53a57fa49477b73b0a8c01",
  pin: repo.commit,
  retainedReleaseSha256: standard.release.sha256,
  retainedProductBuildSha256: digest,
  productBuildMatchesGraphRelease: digest === standard.release.sha256,
  graphSha256: sha(join(input, graph)),
  warmReceiptSha256: sha(join(input, "warm.out")),
  graphAndWarmReceiptIdenticalToOriginal: true,
  node: standard.release.node,
  moduleVersion: "58+typescript-5.9.3",
  sourceOnlyDiagnostic: true,
};
writeFileSync(
  join(scratch, "provenance.json"),
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
