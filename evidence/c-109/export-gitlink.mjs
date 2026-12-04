// SPDX-License-Identifier: MIT
// Export one Git link's recorded commit from a local repository's objects.
//
// node export-gitlink.mjs <repository> <commit> <out-files> <out-commit-object>
//
// Writes every blob of the commit's tree with its mode, each symbolic link
// as a link, an empty folder for each nested Git link, and the raw commit
// object. Reads Git objects only (no working tree, no attributes, no
// filters, no network). Prints the nested Git links as JSON.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const [repository, commit, out, commitOut] = process.argv.slice(2);
assert.match(commit, /^[0-9a-f]{40}$/);
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_OPTIONAL_LOCKS: "0",
};
// A Git directory, or a working tree's `.git`. An empty work tree overrides
// any configured one: only objects are read.
const gitDir = existsSync(join(repository, ".git"))
  ? join(repository, ".git")
  : repository;
mkdirSync(dirname(out), { recursive: true });
const emptyTree = mkdtempSync(join(dirname(out), ".empty-"));
const select = ["--git-dir", gitDir, "--work-tree", emptyTree];
const git = (args, input) =>
  execFileSync("git", [...select, ...args], {
    env,
    input,
    maxBuffer: 1 << 30,
  });
const object = git(["cat-file", "commit", commit]);
mkdirSync(dirname(commitOut), { recursive: true });
writeFileSync(commitOut, object);
const listing = git(["ls-tree", "-r", "-z", "--full-tree", commit])
  .toString("utf8")
  .split("\0")
  .filter(Boolean)
  .map((line) => {
    const [meta, path] = line.split("\t");
    const [mode, type, id] = meta.split(" ");
    return { mode, type, id, path };
  });
mkdirSync(out, { recursive: true });
const nested = [];
const blobs = [];
for (const entry of listing) {
  if (entry.mode === "160000") {
    nested.push({ path: entry.path, commit: entry.id });
    mkdirSync(join(out, entry.path), { recursive: true });
  } else {
    assert.ok(["100644", "100755", "120000"].includes(entry.mode), entry.mode);
    blobs.push(entry);
  }
}
// Stream every blob through one `cat-file --batch`.
const batch = spawn("git", [...select, "cat-file", "--batch"], {
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
const chunks = [];
batch.stdout.on("data", (chunk) => chunks.push(chunk));
batch.stdin.end(blobs.map((b) => b.id).join("\n") + "\n");
await new Promise((resolve, reject) =>
  batch.on("close", (code) => (code === 0 ? resolve() : reject(code))),
);
const data = Buffer.concat(chunks);
let at = 0;
for (const entry of blobs) {
  const end = data.indexOf(10, at);
  const [id, type, size] = data.subarray(at, end).toString().split(" ");
  assert.equal(id, entry.id);
  assert.equal(type, "blob");
  const body = data.subarray(end + 1, end + 1 + Number(size));
  at = end + 1 + Number(size) + 1;
  const path = join(out, entry.path);
  mkdirSync(dirname(path), { recursive: true });
  if (entry.mode === "120000") symlinkSync(body.toString(), path);
  else {
    writeFileSync(path, body);
    chmodSync(path, entry.mode === "100755" ? 0o755 : 0o644);
  }
}
console.log(JSON.stringify({ commit, files: blobs.length, nested }));
