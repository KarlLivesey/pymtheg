// SPDX-License-Identifier: MIT
// Usage: node audit-analyzer.mjs PREPARED_SCRATCH INDEX_SCIP
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readScip } from "../c-19/scip.mjs";

const [scratch, index] = process.argv.slice(2);
assert(scratch && index);
const checkout = resolve(scratch, "checkout");
const parentPaths = execFileSync(
  "git", ["-C", checkout, "ls-files", "-z", "--", "*.rs"], { encoding: "utf8" },
).split("\0").filter(Boolean);
const tracked = new Set(parentPaths);

const metadata = JSON.parse(readFileSync(join(scratch, "metadata-backend-pair-prepared.json"), "utf8"));
assert.equal(metadata.workspace_root, checkout);
const wanted = new Set(metadata.workspace_members);
const libraryRoots = new Set(metadata.packages.filter((pkg) => wanted.has(pkg.id)).flatMap((pkg) =>
  pkg.targets.filter((target) => target.kind.includes("lib") || target.kind.includes("proc-macro"))
    .map((target) => relative(checkout, target.src_path))));

const totals = {
  documents: 0,
  parentTrackedRustFiles: tracked.size,
  parentTrackedDocs: 0,
  preparedNapiDocs: 0,
  otherDocs: 0,
  occurrences: 0,
  definitions: 0,
  requiredLibraryRoots: libraryRoots.size,
  missingLibraryRoots: [],
};
const paths = new Set();
for (const { path, occurrences } of readScip(index).documents) {
  assert(path && !path.includes("\\") && !path.split("/").some((part) => part === ".." || part === ""), "unconfined SCIP path");
  assert(!paths.has(path), "duplicate SCIP path");
  paths.add(path);
  if (tracked.has(path)) totals.parentTrackedDocs++;
  else if (path.startsWith("lib/napi/")) totals.preparedNapiDocs++;
  else totals.otherDocs++;
  totals.occurrences += occurrences.length;
  totals.definitions += occurrences.filter(({ roles }) => (roles & 1) !== 0).length;
}
totals.documents = paths.size;
totals.missingLibraryRoots = [...libraryRoots].filter((path) => !paths.has(path)).sort();
console.log(JSON.stringify(totals, null, 2));
