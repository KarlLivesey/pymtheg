// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const scratch = resolve(process.argv[2]);
const crate = "paired_registration";
const sentinel = "C96_PROC_ATTRIBUTE_EXECUTED";
const condition = 'dylint_lib = "perfectionist"';
const paired = `#![cfg_attr(${condition}, feature(register_tool))]
#![cfg_attr(${condition}, register_tool(perfectionist))]`;
const env = { ...process.env };
delete env.RUSTC_BOOTSTRAP;
function compile(cwd, edition, args, bootstrap = false) {
  const result = spawnSync(
    "rustc",
    [`--edition=${edition}`, "--error-format=json", ...args],
    {
      cwd,
      env: bootstrap ? { ...env, RUSTC_BOOTSTRAP: crate } : env,
      encoding: "utf8",
    },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const procExecuted = result.stderr.split("\n").includes(sentinel);
  const stderr = result.stderr
    .trim()
    .split("\n")
    .filter((line) => line && line !== sentinel)
    .map(JSON.parse);
  return {
    exit: result.status,
    procExecuted,
    errors: stderr
      .filter((d) => d.level === "error" && d.spans?.length)
      .map((d) => ({ code: d.code?.code ?? null, message: d.message })),
  };
}
mkdirSync(scratch);
writeFileSync(
  join(scratch, "attrs.rs"),
  `
extern crate proc_macro;
#[proc_macro_attribute]
pub fn register_tool(_: proc_macro::TokenStream, _: proc_macro::TokenStream) -> proc_macro::TokenStream {
    eprintln!("${sentinel}");
    "pub struct Replacement;".parse().unwrap()
}
#[proc_macro_derive(InjectRegistration)]
pub fn inject(_: proc_macro::TokenStream) -> proc_macro::TokenStream {
    "pub use ::attrs::register_tool;".parse().unwrap()
}
`,
);
assert.equal(
  compile(scratch, "2024", [
    "--crate-name=attrs",
    "--crate-type=proc-macro",
    "attrs.rs",
    "-o",
    "libattrs.so",
  ]).exit,
  0,
);
const ordinary = "pub struct Marker;";
const toolUse = `#[cfg_attr(${condition}, perfectionist::probe)] ${ordinary}`;
const cases = {
  inactive: {
    source: paired + "\n" + toolUse,
    active: false,
    bootstrap: false,
    accepted: true,
  },
  active: { source: paired + "\n" + toolUse, accepted: true },
  noBootstrap: {
    source: paired + "\n" + toolUse,
    bootstrap: false,
    code: "E0554",
  },
  named: {
    source:
      paired + "\nextern crate attrs; use attrs::register_tool;\n" + toolUse,
    code: "E0659",
  },
  named2015: {
    source:
      paired + "\nextern crate attrs; use attrs::register_tool;\n" + toolUse,
    edition: "2015",
    code: "E0659",
  },
  withoutPrelude: {
    source:
      paired +
      "\n#![no_implicit_prelude]\nextern crate attrs; use attrs::register_tool;\n" +
      ordinary,
    code: "E0659",
  },
  guardedCompetitor: {
    source:
      paired + `\n#[cfg(${condition})] use attrs::register_tool;\n` + toolUse,
    code: "E0659",
  },
  deriveWildcard: {
    source:
      paired +
      "\nmod facade { #[derive(attrs::InjectRegistration)] pub struct Derived; }\npub use facade::*;\n" +
      toolUse,
    code: "E0659",
  },
  ordinaryNames: {
    source:
      paired +
      "\n#[allow(non_camel_case_types)] pub struct register_tool;\nmacro_rules! register_tool { () => {} }\nregister_tool!();\n" +
      toolUse,
    accepted: true,
  },
  qualified: {
    source: "#[attrs::register_tool(perfectionist)] pub struct Marker;",
    active: false,
    bootstrap: false,
    accepted: true,
    executed: true,
  },
};
const receipt = {};
for (const [name, test] of Object.entries(cases)) {
  const cwd = join(scratch, name);
  mkdirSync(cwd);
  writeFileSync(join(cwd, "lib.rs"), test.source);
  const active = test.active ?? true;
  const scopedBootstrap = test.bootstrap ?? true;
  const edition = test.edition ?? "2024";
  const result = compile(
    cwd,
    edition,
    [
      "--cap-lints=allow",
      "--crate-type=rlib",
      "--crate-name=" + crate,
      "--extern",
      "attrs=../libattrs.so",
      "lib.rs",
      "-o",
      "lib" + crate + ".rlib",
      ...(active ? ["--cfg", condition] : []),
    ],
    scopedBootstrap,
  );
  assert.equal(result.exit, test.accepted ? 0 : 1, name);
  assert.equal(result.procExecuted, !!test.executed, name);
  if (test.code)
    assert.ok(
      result.errors.some((d) => d.code === test.code),
      name,
    );
  const exports = {};
  if (test.accepted)
    for (const binding of ["Marker", "Replacement"]) {
      writeFileSync(
        join(cwd, "consumer.rs"),
        `pub fn check(_: ${crate}::${binding}) {}\n`,
      );
      exports[binding] =
        compile(cwd, edition, [
          "--crate-name=consumer",
          "--crate-type=rlib",
          "consumer.rs",
          "--extern",
          crate + "=lib" + crate + ".rlib",
          "-L",
          "dependency=..",
        ]).exit === 0;
      assert.equal(
        exports[binding],
        binding === (test.executed ? "Replacement" : "Marker"),
        name,
      );
    }
  receipt[name] = { edition, active, scopedBootstrap, ...result, exports };
}
const version = spawnSync("rustc", ["--version", "--verbose"], {
  env,
  encoding: "utf8",
});
assert.equal(version.status, 0);
const compiler = version.stdout.trim().split("\n");
assert.ok(
  compiler.includes("commit-hash: 48a229ceaefd4985c50990b14116b6d856af0985"),
);
console.log(JSON.stringify({ compiler, cases: receipt }, null, 2));
