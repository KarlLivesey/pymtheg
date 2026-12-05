// SPDX-License-Identifier: MIT
// External macro identity: a dependency's macro link names the Cargo crate
// only with registry provenance; names beside it stay unresolved.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { graph, observe } from "./rust-graph-harness.mjs";
import { macroLock, registrySource } from "./graph-rust-macro-lock.mjs";
const proved = (target) => ({ target, assumes: [] });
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

test("names beside an external macro stay unresolved without the macro's source", async (t) => {
  // `kv`'s locked source is present: its macro emits only the input's item.
  const { pin } = await registrySource(t, [
    [
      "kv",
      "1.0.0",
      {
        "Cargo.toml": '[package]\nname="kv"\nversion="1.0.0"\nedition="2021"\n',
        "src/lib.rs":
          "#[macro_export]\nmacro_rules! make { ($name:ident) => { pub struct $name; $crate::helper!($name); }; }\n#[macro_export]\nmacro_rules! helper { ($name:ident) => { impl $name { pub fn new() -> Self { $name } } }; }\n",
      },
    ],
  ]);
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
    mod sourced {
      kv::make!(Item);
      fn sibling() -> Option<u8> { None } // macro read from source
    }
  `,
    'renamed = { package = "serde", version = "1", features = ["derive"] }\nruntime = { package = "tokio", version = "1", features = ["macros", "rt"] }\nregistry = { package = "slotmap", version = "1" }\nkv = "1"',
    {
      "Cargo.lock": pin(
        macroLock([
          ["serde", "1.0.229", ["serde_derive", "1.0.229"]],
          ["tokio", "1.54.1", ["tokio-macros", "2.7.2"]],
          ["slotmap", "1.0.7"],
          ["kv", "1.0.0"],
        ]),
      ),
    },
  );
  assert.deepEqual(
    at("types", "Option", "// macro read from source"),
    proved("option::Option"),
  );
  for (const marker of [
    "// derive across glob",
    "// attribute across glob",
    "// bang across glob",
    "// local crate spelling",
    "// absent Cargo edge",
  ])
    assert.deepEqual(at("types", "Option", marker), proved(null));
  assert.deepEqual(
    at("types", "ItemBuilder", "// retains derived-name guard"),
    proved(null),
  );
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
