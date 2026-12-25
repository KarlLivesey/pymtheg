// SPDX-License-Identifier: MIT
// Packages a project declares that are not downloaded: graph index names
// them, per install root, with the project's own command and what it writes.
import "./isolated-config.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { PassThrough, Readable } from "node:stream";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runGraphInWorker } from "../dist/cli/graph-runner.js";
import { executeGraph } from "../dist/graph/commands.js";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { initializeWorkspace } from "../dist/project/workspace.js";
import {
  askDependencies,
  dependencyQuestion,
  settleDependencies,
} from "../dist/project/dependency-answers.js";
import { dependencyGaps } from "../dist/project/dependencies.js";

function project(files) {
  const root = mkdtempSync(join(tmpdir(), "pym-deps-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("graph index names the packages that aren't downloaded and the command for each install root", async () => {
  const cache = mkdtempSync(join(tmpdir(), "pym-gomod-"));
  mkdirSync(join(cache, "example.com/!there@v1.0.0"), { recursive: true });
  const saved = process.env.GOMODCACHE;
  process.env.GOMODCACHE = cache;
  try {
    const root = project({
      "package.json": JSON.stringify({
        name: "app",
        workspaces: ["packages/*"],
        dependencies: { "left-pad": "^1.3.0", "is-odd": "^3.0.0" },
      }),
      "node_modules/is-odd/package.json": "{}",
      "packages/lib/package.json": JSON.stringify({
        name: "lib",
        devDependencies: { app: "*", "@scope/util": "1.0.0" },
      }),
      "src/a.ts": "export const a = 1;\n",
      "src/later.ts": "export const later = 1;\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      "tools/go.mod":
        "module example.com/tools\n\nrequire (\n\texample.com/There v1.0.0\n\texample.com/missing v0.2.0\n\texample.com/side v1.0.0 // indirect\n\texample.com/local v1.0.0\n)\n\nreplace example.com/local => ../local\n",
      "tools/main.go": "package main\n\nfunc main() {}\n",
    });
    // A download can create a lockfile even when some packages remain
    // missing. Model that write without running a package manager. The
    // index waits in its worker for the answer this thread gives.
    const response = await runGraphInWorker(
      { command: "index", root },
      {
        signal: new AbortController().signal,
        settleDependencies: async (_, gaps) => {
          assert.equal(
            gaps.find((gap) => gap.language === "typescript").command,
            "npm install",
          );
          writeFileSync(join(root, "package-lock.json"), "{}");
          // Meanwhile the user edits what is ignored.
          writeFileSync(join(root, ".gitignore"), "src/later.ts\n");
          return { answers: { typescript: "yes" }, waited: true };
        },
      },
    );
    assert.deepEqual(
      response.dependencies.map(
        ({ language, directory, missing, command }) => ({
          language,
          directory,
          missing,
          command,
        }),
      ),
      [
        {
          language: "go",
          directory: "tools",
          missing: ["example.com/missing"],
          command: "go mod download",
        },
        {
          language: "typescript",
          directory: ".",
          missing: ["@scope/util", "left-pad"],
          command: "npm ci",
        },
      ],
    );
    const warning = response.warnings.find(
      (w) => w.code === "dependencies-missing",
    );
    assert.match(
      warning.message,
      /these packages aren't downloaded: @scope\/util, left-pad/,
    );
    // Not trusted on this machine: no package manager runs, and it says how
    // to trust the checkout rather than offering a yes that cannot run.
    assert.match(
      warning.message,
      /yes: not run, this checkout is not trusted on this machine/,
    );
    assert.match(warning.message, /pymtheg init --trust/);
    // A query does not look; only graph index does.
    const query = await executeGraph({ command: "status", root });
    assert.equal(query.dependencies, undefined);
    // What changed during the question was read again: nothing is behind.
    assert.deepEqual(query.staleFiles, []);
    assert.equal(query.sync.complete, true);
    // A Cargo.lock its manifests have outgrown (a path dependency at a
    // version the lock does not pin): Cargo would update it, so what the
    // manifests declare is checked, not the stale pins.
    const lock = (rows) =>
      "version = 3\n" +
      rows
        .map(
          ([name, version, source]) =>
            `\n[[package]]\nname = "${name}"\nversion = "${version}"\n` +
            (source
              ? 'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
              : ""),
        )
        .join("");
    const stale = project({
      "fuzz/Cargo.toml":
        '[package]\nname = "fuzz"\nversion = "0.0.1"\n\n[dependencies]\npym-fixture-wanted = "1"\nglob = { path = "../glob" }\n\n[workspace]\nmembers = ["."]\n',
      "fuzz/Cargo.lock": lock([
        ["fuzz", "0.0.1"],
        ["glob", "0.1.0"],
        ["pym-fixture-wanted", "1.0.0", true],
        ["pym-fixture-dropped", "0.4.4", true],
      ]),
      "glob/Cargo.toml": '[package]\nname = "glob"\nversion = "0.2.0"\n',
    });
    assert.deepEqual(
      (await dependencyGaps({ root: stale, trusted: false })).map(
        ({ language, directory, missing }) => ({
          language,
          directory,
          missing,
        }),
      ),
      [
        {
          language: "rust",
          directory: "fuzz",
          missing: ["pym-fixture-wanted"],
        },
      ],
    );
  } finally {
    if (saved === undefined) delete process.env.GOMODCACHE;
    else process.env.GOMODCACHE = saved;
  }
});

test("the question names the packages and each answer; a capital remembers it; nothing is written without a yes", async () => {
  const root = project({
    "package.json": JSON.stringify({ dependencies: { "left-pad": "1" } }),
    "package-lock.json": "{}",
  });
  await initializeWorkspace(root, undefined, { trust: "trusted" });
  const shown = new PassThrough();
  let text = "";
  shown.on("data", (chunk) => (text += chunk));
  const asked = [];
  const ask = async (gaps) => {
    asked.push(gaps);
    // "t" has no temp copy here and is asked again; "N" is no, always.
    return askDependencies(gaps, Readable.from(["t\nN\n"]), shown);
  };
  const written = [];
  const settle = (options = {}) =>
    settleDependencies(root, {
      write: (t) => written.push(t),
      ...options,
    }).then(({ answers }) => answers);
  assert.deepEqual(await settle({ ask }), { typescript: "no" });
  assert.match(
    text,
    /These typescript packages aren't downloaded: left-pad\. Do you want me to download them\?/,
  );
  assert.match(
    text,
    /\[y\] yes, run `npm ci` in the project \(writes node_modules\/\)/,
  );
  assert.match(text, /\[n\] no, index without them/);
  // Enter takes what an index without a terminal does: the temp copy where
  // there is one, else no.
  const enter = (gaps) =>
    askDependencies(gaps, Readable.from(["\n"]), new PassThrough());
  assert.deepEqual(await enter(asked[0]), { answer: "no", always: false });
  assert.deepEqual(
    await enter([{ ...asked[0][0], tempCopy: "Go's module cache" }]),
    { answer: "temp", always: false },
  );
  // Install roots sharing a command are one choice, naming each folder.
  const gap = (directory) => ({
    language: "go",
    directory,
    missing: ["example.com/m"],
    checked: 1,
    command: "go mod download",
    writes: "Go's module cache",
  });
  const roots = dependencyQuestion([gap("."), gap("cron"), gap("otel/otlp")]);
  assert.equal(roots.match(/\[y\]/g).length, 1);
  assert.match(
    roots,
    /\[y\] yes, run `go mod download` in the project, cron\/, otel\/otlp\/ \(writes/,
  );
  const settings = JSON.parse(
    readFileSync(join(root, ".pymtheg/settings.json"), "utf8"),
  );
  assert.equal(settings.graph.dependencies.typescript, "no");
  // Remembered: not asked again. Without a terminal: no for TypeScript.
  assert.deepEqual(await settle({ ask }), { typescript: "no" });
  assert.equal(asked.length, 1);
  assert.equal(existsSync(join(root, "node_modules")), false);
  const fresh = project({
    "package.json": JSON.stringify({ dependencies: { "left-pad": "1" } }),
  });
  await initializeWorkspace(fresh, undefined, { trust: "trusted" });
  assert.deepEqual(
    (await settleDependencies(fresh, { write: () => {} })).answers,
    { typescript: "no" },
  );
  assert.equal(existsSync(join(fresh, "node_modules")), false);
  assert.equal(existsSync(join(fresh, "package-lock.json")), false);
  // Yes with the lockfile's package manager missing: said plainly, and no
  // other package manager runs in its place.
  const yarn = project({
    "package.json": JSON.stringify({ dependencies: { "left-pad": "1" } }),
    "yarn.lock": "# yarn lockfile v1\n",
  });
  await initializeWorkspace(yarn, undefined, { trust: "trusted" });
  const path = process.env.PATH;
  process.env.PATH = mkdtempSync(join(tmpdir(), "pym-empty-path-"));
  try {
    // The question says so before anyone answers.
    assert.match(
      dependencyQuestion(await dependencyGaps({ root: yarn, trusted: false })),
      /\[y\] yes: not possible here, yarn is not installed/,
    );
    const { failures } = await settleDependencies(yarn, {
      given: { typescript: "yes" },
      write: () => {},
    });
    assert.match(failures[0].error, /^yarn is not installed/);
    // A yes the user chose that could not run is, like a no, asked about
    // again only once another package is missing.
    let questions = 0;
    const yes = async () => (questions++, { answer: "yes", always: false });
    for (let run = 0; run < 2; run++)
      await settleDependencies(yarn, { ask: yes, write: () => {} });
    assert.equal(questions, 1);
    // What the tool writes is passed on without the login in an address,
    // also where the address comes in two pieces; its last line may be open.
    writeFileSync(
      join(process.env.PATH, "yarn"),
      `#!${process.execPath}
const { writeSync } = require("node:fs");
writeSync(2, "Updating \`sparse+http://me:Zq7pla");
writeSync(2, "nted@localhost/i/\` index\\n");
writeSync(2, "Authorization:\\n  Zq7planted\\nthen\\nit needs authorization:\\nrun cargo login\\n");
writeSync(2, "x ".repeat(3000) + "https://me:Zq7planted");
writeSync(2, "Zq7planted@localhost/r\\nlast\\n");
writeSync(1, "10%\\r20%\\rat https://Zq7planted@localhost/r");
`,
      { mode: 0o755 },
    );
    const passed = [];
    await settleDependencies(yarn, {
      given: { typescript: "yes" },
      write: (part) => passed.push(part),
    });
    const all = passed.join("");
    assert.ok(all.includes("Updating `sparse+http://localhost/i/` index\n"));
    assert.match(all, /10%\r20%\r[^]*at https:\/\/localhost\/r/);
    assert.match(
      all,
      /Authorization:\n {2}…\nthen\nit needs authorization:\nrun cargo login\n/,
    );
    assert.match(all, /x …\nlast\n/);
    assert.ok(!all.includes("Zq7pla"));
  } finally {
    process.env.PATH = path;
  }
  assert.equal(existsSync(join(yarn, "node_modules")), false);
  assert.equal(existsSync(join(yarn, "package-lock.json")), false);
});

test("MCP: the index summary lists what isn't downloaded, and download on index applies and keeps an answer", async () => {
  const root = project({
    "package.json": JSON.stringify({ dependencies: { "left-pad": "1" } }),
    "package-lock.json": "{}",
    "src/a.ts": "export const a = 1;\n",
  });
  await initializeWorkspace(root, undefined, { trust: "trusted" });
  const s = await connect(root);
  try {
    const index = async (args = {}) =>
      (await s.graph("index", undefined, args)).answer;
    const [gap] = (await index()).summary.dependencies;
    assert.deepEqual(
      [gap.language, gap.missing, gap.command],
      ["typescript", ["left-pad"], "npm ci"],
    );
    await index({ download: { typescript: "no" }, remember: true });
    const settings = JSON.parse(
      readFileSync(join(root, ".pymtheg/settings.json"), "utf8"),
    );
    assert.equal(settings.graph.dependencies.typescript, "no");
    assert.equal(existsSync(join(root, "node_modules")), false);
  } finally {
    await s.close();
  }
});
