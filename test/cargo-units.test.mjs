// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// The trusted Rust route's proof that Cargo completed each expected build
// script and proc macro, read from a target directory in Cargo's per-unit
// and legacy layouts. The fixture cases write Cargo's files directly; the
// last test builds a real workspace when cargo is installed. The route-level
// controls (partial state, caching, declared inputs) are in
// graph-rust-toolchain.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { unfinished } from "../dist/graph/languages/rust/cargo-units.js";
import { expectedUnits } from "../dist/graph/languages/rust/toolchain.js";
import {
  cargoMacro,
  cargoScript,
  cargoSuccess,
} from "./cargo-unit-fixtures.mjs";

const LAYOUTS = ["unit", "legacy"];
const NONE = { scripts: [], macros: [] };
const SCRIPT = {
  scripts: ["build script of gates did not finish"],
  macros: [],
};
const MACRO = { scripts: [], macros: ["pm"] };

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

test("a unit without its own success proof or identity is unfinished", async () => {
  await scratch(async (root) => {
    const cases = (layout) => {
      const complete = {
        ...cargoScript(layout, "gates", "/w/build.rs"),
        ...cargoMacro(layout, "pm", "pm", "/x0/src/lib.rs"),
      };
      const unit = layout === "unit";
      const runFingerprint = unit
        ? "build/gates/0123456789abcdef/fingerprint/run-build-script-build-script-build"
        : ".fingerprint/gates-0123456789abcdef/run-build-script-build-script-build";
      const compileDepInfo = unit
        ? "build/gates/1123456789abcdef/out/build_script_build.d"
        : "build/gates-1123456789abcdef/build_script_build-1123456789abcdef.d";
      const macroFingerprint = unit
        ? "build/pm/abcdef0123456789/fingerprint/lib-pm"
        : ".fingerprint/pm-abcdef0123456789/lib-pm";
      const macroLibrary = unit
        ? "build/pm/abcdef0123456789/out/libpm-abcdef0123456789.so"
        : "deps/libpm-abcdef0123456789.so";
      const macroDepInfo = unit
        ? "build/pm/abcdef0123456789/out/pm-abcdef0123456789.d"
        : "deps/pm-abcdef0123456789.d";
      const without = (...names) =>
        Object.fromEntries(
          Object.entries(complete).filter(([name]) => !names.includes(name)),
        );
      return [
        // A failed rebuild: Cargo empties the success hash and leaves the
        // previous stdout, JSON and library in place.
        [
          "failed script rebuild",
          { ...complete, [runFingerprint]: "" },
          SCRIPT,
        ],
        [
          "failed macro rebuild",
          { ...complete, [macroFingerprint]: "" },
          MACRO,
        ],
        [
          "script hash not hex",
          { ...complete, [runFingerprint]: "not-a-cargo-hash" },
          SCRIPT,
        ],
        ["script JSON missing", without(`${runFingerprint}.json`), SCRIPT],
        [
          "macro JSON unreadable",
          { ...complete, [`${macroFingerprint}.json`]: "{" },
          MACRO,
        ],
        // A run whose fingerprint names no proved compilation of this script.
        [
          "script run not linked",
          {
            ...complete,
            [`${runFingerprint}.json`]: '{"rustc":1,"deps":[],"local":[]}',
          },
          SCRIPT,
        ],
        ["script dep-info missing", without(compileDepInfo), SCRIPT],
        ["macro dep-info missing", without(macroDepInfo), MACRO],
        // Another package's proc macro with the same crate name and source.
        [
          "macro in another package",
          {
            ...without(
              macroFingerprint,
              `${macroFingerprint}.json`,
              macroLibrary,
              macroDepInfo,
            ),
            ...cargoMacro(layout, "other", "pm", "/x0/src/lib.rs"),
          },
          MACRO,
        ],
        // The right package folder, but a unit built from another source.
        [
          "macro from another source",
          { ...complete, [macroDepInfo]: "lib: /elsewhere/src/lib.rs\n" },
          MACRO,
        ],
      ];
    };
    for (const layout of LAYOUTS)
      for (const [label, files, expected] of cases(layout))
        assert.deepEqual(
          await proof(root, `${layout}-${label.replaceAll(" ", "-")}`, files, [
            gatesScript,
            pmMacro(),
          ]),
          expected,
          `${layout} ${label}`,
        );
  });
});

test("units of one package name are told apart by version; copies of one version do not stand in for another", async () => {
  await scratch(async (root) => {
    const units = [
      pmMacro("/x0/src/lib.rs"),
      pmMacro("/x1/src/lib.rs"),
      {
        kind: "script",
        package: "dup",
        crate: "build_script_build",
        src: "/d0/build.rs",
      },
      {
        kind: "script",
        package: "dup",
        crate: "build_script_build",
        src: "/d1/build.rs",
      },
    ];
    for (const layout of LAYOUTS) {
      const macro = (i, hash) =>
        cargoMacro(layout, "pm", "pm", `/x${i}/src/lib.rs`, hash);
      const dup = (i, run, compile, built) =>
        cargoScript(layout, "dup", `/d${i}/build.rs`, { run, compile, built });
      const firstScript = dup(
        0,
        "b000000000000000",
        "c000000000000000",
        "d000000000000000",
      );
      const cases = [
        [
          "both versions",
          {
            ...macro(0, "a000000000000000"),
            ...macro(1, "a000000000000001"),
            ...firstScript,
            ...dup(
              1,
              "b000000000000001",
              "c000000000000001",
              "d000000000000001",
            ),
          },
          NONE,
        ],
        [
          "two copies of the first macro version",
          {
            ...macro(0, "a000000000000000"),
            ...macro(0, "a000000000000002"),
            ...firstScript,
            ...dup(
              1,
              "b000000000000001",
              "c000000000000001",
              "d000000000000001",
            ),
          },
          MACRO,
        ],
        [
          "two runs of the first script version",
          {
            ...macro(0, "a000000000000000"),
            ...macro(1, "a000000000000001"),
            ...firstScript,
            ...dup(
              0,
              "b000000000000002",
              "c000000000000002",
              "d000000000000002",
            ),
          },
          { scripts: ["build script of dup did not finish"], macros: [] },
        ],
      ];
      for (const [label, files, expected] of cases)
        assert.deepEqual(
          await proof(
            root,
            `${layout}-${label.replaceAll(" ", "-")}`,
            files,
            units,
          ),
          expected,
          `${layout} ${label}`,
        );
    }
  });
});

test("only the root rustc compiled proves a unit; a root it merely read does not", async () => {
  await scratch(async (root) => {
    // Two versions of pm, each with a build script. v1 compiles and reads
    // v2's roots with include_str!, as Cargo writes it (unnormalised); v2
    // fails, so it has no unit of its own.
    const v1 = (layout) => ({
      ...cargoMacro(layout, "pm", "pm", "/x0/src/lib.rs", "a000000000000000", [
        "/x0/src/extra.rs",
        "/x0/src/../../x1/src/lib.rs",
      ]),
      ...cargoScript(layout, "pm", "/x0/build.rs", {
        inputs: ["/x0/../x1/build.rs"],
      }),
    });
    const units = [0, 1].flatMap((i) => [
      pmMacro(`/x${i}/src/lib.rs`),
      {
        kind: "script",
        package: "pm",
        crate: "build_script_build",
        src: `/x${i}/build.rs`,
      },
    ]);
    for (const layout of LAYOUTS) {
      assert.deepEqual(
        await proof(root, `${layout}-include`, v1(layout), units),
        { scripts: ["build script of pm did not finish"], macros: ["pm"] },
        layout,
      );
      // v1 alone is proved, with its modules and includes after its root.
      assert.deepEqual(
        await proof(root, `${layout}-v1`, v1(layout), [units[0], units[1]]),
        NONE,
        layout,
      );
      // An expected root listed after another file was not the one compiled.
      assert.deepEqual(
        await proof(
          root,
          `${layout}-later`,
          {
            ...cargoMacro(
              layout,
              "pm",
              "pm",
              "/x0/src/lib.rs",
              "a000000000000000",
              ["/x1/src/lib.rs"],
            ),
            ...cargoScript(layout, "pm", "/x0/build.rs", {
              inputs: ["/x1/build.rs"],
            }),
          },
          [units[2], units[3]],
        ),
        { scripts: ["build script of pm did not finish"], macros: ["pm"] },
        layout,
      );
    }
  });
});

test("one unit proves one identity: versions sharing a root, by path or symlink, stay unfinished", async () => {
  await scratch(async (root) => {
    // Real files, so roots can be compared through symlinks.
    writeTree(root, {
      "shared/lib.rs": "",
      "shared/build.rs": "",
      "own0/lib.rs": "",
      "own0/build.rs": "",
      "own1/lib.rs": "",
      "own1/build.rs": "",
    });
    for (const i of [0, 1]) {
      mkdirSync(join(root, `link${i}`));
      for (const file of ["lib.rs", "build.rs"])
        symlinkSync(join(root, "shared", file), join(root, `link${i}`, file));
    }
    const units = (dir) =>
      [0, 1].flatMap((i) => [
        pmMacro(join(root, dir(i), "lib.rs")),
        {
          kind: "script",
          package: "pm",
          crate: "build_script_build",
          src: join(root, dir(i), "build.rs"),
        },
      ]);
    const unit = (layout, i, dir) => ({
      ...cargoMacro(
        layout,
        "pm",
        "pm",
        join(root, dir, "lib.rs"),
        `a00000000000000${i}`,
      ),
      ...cargoScript(layout, "pm", join(root, dir, "build.rs"), {
        run: `b00000000000000${i}`,
        compile: `c00000000000000${i}`,
        built: `d00000000000000${i}`,
      }),
    });
    // Both versions compiled their scripts; only pm 0.1.0's ran and its
    // library built (the shared script panics for pm 0.2.0).
    const onlyFirst = (layout, dir) => ({
      ...unit(layout, 0, dir(0)),
      ...cargoSuccess(
        layout === "unit"
          ? "build/pm/c000000000000001/fingerprint/build-script-build-script-build"
          : ".fingerprint/pm-c000000000000001/build-script-build-script-build",
        "d000000000000001",
      ),
      [layout === "unit"
        ? "build/pm/c000000000000001/out/build_script_build.d"
        : "build/pm-c000000000000001/build_script_build-c000000000000001.d"]:
        `script: ${join(root, dir(1), "build.rs")}\n`,
    });
    const both = (layout, dir) => ({
      ...unit(layout, 0, dir(0)),
      ...unit(layout, 1, dir(1)),
    });
    const lexical = () => "shared";
    const symlinked = (i) => `link${i}`;
    const own = (i) => `own${i}`;
    const missing = {
      scripts: ["build script of pm did not finish"],
      macros: ["pm"],
    };
    for (const layout of LAYOUTS)
      for (const [label, dir, files, expected] of [
        ["lexical, one success", lexical, onlyFirst(layout, lexical), missing],
        [
          "symlinked, one success",
          symlinked,
          onlyFirst(layout, symlinked),
          missing,
        ],
        // Ambiguous even when both succeeded: nothing tells the units apart.
        ["lexical, two successes", lexical, both(layout, lexical), missing],
        [
          "symlinked, two successes",
          symlinked,
          both(layout, symlinked),
          missing,
        ],
        // Control: distinct roots, both compiled and ran.
        ["distinct, two successes", own, both(layout, own), NONE],
      ])
        assert.deepEqual(
          await proof(
            root,
            `${layout}-${label.replaceAll(/[ ,]+/g, "-")}`,
            files,
            units(dir),
          ),
          expected,
          `${layout} ${label}`,
        );
  });
});

test("dep-info roots are read as Cargo reads them: only spaces are escaped", async () => {
  await scratch(async (root) => {
    for (const layout of LAYOUTS)
      for (const src of [
        "/w/a\\b/lib.rs",
        "/w/sp ace/lib.rs",
        "/w/x\\ y/lib.rs",
      ]) {
        const files = cargoMacro(layout, "pm", "pm", src, "abcdef0123456789", [
          "/w/other.rs",
        ]);
        assert.deepEqual(
          await proof(root, `${layout}-${src.replaceAll(/\W+/g, "-")}`, files, [
            pmMacro(src),
          ]),
          NONE,
          `${layout} ${src}`,
        );
      }
  });
});

test("local dep-info paths resolve from the workspace root, and without one prove nothing", async () => {
  await scratch(async (root) => {
    for (const layout of LAYOUTS) {
      const files = {
        ...cargoScript(layout, "gates", "build.rs"),
        ...cargoMacro(layout, "pm", "pm", "pm/src/lib.rs"),
      };
      const units = [gatesScript, pmMacro("/w/pm/src/lib.rs")];
      assert.deepEqual(
        await proof(root, `${layout}-rooted`, files, units, "/w"),
        NONE,
        layout,
      );
      assert.deepEqual(
        await proof(root, `${layout}-unrooted`, files, units),
        { ...SCRIPT, macros: ["pm"] },
        layout,
      );
    }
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

test(
  "real Cargo: a version that only reads another version's roots does not prove it",
  haveRealCargo ? {} : { skip: "no cargo on PATH" },
  async () => {
    await scratch(async (root) => {
      // Two versions of pm with build scripts, path dependencies inside the
      // workspace folder but not members, so rustc gets relative roots.
      const pm = (version, lib, build) => ({
        [`pm${version}/Cargo.toml`]: `[package]\nname = "pm"\nversion = "0.${version}.0"\nedition = "2021"\nbuild = "build.rs"\n[lib]\nproc-macro = true\n`,
        [`pm${version}/src/lib.rs`]: lib,
        [`pm${version}/build.rs`]: build,
      });
      const macro =
        "#[proc_macro]\npub fn m(_: proc_macro::TokenStream) -> proc_macro::TokenStream { proc_macro::TokenStream::new() }\n";
      const workspace = (v2Lib, v2Build) => ({
        "Cargo.toml":
          '[workspace]\nmembers = ["app"]\nexclude = ["pm1", "pm2"]\nresolver = "2"\n',
        "app/Cargo.toml":
          '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\npm_one = { package = "pm", path = "../pm1" }\npm_two = { package = "pm", path = "../pm2" }\n',
        "app/src/main.rs": "fn main() {}\n",
        ...pm(
          1,
          `mod extra;\nconst _V2: &str = include_str!("../../pm2/src/lib.rs");\n${macro}`,
          'const _V2: &str = include_str!("../pm2/build.rs");\nfn main() {}\n',
        ),
        "pm1/src/extra.rs": "pub fn e() {}\n",
        ...pm(2, v2Lib, v2Build),
      });
      const run = (name, files) =>
        realCheck(root, name, (ws) => writeTree(ws, files));
      const good = run("good", workspace(macro, "fn main() {}\n"));
      assert.deepEqual(
        good.units.units
          .map((u) => `${u.kind} ${u.package} ${u.src.slice(root.length)}`)
          .sort(),
        [
          "macro pm /good/pm1/src/lib.rs",
          "macro pm /good/pm2/src/lib.rs",
          "script pm /good/pm1/build.rs",
          "script pm /good/pm2/build.rs",
        ],
      );
      assert.equal(good.status, 0);
      assert.deepEqual(await unfinished(good.target, good.units), {
        scripts: [],
        macros: [],
      });
      const bad = run(
        "bad",
        workspace(
          'compile_error!("planted v2 failure");\n',
          'compile_error!("planted v2 build script failure");\nfn main() {}\n',
        ),
      );
      assert.notEqual(bad.status, 0);
      assert.deepEqual(await unfinished(bad.target, bad.units), {
        scripts: ["build script of pm did not finish"],
        macros: ["pm"],
      });
    });
  },
);

test(
  "real Cargo: versions sharing a root, by path or symlink, are not proved by one version's success",
  haveRealCargo ? {} : { skip: "no cargo on PATH" },
  async () => {
    await scratch(async (root) => {
      const macro =
        "#[proc_macro]\npub fn m(_: proc_macro::TokenStream) -> proc_macro::TokenStream { proc_macro::TokenStream::new() }\n";
      // The shared script fails only for pm 0.2.0.
      const script =
        'fn main() {\n  if env!("CARGO_PKG_VERSION") == "0.2.0" { panic!("planted pm 0.2.0 failure"); }\n}\n';
      const manifest = (version, lib, build) =>
        `[package]\nname = "pm"\nversion = "0.${version}.0"\nedition = "2021"\nbuild = "${build}"\n[lib]\nproc-macro = true\npath = "${lib}"\n`;
      const base = {
        "Cargo.toml":
          '[workspace]\nmembers = ["app"]\nexclude = ["pm1", "pm2"]\nresolver = "2"\n',
        "app/Cargo.toml":
          '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\npm_one = { package = "pm", path = "../pm1" }\npm_two = { package = "pm", path = "../pm2" }\n',
        "app/src/main.rs": "fn main() {}\n",
        "shared/lib.rs": macro,
        "shared/build.rs": script,
      };
      const workspaces = {
        lexical: (ws) =>
          writeTree(ws, {
            ...base,
            "pm1/Cargo.toml": manifest(
              1,
              "../shared/lib.rs",
              "../shared/build.rs",
            ),
            "pm2/Cargo.toml": manifest(
              2,
              "../shared/lib.rs",
              "../shared/build.rs",
            ),
          }),
        symlinked: (ws) => {
          writeTree(ws, {
            ...base,
            "pm1/Cargo.toml": manifest(1, "src/lib.rs", "build.rs"),
            "pm2/Cargo.toml": manifest(2, "src/lib.rs", "build.rs"),
          });
          for (const i of [1, 2]) {
            mkdirSync(join(ws, `pm${i}/src`));
            symlinkSync(
              join(ws, "shared/lib.rs"),
              join(ws, `pm${i}/src/lib.rs`),
            );
            symlinkSync(
              join(ws, "shared/build.rs"),
              join(ws, `pm${i}/build.rs`),
            );
          }
        },
      };
      for (const [name, write] of Object.entries(workspaces)) {
        const { units, status, target } = realCheck(root, name, write);
        assert.deepEqual(
          units.units.map((u) => `${u.kind} ${u.package}`).sort(),
          ["macro pm", "macro pm", "script pm", "script pm"],
          name,
        );
        assert.notEqual(status, 0, name);
        assert.deepEqual(
          await unfinished(target, units),
          { scripts: ["build script of pm did not finish"], macros: ["pm"] },
          name,
        );
      }
    });
  },
);

test(
  "real Cargo: crate roots with a literal backslash or a space are proved",
  haveRealCargo ? {} : { skip: "no cargo on PATH" },
  async () => {
    await scratch(async (root) => {
      const macro =
        "#[proc_macro]\npub fn m(_: proc_macro::TokenStream) -> proc_macro::TokenStream { proc_macro::TokenStream::new() }\n";
      const pkg = (name, lib) => ({
        [`${name}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\nbuild = "b\\\\s/build.rs"\n[lib]\nproc-macro = true\npath = "${lib.replaceAll("\\", "\\\\")}"\n`,
        [`${name}/${lib}`]: macro,
        [`${name}/b\\s/build.rs`]: "fn main() {}\n",
      });
      const { units, status, target } = realCheck(root, "escapes", (ws) =>
        writeTree(ws, {
          "Cargo.toml": '[workspace]\nmembers = ["app"]\nresolver = "2"\n',
          "app/Cargo.toml":
            '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nslash = { path = "../slash" }\nspace = { path = "../space" }\n',
          "app/src/main.rs": "fn main() {}\n",
          ...pkg("slash", "a\\b/lib.rs"),
          ...pkg("space", "sp ace/lib.rs"),
        }),
      );
      assert.equal(status, 0);
      assert.equal(units.units.length, 4);
      assert.deepEqual(await unfinished(target, units), {
        scripts: [],
        macros: [],
      });
    });
  },
);

/** Write a workspace with `write`, then `cargo metadata` and `cargo check` it offline. */
function realCheck(root, name, write) {
  const ws = join(root, name);
  mkdirSync(ws, { recursive: true });
  write(ws);
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: join(root, `${name}-target`),
    CARGO_NET_OFFLINE: "true",
    CARGO_TERM_COLOR: "never",
  };
  const cargo = (args) =>
    spawnSync("cargo", args, { cwd: ws, env, encoding: "utf8" });
  const meta = cargo(["metadata", "--format-version", "1", "--offline"]);
  assert.equal(meta.status, 0, meta.stderr);
  const check = cargo(["check", "--workspace", "--keep-going", "--offline"]);
  return {
    units: expectedUnits(JSON.parse(meta.stdout)),
    status: check.status,
    target: env.CARGO_TARGET_DIR,
  };
}
