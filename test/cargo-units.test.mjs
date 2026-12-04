// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// The trusted Rust route's proof that Cargo completed each expected build
// script and proc macro, read from a target directory in Cargo's per-unit
// and legacy layouts. The first test writes Cargo's files directly; the
// second builds a real workspace when cargo is installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { unfinished } from "../dist/graph/languages/rust/cargo-units.js";
import { expectedUnits } from "../dist/graph/languages/rust/toolchain.js";
import { cargoMacro, cargoScript } from "./cargo-unit-fixtures.mjs";

const LAYOUTS = ["unit", "legacy"];
const NONE = { scripts: [], macros: [] };

function writeTree(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function scratch(use) {
  const root = await mkdtemp(join(tmpdir(), "pym-cargo-units-"));
  try {
    return await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** What `unfinished` reports for `files` written into a fresh target's debug profile. */
async function proof(root, name, files, units, workspace) {
  const target = join(root, name);
  writeTree(join(target, "debug"), files);
  return unfinished(target, { units, root: workspace });
}

const gatesScript = {
  kind: "script",
  package: "gates",
  crate: "build_script_build",
  src: "/w/build.rs",
};
const pmMacro = (src = "/x0/src/lib.rs") => ({
  kind: "macro",
  package: "pm",
  crate: "pm",
  src,
});

test("completed units in either layout are proved", async () => {
  await scratch(async (root) => {
    for (const layout of LAYOUTS)
      assert.deepEqual(
        await proof(
          root,
          layout,
          {
            ...cargoScript(layout, "gates", "/w/build.rs"),
            ...cargoMacro(layout, "pm", "pm", "/x0/src/lib.rs"),
          },
          [gatesScript, pmMacro()],
        ),
        NONE,
        layout,
      );
  });
});

const haveRealCargo = (process.env.PATH ?? "")
  .split(delimiter)
  .some((dir) => dir && existsSync(join(dir, "cargo")));

test(
  "real Cargo: completed units are proved, and a failed rebuild's leftovers are not",
  haveRealCargo ? {} : { skip: "no cargo on PATH" },
  async () => {
    await scratch(async (root) => {
      const ws = join(root, "ws");
      const target = join(root, "target");
      const files = {
        "Cargo.toml":
          '[workspace]\nmembers = ["app", "pm", "other"]\nresolver = "2"\n',
        "app/Cargo.toml":
          '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\nbuild = "build/main.rs"\n[dependencies]\npm = { path = "../pm" }\n',
        "app/build/main.rs":
          'fn main() {\n  println!("cargo:rerun-if-env-changed=PYM_FAIL_SCRIPT");\n  if std::env::var_os("PYM_FAIL_SCRIPT").is_some() { panic!("planted failure"); }\n}\n',
        "app/src/main.rs": "pm_macros::nothing!();\nfn main() {}\n",
        // A proc macro whose crate name another package also uses.
        "pm/Cargo.toml":
          '[package]\nname = "pm"\nversion = "0.1.0"\nedition = "2021"\n[lib]\nproc-macro = true\nname = "pm_macros"\n',
        "pm/src/lib.rs":
          "use proc_macro::TokenStream;\n#[proc_macro]\npub fn nothing(_: TokenStream) -> TokenStream { TokenStream::new() }\n",
        "other/Cargo.toml":
          '[package]\nname = "other"\nversion = "0.1.0"\nedition = "2021"\n[lib]\nproc-macro = true\nname = "pm_macros"\n',
        "other/src/lib.rs":
          "use proc_macro::TokenStream;\n#[proc_macro]\npub fn other(_: TokenStream) -> TokenStream { TokenStream::new() }\n",
      };
      writeTree(ws, files);
      const env = {
        ...process.env,
        CARGO_TARGET_DIR: target,
        CARGO_NET_OFFLINE: "true",
        CARGO_TERM_COLOR: "never",
      };
      delete env.PYM_FAIL_SCRIPT;
      const cargo = (args, extra = {}) =>
        spawnSync("cargo", args, {
          cwd: ws,
          env: { ...env, ...extra },
          encoding: "utf8",
        });
      const meta = cargo(["metadata", "--format-version", "1", "--offline"]);
      assert.equal(meta.status, 0, meta.stderr);
      const units = expectedUnits(JSON.parse(meta.stdout));
      assert.deepEqual(
        units.units.map((u) => `${u.kind} ${u.package} ${u.crate}`).sort(),
        [
          "macro other pm_macros",
          "macro pm pm_macros",
          "script app build_script_main",
        ],
      );
      // `other` is only checked as a member, so only pm's library is expected here.
      units.units = units.units.filter((u) => u.package !== "other");
      const check = (extra) =>
        cargo(["check", "--workspace", "--keep-going", "--offline"], extra);
      assert.equal(check().status, 0);
      assert.deepEqual(await unfinished(target, units), {
        scripts: [],
        macros: [],
      });
      // The build script fails on a rebuild: its old stdout stays.
      assert.notEqual(check({ PYM_FAIL_SCRIPT: "1" }).status, 0);
      assert.deepEqual(await unfinished(target, units), {
        scripts: ["build script of app did not finish"],
        macros: [],
      });
      assert.equal(check().status, 0);
      assert.deepEqual((await unfinished(target, units)).scripts, []);
      // The proc macro fails on a rebuild: its old library stays.
      writeFileSync(
        join(ws, "pm/src/lib.rs"),
        files["pm/src/lib.rs"] + 'compile_error!("planted");\n',
      );
      assert.notEqual(check().status, 0);
      assert.deepEqual((await unfinished(target, units)).macros, ["pm_macros"]);
      // Another package's proc macro with the same crate name is built as a
      // library, and does not stand in for pm's.
      writeFileSync(
        join(ws, "app/Cargo.toml"),
        files["app/Cargo.toml"] +
          'other_pm = { package = "other", path = "../other" }\n',
      );
      writeFileSync(join(ws, "app/src/main.rs"), "fn main() {}\n");
      check();
      assert.deepEqual((await unfinished(target, units)).macros, ["pm_macros"]);
      writeFileSync(join(ws, "pm/src/lib.rs"), files["pm/src/lib.rs"]);
      assert.equal(check().status, 0);
      assert.deepEqual(await unfinished(target, units), {
        scripts: [],
        macros: [],
      });
    });
  },
);
