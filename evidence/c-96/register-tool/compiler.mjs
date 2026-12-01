// SPDX-License-Identifier: MIT
// Run with the pinned rustc. All binaries and raw inputs stay in owned scratch.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const scratch = resolve(process.argv[2]);
const dist = process.argv[3];
const parseRust = dist
  ? (
      await import(
        pathToFileURL(resolve(dist, "graph/languages/rust/parse.js"))
      )
    ).parseRust
  : undefined;
const crate = "registration_proof";
const cfg = 'dylint_lib="perfectionist"';
const guard = 'dylint_lib = "perfectionist"';
const feature = `#![cfg_attr(${guard}, feature(register_tool))]`;
const guarded = (meta) => `#![cfg_attr(${guard}, ${meta})]`;
const marker = "mod kept { pub struct Marker; } pub use kept::Marker;";
const tool = `#[cfg_attr(${guard}, perfectionist::probe)]\n${marker}`;
const exact = (...lines) =>
  [feature, guarded("register_tool(perfectionist)"), ...lines, tool].join("\n");
const scoped = (body) =>
  ["#![feature(register_tool)]", "#![deny(unused_attributes)]", body].join(
    "\n",
  );

const cases = {
  inactive: { source: exact() },
  alwaysInactive: {
    source: "#![cfg_attr(any(), register_tool(123))]\n" + marker,
  },
  active: { source: exact(), active: true, bootstrap: true },
  activeStable: { source: exact(), active: true },
  inactiveImport: {
    source: exact("use attrs::register_tool;"),
    imported: true,
  },
  activeImport: {
    source: exact(
      "#![feature(custom_inner_attributes)]",
      "use attrs::register_tool;",
    ),
    active: true,
    bootstrap: true,
    imported: true,
  },
  activeImportExactFeatures: {
    source: exact("use attrs::register_tool;"),
    active: true,
    bootstrap: true,
    imported: true,
  },
  activeAlias: {
    source: exact(
      "#![feature(custom_inner_attributes)]",
      "use attrs::register_tool as alias;",
      "use alias as register_tool;",
    ),
    active: true,
    bootstrap: true,
    imported: true,
  },
  activeGlob: {
    source: exact("mod facade { pub use attrs::*; }", "pub use facade::*;"),
    active: true,
    bootstrap: true,
    imported: true,
  },
  activeDerivedGlob: {
    source: exact(
      "mod facade { #[derive(attrs::InjectRegistration)] pub struct Expansion; }",
      "pub use facade::*;",
    ),
    active: true,
    bootstrap: true,
    imported: true,
  },
  qualifiedOuter: {
    source: "#[attrs::register_tool(perfectionist)] pub struct Marker;",
    imported: true,
  },
  qualifiedInner: {
    source: exact(
      "#![feature(custom_inner_attributes)]",
      "#![attrs::register_tool(perfectionist)]",
    ),
    active: true,
    bootstrap: true,
    imported: true,
  },
  qualifiedToolLookalike: {
    source: exact(
      guarded("perfectionist::register_tool(fake)"),
      "#[fake::probe] pub struct Check;",
    ),
    active: true,
    bootstrap: true,
  },
  absoluteLookalike: {
    source: [feature, guarded("::register_tool(perfectionist)"), marker].join(
      "\n",
    ),
    active: true,
    bootstrap: true,
  },
  malformedInactive: {
    source: [feature, guarded("register_tool(123)"), marker].join("\n"),
  },
  empty: {
    source: [feature, guarded("register_tool()"), marker].join("\n"),
    active: true,
    bootstrap: true,
  },
  noList: {
    source: [feature, guarded("register_tool"), marker].join("\n"),
    active: true,
    bootstrap: true,
  },
  literal: {
    source: [feature, guarded("register_tool(123)"), marker].join("\n"),
    active: true,
    bootstrap: true,
  },
  path: {
    source: [feature, guarded("register_tool(foo::bar)"), marker].join("\n"),
    active: true,
    bootstrap: true,
  },
  assignment: {
    source: [feature, guarded('register_tool = "foo"'), marker].join("\n"),
    active: true,
    bootstrap: true,
  },
  multiple: {
    source: [
      feature,
      guarded("register_tool(perfectionist, other_tool)"),
      "#[other_tool::probe]",
      marker,
    ].join("\n"),
    active: true,
    bootstrap: true,
  },
  nestedInline: {
    source: scoped(
      `mod kept { ${guarded("register_tool(perfectionist)")} pub struct Marker; } pub use kept::Marker;`,
    ),
    active: true,
    bootstrap: true,
  },
  nestedFile: {
    source: scoped("mod kept; pub use kept::Marker;"),
    child: `${guarded("register_tool(perfectionist)")} pub struct Marker;`,
    active: true,
    bootstrap: true,
  },
  outer: {
    source: scoped(
      "#[register_tool(perfectionist)] mod kept { pub struct Marker; } pub use kept::Marker;",
    ),
    active: true,
    bootstrap: true,
  },
};

const env = { ...process.env };
delete env.RUSTC_BOOTSTRAP;
function compile(cwd, args, bootstrap = false) {
  const result = spawnSync(
    "rustc",
    ["--edition=2024", "--error-format=json", ...args],
    {
      cwd,
      env: bootstrap ? { ...env, RUSTC_BOOTSTRAP: crate } : env,
      encoding: "utf8",
    },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const diagnostics = result.stderr
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .filter(
      ({ spans, level }) =>
        spans?.length && (level === "error" || level === "warning"),
    )
    .map(({ level, code, message }) => ({
      level,
      code: code?.code ?? null,
      message,
    }));
  return { exit: result.status, diagnostics };
}

await mkdir(scratch, { recursive: true });
await writeFile(
  join(scratch, "attrs.rs"),
  `
extern crate proc_macro;
#[proc_macro_attribute]
pub fn register_tool(_: proc_macro::TokenStream, _: proc_macro::TokenStream) -> proc_macro::TokenStream {
    "pub struct Replacement;".parse().unwrap()
}
#[proc_macro_derive(InjectRegistration)]
pub fn inject(_: proc_macro::TokenStream) -> proc_macro::TokenStream {
    "pub use ::attrs::register_tool;".parse().unwrap()
}
`,
);
assert.equal(
  compile(scratch, [
    "--crate-type=proc-macro",
    "--crate-name=attrs",
    "attrs.rs",
    "-o",
    "libattrs.so",
  ]).exit,
  0,
);

const casesReceipt = {};
for (const [name, input] of Object.entries(cases)) {
  const work = join(scratch, name);
  await mkdir(work);
  await writeFile(join(work, "lib.rs"), input.source);
  if (input.child) await writeFile(join(work, "kept.rs"), input.child);
  const build = compile(
    work,
    [
      "--crate-type=rlib",
      "--crate-name=" + crate,
      "lib.rs",
      "-o",
      "lib" + crate + ".rlib",
      ...(input.imported ? ["--extern", "attrs=../libattrs.so"] : []),
      ...(input.active ? ["--cfg", cfg] : []),
    ],
    input.bootstrap,
  );
  const checked = {};
  if (build.exit === 0) {
    for (const exported of ["Marker", "Replacement"]) {
      await writeFile(
        join(work, "consumer.rs"),
        `pub fn check(_: ${crate}::${exported}) {}\n`,
      );
      checked[exported] =
        compile(work, [
          "--crate-type=rlib",
          "--crate-name=consumer",
          "consumer.rs",
          "--extern",
          crate + "=lib" + crate + ".rlib",
          "-L",
          "dependency=..",
        ]).exit === 0;
    }
  }
  const sourceEvidence = [];
  if (parseRust)
    for (const [path, text] of [
      ["lib.rs", input.source],
      ["kept.rs", input.child],
    ]) {
      if (!text) continue;
      const parsed = await parseRust({ path, text });
      const opaque = [
        ...new Set(
          parsed.symbols.flatMap((s) =>
            (s.data?.opaqueItemAttributes ?? []).filter((a) =>
              a.includes("register_tool"),
            ),
          ),
        ),
      ].sort();
      sourceEvidence.push({ file: path, status: parsed.status, opaque });
    }
  casesReceipt[name] = {
    active: !!input.active,
    scopedBootstrap: !!input.bootstrap,
    ...build,
    exports: checked,
    ...(parseRust ? { sourceEvidence } : {}),
  };
}
for (const name of [
  "inactive",
  "alwaysInactive",
  "active",
  "inactiveImport",
  "malformedInactive",
]) {
  assert.equal(casesReceipt[name].exit, 0, name);
  assert.deepEqual(
    casesReceipt[name].exports,
    { Marker: true, Replacement: false },
    name,
  );
}
for (const name of [
  "activeImport",
  "activeImportExactFeatures",
  "activeAlias",
  "activeGlob",
  "activeDerivedGlob",
])
  assert.ok(
    casesReceipt[name].diagnostics.some((d) => d.code === "E0659"),
    name,
  );
assert.ok(
  casesReceipt.activeStable.diagnostics.some((d) => d.code === "E0554"),
);
for (const name of ["qualifiedOuter", "qualifiedInner"])
  assert.deepEqual(
    casesReceipt[name].exports,
    { Marker: false, Replacement: true },
    name,
  );
for (const name of [
  "noList",
  "literal",
  "path",
  "assignment",
  "nestedInline",
  "nestedFile",
  "outer",
])
  assert.equal(casesReceipt[name].exit, 1, name);
if (parseRust) {
  assert.deepEqual(casesReceipt.alwaysInactive.sourceEvidence[0].opaque, []);
  for (const name of [
    "activeImportExactFeatures",
    "activeGlob",
    "activeDerivedGlob",
    "qualifiedOuter",
    "qualifiedInner",
    "absoluteLookalike",
    "literal",
    "path",
    "assignment",
    "nestedInline",
    "nestedFile",
    "outer",
  ])
    assert.ok(
      casesReceipt[name].sourceEvidence.some(
        (s) => s.opaque.length || s.status === "failed",
      ),
      name,
    );
}
const version = spawnSync("rustc", ["--version"], { env, encoding: "utf8" });
assert.equal(version.status, 0);
console.log(
  JSON.stringify(
    { rustc: version.stdout.trim(), cases: casesReceipt },
    null,
    2,
  ),
);
