// SPDX-License-Identifier: MIT
// External macro identity: a dependency's macro is known only with registry
// provenance through Cargo; its output may define only names from its input.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { graph, observe } from "./rust-graph-harness.mjs";
import { macroLock } from "./graph-rust-macro-lock.mjs";
const proved = (target) => ({ target, assumes: [] });
const assumed = (target) => ({ target, assumes: ["rust-external-macro-name"] });
const manifestWith = (dependencies) =>
  `[package]\nname="app"\nversion="0.0.0"\nedition="2021"\n[dependencies]\n${dependencies}`;
async function projectObservations(sources, manifest, manifests = []) {
  const g = await graph(
    sources,
    Object.fromEntries([["Cargo.toml", manifest], ...manifests]),
    {},
    { clean: true },
  );
  return (path) => observe(g, path);
}
/** Index src/lib.rs (plus support files) and observe it. */
async function observations(text, dependencies = "", support = {}) {
  const parts = Object.entries(support);
  return (
    await projectObservations(
      Object.fromEntries([
        ["src/lib.rs", text],
        ...parts.filter(([name]) => name.endsWith(".rs")),
      ]),
      manifestWith(dependencies),
      parts.filter(([name]) => /Cargo\.(?:toml|lock)$/.test(name)),
    )
  )("src/lib.rs");
}

async function tokioMacroOrigin(fixture, options = {}) {
  const directory = new URL(
    `fixtures/graph-rust-macro-identity/${fixture}/`,
    import.meta.url,
  );
  const load = (file) => readFile(new URL(file, directory), "utf8");
  const support =
    options.lock === false ? [] : [["Cargo.lock", await load("Cargo.lock")]];
  if (options.config)
    support.push([options.configPath ?? ".cargo/config.toml", options.config]);
  const file = options.file ?? "src/lib.rs";
  const sources = { [file]: await load("src/lib.rs") };
  if (fixture === "tokio-patched") {
    support.push(["macros/Cargo.toml", await load("macros/Cargo.toml")]);
    sources["macros/src/lib.rs"] = await load("macros/src/lib.rs");
  }
  const manifest = await load("Cargo.toml");
  return (
    await projectObservations(
      sources,
      options.features
        ? manifest.replace('["macros", "rt-multi-thread"]', options.features) +
            (options.devDependencies ?? "")
        : manifest,
      support,
    )
  )(file);
}

test("qualified macros keep the Cargo identity through unrelated globs", async () => {
  const at = await observations(
    `
    mod qualified {
      mod export { pub struct Extra; }
      use export::*;
      fn caller() {
        #[derive(::renamed::Serialize)]
        struct Item;
        let _: Option<u8> = None; // derive across glob
        let _: ItemBuilder; // retains derived-name guard
      }
      fn attribute() {
        #[runtime::test]
        async fn inner() {}
        let _: Option<u8> = None; // attribute across glob
      }
      fn bang() {
        registry::new_key_type! { struct Item; }
        let _: Option<u8> = None; // bang across glob
      }
    }
    mod local_prefix {
      mod renamed { pub struct Serialize; }
      #[derive(renamed::Serialize)]
      struct Item;
      fn sibling() -> Option<u8> { None } // local crate spelling
    }
    mod typo {
      #[derive(::typo::Serialize)]
      struct Item;
      fn sibling() -> Option<u8> { None } // absent Cargo edge
    }
  `,
    'renamed = { package = "serde", version = "1", features = ["derive"] }\nruntime = { package = "tokio", version = "1", features = ["macros", "rt"] }\nregistry = { package = "slotmap", version = "1" }',
    {
      "Cargo.lock": macroLock([
        ["serde", "1.0.229", ["serde_derive", "1.0.229"]],
        ["tokio", "1.54.1", ["tokio-macros", "2.7.2"]],
        ["slotmap", "1.0.7"],
      ]),
    },
  );
  for (const marker of [
    "// derive across glob",
    "// attribute across glob",
    "// bang across glob",
  ])
    assert.deepEqual(at("types", "Option", marker), assumed("option::Option"));
  for (const marker of ["// local crate spelling", "// absent Cargo edge"])
    assert.deepEqual(at("types", "Option", marker), proved(null));
  assert.deepEqual(
    at("types", "ItemBuilder", "// retains derived-name guard"),
    proved(null),
  );
});

test("a renamed Tokio facade needs registry evidence for the macro implementation", async () => {
  const registry = await tokioMacroOrigin("tokio-registry");
  const patched = await tokioMacroOrigin("tokio-patched");
  const configured = await tokioMacroOrigin("tokio-registry", {
    config:
      '[patch.crates-io]\nreplacement = { package = "tokio-macros", path = "macros" }\n',
  });
  for (const marker of [
    "// main by path",
    "// test by import",
    "// test by path",
  ]) {
    // `use runtime::test` competes with the built-in `#[test]`; the import's
    // namespace is unknown without the crate's source.
    assert.deepEqual(
      registry("types", "Option", marker),
      marker === "// test by import" ? proved(null) : assumed("option::Option"),
    );
    assert.deepEqual(patched("types", "Option", marker), proved(null));
    assert.deepEqual(configured("types", "Option", marker), proved(null));
  }
});

test("without a lockfile a plain registry requirement identifies the facade macro", async () => {
  // Most library repositories commit no Cargo.lock. A plain version
  // requirement with no override resolves the facade and the crate
  // implementing its macro from crates.io; an override can replace either.
  const unlocked = await tokioMacroOrigin("tokio-registry", { lock: false });
  const patched = await tokioMacroOrigin("tokio-patched", { lock: false });
  const configSource = await tokioMacroOrigin("tokio-registry", {
    lock: false,
    config:
      '[source.crates-io]\nreplace-with = "vendored"\n[source.vendored]\ndirectory = "vendor"\n',
  });
  for (const marker of ["// main by path", "// test by import"]) {
    assert.deepEqual(
      unlocked("types", "Option", marker),
      marker === "// test by import" ? proved(null) : assumed("option::Option"),
    );
    for (const withheld of [patched, configSource])
      assert.deepEqual(withheld("types", "Option", marker), proved(null));
  }
  // The macro's name comes from the registry facade's published re-export;
  // a replaced registry has no registry provenance.
  for (const at of [unlocked, patched])
    assert.deepEqual(
      at("macros", "runtime::main", "#[runtime::main("),
      proved("#[main]"),
    );
  assert.deepEqual(
    configSource("macros", "runtime::main", "#[runtime::main("),
    proved(null),
  );
});

test("a captured Cargo config that patches the facade itself withholds its macros", async () => {
  // Cargo takes the patched `tokio`, not the registry release, so neither
  // the macro link nor its expansion is the registry crate's. A config in
  // any directory of the checkout applies when Cargo runs there, and a
  // lockfile written from elsewhere does not rule it out.
  const patchTokio = '[patch.crates-io]\ntokio = { path = "vendor/tokio" }\n';
  const cases = [
    await tokioMacroOrigin("tokio-registry", {
      lock: false,
      config: patchTokio,
    }),
    await tokioMacroOrigin("tokio-registry", {
      lock: false,
      configPath: "tools/.cargo/config.toml",
      config: patchTokio,
    }),
    await tokioMacroOrigin("tokio-registry", {
      configPath: "tools/.cargo/config.toml",
      config: patchTokio,
    }),
  ];
  for (const at of cases) {
    assert.deepEqual(
      at("macros", "runtime::main", "#[runtime::main("),
      proved(null),
    );
    assert.deepEqual(at("types", "Option", "// main by path"), proved(null));
  }
  // Control: the same locked project with no config names the macro.
  const locked = await tokioMacroOrigin("tokio-registry");
  assert.deepEqual(
    locked("macros", "runtime::main", "#[runtime::main("),
    proved("#[main]"),
  );
});

test("an uncatalogued export needs registry provenance through the dependency chain", async () => {
  const source = `
    #[derive(facade::Alternative)]
    struct Item;
    fn sibling() -> Option<u8> { None } // uncatalogued export
  `;
  const registry =
    'source="registry+https://github.com/rust-lang/crates.io-index"\n';
  const lock =
    macroLock([["facade", "1.0.0", ["bridge", "1.0.0"]]]) +
    'dependencies=["implementation"]\n[[package]]\nname="implementation"\nversion="1.0.0"\n';
  const control = await observations(source, 'facade="1"', {
    "Cargo.lock": lock + registry,
  });
  const patched = await observations(source, 'facade="1"', {
    "Cargo.lock": lock,
  });
  assert.deepEqual(
    control("types", "Option", "// uncatalogued export"),
    assumed("option::Option"),
  );
  assert.deepEqual(
    patched("types", "Option", "// uncatalogued export"),
    proved(null),
  );
});

test("a registry macro imported by name withholds its scope without the crate's source", async () => {
  const at = await observations(
    `
    use bitflags::bitflags;
    bitflags! {
      #[derive(Default, Clone, Copy, Eq, PartialEq, Hash)]
      pub struct Borders: u8 { const TOP = 1; }
    }
    fn sibling() -> Option<u8> { None } // named bang import
    fn from_macro(_: Borders) {} // name from input
  `,
    'bitflags = "=2.13.2"',
  );
  assert.deepEqual(at("types", "Option", "// named bang import"), proved(null));
  assert.deepEqual(at("types", "Borders", "// name from input"), proved(null));
});

test("an external macro with file, literal or generator input supplies no item names", async () => {
  const at = await observations(
    `
    mod proto {
      tonic::include_proto!("pkg");
      fn f() -> Option<u8> { None } // proto
    }
    fn sql() {
      sqlx::migrate!();
      let _: Option<u8> = None; // sql
    }
    fn paths() {
      loader::load!(relative/source.rs);
      let _: Option<u8> = None; // path
    }
    fn literals() {
      loader::load!(42, true);
      let _: Option<u8> = None; // literal
    }
  `,
    'tonic="0.14"\nsqlx="0.8"\nloader="1"',
  );
  for (const marker of ["// proto", "// sql", "// path", "// literal"])
    assert.deepEqual(at("types", "Option", marker), proved(null));
  {
    const at = await observations(
      `
      mod errors {
        error_chain::error_chain! { errors { BadPath {} } }
        fn generated() -> Result<()> { Ok(()) } // error chain
      }
      mod scaffold {
        uniffi::setup_scaffolding!(Library);
        fn generated() -> Option<u8> { None } // uniffi
      }
      mod bindings {
        wit_bindgen::generate!({ world: Library });
        fn generated() -> Option<u8> { None } // wit
      }
      mod ui {
        slint::include_modules!(Library);
        fn generated() -> Option<u8> { None } // slint
      }
      mod rpc {
        tonic::include_proto!(Library);
        fn generated() -> Option<u8> { None } // tonic
      }
    `,
      'error-chain="0.12"\nuniffi="0.29"\nwit-bindgen="0.51"\nslint="1"\ntonic="0.14"',
    );
    assert.deepEqual(at("types", "Result", "// error chain"), proved(null));
    for (const marker of ["// uniffi", "// wit", "// slint", "// tonic"]) {
      assert.deepEqual(at("types", "Option", marker), proved(null));
    }
  }
});

test("attribute and derive inputs bound whole components of item names", async () => {
  const at = await observations(
    `
    struct ConfigBuilder;
    struct config_builder;
    struct CONFIG_X;
    struct Configuration;
    struct FieldName;
    struct FieldNameBuilder;
    struct VariantNameBuilder;
    fn builders() {
      #[derive(derive_builder::Builder)]
      struct Config { FieldName: u8 }
      let _: ConfigBuilder; // pascal
      let _: config_builder; // snake
      let _: CONFIG_X; // screaming
      let _: Option<u8>; // unrelated
      let _: Configuration; // partial component
      let _: FieldName; // field exact
      let _: FieldNameBuilder; // field suffix
    }
    fn tagged() {
      #[serde_with::serde_as]
      enum Config { VariantName }
      let _: ConfigBuilder; // attr generated
      let _: VariantNameBuilder; // attr variant suffix
    }
  `,
    'derive_builder="0.20"\nserde_with={version="3",features=["macros"]}',
    {
      "Cargo.lock": macroLock([
        ["derive_builder", "0.20.2", ["derive_builder_macro", "0.20.2"]],
        ["serde_with", "3.17.0", ["serde_with_macros", "3.17.0"]],
      ]),
    },
  );
  assert.deepEqual(at("types", "ConfigBuilder", "// pascal"), proved(null));
  assert.deepEqual(at("types", "config_builder", "// snake"), proved(null));
  assert.deepEqual(at("types", "CONFIG_X", "// screaming"), proved(null));
  assert.deepEqual(
    at("types", "Option", "// unrelated"),
    assumed("option::Option"),
  );
  assert.deepEqual(
    at("types", "Configuration", "// partial component"),
    assumed("Configuration"),
  );
  assert.deepEqual(at("types", "FieldName", "// field exact"), proved(null));
  assert.deepEqual(
    at("types", "FieldNameBuilder", "// field suffix"),
    assumed("FieldNameBuilder"),
  );
  assert.deepEqual(
    at("types", "ConfigBuilder", "// attr generated"),
    proved(null),
  );
  assert.deepEqual(
    at("types", "VariantNameBuilder", "// attr variant suffix"),
    assumed("VariantNameBuilder"),
  );
});

test("external macros recover unrelated names with an assumption, but keep competing input names and globs", async () => {
  const at = await observations(
    `
    fn outside() {}
    fn call() {
      // The key-item macro also occurs in Helix's workspace.
      slotmap::new_key_type! { struct CursorKey; }
      outside(); // checkout
      let _: Option<u8> = None; // library
    }
    fn generated() {
      slotmap::new_key_type! { struct Option; }
      let _: Option; // input
    }
    mod glob {
      use slotmap::*;
      slotmap::new_key_type! { struct CursorKey; }
      fn missing() -> Option<u8> { None } // glob
    }
    mod generated_modules {
      automod::dir!("src/modules");
      fn missing() -> Option<u8> { None } // layout
    }
    mod forwarded_glob {
      cfg_if::cfg_if! { if #[cfg(unix)] { use slotmap::*; } }
      fn missing() -> Option<u8> { None } // input glob
    }
    mod generated_names {
      use paste::paste as build;
      build! { struct [<Opt ion>]; }
      fn missing() -> Option { Option } // pasted
    }
  `,
    'slotmap="1"\nautomod="1"\npaste="1"\ncfg-if="1"',
  );
  assert.deepEqual(at("calls", "outside", "// checkout"), assumed("outside"));
  assert.deepEqual(
    at("types", "Option", "// library"),
    assumed("option::Option"),
  );
  assert.deepEqual(at("types", "Option", "// input"), proved(null));
  assert.deepEqual(at("types", "Option", "// glob"), proved(null));
  assert.deepEqual(at("types", "Option", "// layout"), proved(null));
  assert.deepEqual(at("types", "Option", "// input glob"), proved(null));
  assert.deepEqual(at("types", "Option", "// pasted"), proved(null));
});

test("attribute inputs include the full item and derive inputs include the type", async () => {
  const at = await observations(
    `
    mod wrapper {
      #[tokio::main]
      async fn start() { let _: Option<u8> = None; } // inside
      fn outside() -> Result<(), ()> { Ok(()) } // outside
      fn same_name() -> Option<u8> { None } // also in input
    }
    mod derives {
      #[derive(Clone, serde::Serialize)]
      struct Records;
      fn len(_: Records) -> Option<u8> { None } // mixed derive
    }
  `,
    'tokio={version="1",features=["macros","rt-multi-thread"]}\nserde={version="1",features=["derive"]}',
    {
      "Cargo.lock": macroLock([
        ["tokio", "1.54.1", ["tokio-macros", "2.7.2"]],
        ["serde", "1.0.229", ["serde_derive", "1.0.229"]],
      ]),
    },
  );
  assert.deepEqual(at("types", "Option", "// inside"), proved(null));
  assert.deepEqual(
    at("types", "Result", "// outside"),
    assumed("result::Result"),
  );
  assert.deepEqual(at("types", "Option", "// also in input"), proved(null));
  assert.deepEqual(
    at("types", "Records", "// mixed derive"),
    proved("derives::Records"),
  );
  assert.deepEqual(
    at("types", "Option", "// mixed derive"),
    assumed("option::Option"),
  );
});
