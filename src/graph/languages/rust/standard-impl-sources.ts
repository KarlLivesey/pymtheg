// SPDX-License-Identifier: MIT
export const standardImplToolchains: readonly {
  compiler: string;
  analyzer: string;
  hashes: Readonly<Record<string, string>>;
}[] = [
  {
    compiler: "48a229ceaefd4985c50990b14116b6d856af0985",
    analyzer: "rust-analyzer 1.98.1 (48a229c 2026-09-01)",
    hashes: {
      "core/src/convert/mod.rs":
        "95242eb094be9ab087c2bd9673736ff2125abb3430835e6a687d4aecf21625eb",
      "alloc/src/string.rs":
        "e3289c812f163ba94b10d43f7fa5ba3bf9133adeaaa7733c4d796380e9aeac1e",
    },
  },
  {
    compiler: "b940084d7eb6a299eb4bfeb8e34901bc051e7ac4",
    analyzer: "rust-analyzer 1.99.0 (b940084 2026-09-28)",
    hashes: {
      "core/src/convert/mod.rs":
        "e3e2314f58cede71077d46befcab3a381f2082130e0672b1bf01f79b5199347c",
      "alloc/src/string.rs":
        "3e9e19850a540af6378741210bdf62ef06946b1d0ba6ab34b1bb68330505bb72",
    },
  },
  {
    compiler: "23a3312d92a1c4ba0373f1e25277be20ba8bb28c",
    analyzer: "rust-analyzer 1.98.0-nightly (23a3312 2026-05-23)",
    hashes: {
      "core/src/convert/mod.rs":
        "45a0dd7cb34dcd592018f5b463493bf83254aaf3a2c909152060be8a4ea9b873",
      "alloc/src/string.rs":
        "68d7464cc83b0064bac9b600b72b4feb7c90eb5efc92def549b7eb586c6537ed",
      "alloc/src/str.rs":
        "ef6974342cf6a89eb7ce00d32a7fa49bfa88a4e9058bbfe4ca6bee2436bad8bf",
    },
  },
];

// These SCIP descriptors name impl bodies in the verified sysroot sources.
// Other bare trait-impl owners still have no proof: a nominal owner and a
// blanket parameter can have the same spelling in a SCIP descriptor.
export const standardImplSources = [
  {
    file: "core/src/convert/mod.rs",
    crate: "core",
    methods: [
      ["convert/impl#[T][`Into<U>`]into().", "convert::<T as Into<U>>::into"],
    ],
  },
  {
    file: "alloc/src/string.rs",
    crate: "alloc",
    methods: [
      [
        "string/impl#[T][ToString]to_string().",
        "string::<T as ToString>::to_string",
      ],
      [
        "string/impl#[String][Clone]clone().",
        "<string::String as Clone>::clone",
      ],
    ],
  },
  {
    file: "alloc/src/str.rs",
    crate: "alloc",
    methods: [
      ["str/impl#[str][ToOwned]to_owned().", "str::<str as ToOwned>::to_owned"],
    ],
  },
] as const;
