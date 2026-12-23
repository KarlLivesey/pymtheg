// SPDX-License-Identifier: MIT
// Builds the Go reader to go-reader.wasm, as manifest.json records it.
//
//   node readers/go/build.mjs           build and compare with the committed file
//   node readers/go/build.mjs --write   build, replace the file, record its sha256
//
// Maintainer-time only: never run by `npm ci`, `npm test` or an install hook.
// Needs rustc at the manifest's version with the wasm32-unknown-unknown target
// (RUSTUP_TOOLCHAIN chooses one) and wasm-opt from binaryen (set WASM_OPT to
// its path, or have it on PATH).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const flag = process.argv[2];
if (flag && flag !== "--write") {
  console.error("usage: node readers/go/build.mjs [--write]");
  process.exit(2);
}
const manifestPath = join(here, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const committed = join(here, manifest.output);
const wasmOpt = process.env.WASM_OPT ?? "wasm-opt";
/** A tool's output; what it says goes to the terminal. */
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: here,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  }).trim();
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

function checkTool(name, actual) {
  const wanted = manifest.tools[name];
  if (actual !== wanted)
    throw Error(`${name}: found ${actual}, manifest pins ${wanted}`);
  console.log(`${name} ${actual}`);
}
checkTool("rustc", run("rustc", ["--version"]).split(" ")[1]);
checkTool(
  "wasm-opt",
  /\((version_\d+)\)/.exec(run(wasmOpt, ["--version"]))?.[1],
);

const work = mkdtempSync(join(tmpdir(), "go-reader-"));
try {
  const sysroot = run("rustc", ["--print", "sysroot"]);
  const flags = [
    // No path of this machine in the file: panics name their source file.
    `--remap-path-prefix=${here}=go-reader`,
    `--remap-path-prefix=${sysroot}=rust`,
    // Room for syntax nested as deep as the parser allows.
    "-Clink-arg=-zstack-size=8388608",
    // A backstop: past 1 GiB the module stops, and its host starts another.
    // The largest published file, 14 MB, takes a fifth of it.
    "-Clink-arg=--max-memory=1073741824",
  ];
  run(
    "cargo",
    [
      "build",
      "--release",
      "--lib",
      "--locked",
      "--target",
      "wasm32-unknown-unknown",
    ],
    {
      env: {
        ...process.env,
        CARGO_TARGET_DIR: work,
        CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f"),
      },
    },
  );
  const built = join(work, manifest.output);
  run(wasmOpt, [
    "-Os",
    // What rustc's target already uses.
    "--enable-bulk-memory",
    "--enable-multivalue",
    "--enable-mutable-globals",
    "--enable-nontrapping-float-to-int",
    "--enable-reference-types",
    "--enable-sign-ext",
    join(work, "wasm32-unknown-unknown/release/go_reader.wasm"),
    "-o",
    built,
  ]);
  const bytes = readFileSync(built);
  for (const path of [here, homedir(), sysroot, work])
    if (bytes.includes(path))
      throw Error("the built file holds a path of this machine");
  const digest = sha256(built);
  console.log(
    `built ${manifest.output}, ${bytes.length} bytes, sha256 ${digest}`,
  );
  if (flag === "--write") {
    copyFileSync(built, committed);
    manifest.sha256 = digest;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`wrote ${manifest.output} and its sha256`);
  } else {
    const found = sha256(committed);
    if (found !== digest || manifest.sha256 !== digest)
      throw Error(
        `committed ${found} / manifest ${manifest.sha256} differ from the build ${digest}`,
      );
    console.log("the committed file and the manifest match the build");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
