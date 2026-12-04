// SPDX-License-Identifier: MIT
import type { LibraryTarget } from "../../types.js";
import type { Crate, Edition, MacroRegistry } from "./cargo.js";
import {
  auditedMacro,
  compatibleRelease,
  compatibleRequirement,
} from "./macro-catalog.js";

export type LibraryUnit = Omit<LibraryTarget, "evidence" | "symbol">;
type RegistryRelease = {
  version?: string;
  requirement?: string;
  features?: readonly string[];
  macroRegistry?: MacroRegistry;
};
export type LibraryPath = {
  unit: LibraryUnit;
  parts: string[];
  registry?: readonly RegistryRelease[];
  imported?: boolean;
  namedImport?: boolean;
};

export const sysroot = new Set(["std", "core", "alloc", "proc_macro", "test"]);

export function dependencyUnit(
  crate: Crate,
  name: string,
  conditions: string[],
  possible: (conditions: string[]) => boolean,
  implies: (conditions: string[], condition: string) => boolean,
  probe = false,
): Omit<LibraryPath, "parts"> | undefined {
  if ((!crate.libraryDependencyGraphKnown && !probe) || sysroot.has(name))
    return;
  const edges = (crate.dependencies ?? []).filter(
    (edge) =>
      edge.name === name && possible([...conditions, ...edge.conditions]),
  );
  const unit = edges[0]?.packageName;
  const present = edges.filter((edge) =>
    edge.conditions.every((condition) => implies(conditions, condition)),
  );
  if (
    !unit ||
    edges.some(
      (edge) => (edge.manifest && !probe) || edge.packageName !== unit,
    ) ||
    !(probe ? edges : present).some((edge) => !edge.manifest)
  )
    return;
  const { libraryVersion: version, libraryVersionSource: versionSource } =
    edges[0]!;
  return {
    unit: {
      ecosystem: "cargo",
      unit,
      ...(version &&
      versionSource &&
      edges.every(
        (edge) =>
          edge.libraryVersion === version &&
          edge.libraryVersionSource === versionSource,
      )
        ? { version, versionSource }
        : {}),
    },
    registry: edges.map((edge) => {
      // Cargo unifies features for the same locked registry package. A
      // conditional edge can add features only where its activation is known.
      const active =
        edge.registryVersion && edge.macroRegistry
          ? [
              edge,
              ...present.filter(
                (other) =>
                  other !== edge &&
                  other.macroRegistry &&
                  other.registryVersion === edge.registryVersion,
              ),
            ]
          : [edge];
      const features =
        active.length === 1
          ? edge.features
          : active.flatMap((other) => other.features ?? []);
      return {
        ...(edge.registryVersion !== undefined
          ? { version: edge.registryVersion }
          : edge.registryRequirement !== undefined
            ? { requirement: edge.registryRequirement }
            : {}),
        ...(features ? { features } : {}),
        ...(edge.macroRegistry ? { macroRegistry: edge.macroRegistry } : {}),
      };
    }),
  };
}

// The standard prelude reexports these paths. Keep `std` on an implicit std
// path, even when its implementation is in core or alloc.
// https://doc.rust-lang.org/reference/names/preludes.html#standard-library-prelude
const preludeTypes = new Map<string, string>();
for (const [module, members] of Object.entries({
  borrow: "ToOwned",
  boxed: "Box",
  clone: "Clone",
  cmp: "Eq Ord PartialEq PartialOrd",
  convert: "AsMut AsRef From Into",
  default: "Default",
  iter: "DoubleEndedIterator ExactSizeIterator Extend IntoIterator Iterator",
  marker: "Copy Send Sized Sync Unpin",
  ops: "Drop Fn FnMut FnOnce",
  option: "Option",
  result: "Result",
  string: "String ToString",
  vec: "Vec",
})) {
  for (const name of members.split(" "))
    preludeTypes.set(name, module + "::" + name);
}
const prelude2021 = new Map([
  ["FromIterator", "iter::FromIterator"],
  ["TryFrom", "convert::TryFrom"],
  ["TryInto", "convert::TryInto"],
]);
const prelude2024 = new Map([
  ["Future", "future::Future"],
  ["IntoFuture", "future::IntoFuture"],
]);
const preludeValues = new Map([
  ["drop", "mem::drop"],
  ["Some", "option::Option::Some"],
  ["None", "option::Option::None"],
  ["Ok", "result::Result::Ok"],
  ["Err", "result::Result::Err"],
]);
const preludeMacros = new Set(
  "assert assert_eq assert_ne cfg column compile_error concat dbg debug_assert debug_assert_eq debug_assert_ne eprint eprintln env file format format_args include include_bytes include_str line matches module_path option_env panic print println stringify todo unimplemented unreachable vec write writeln".split(
    " ",
  ),
);
const standardBangExports = new Map([
  ["std", preludeMacros],
  [
    "core",
    new Set(
      "assert assert_eq assert_ne cfg column compile_error concat debug_assert debug_assert_eq debug_assert_ne env file format_args include include_bytes include_str line matches module_path option_env panic stringify todo try unimplemented unreachable write writeln".split(
        " ",
      ),
    ),
  ],
  ["alloc", new Set(["format", "vec"])],
]);
const preludeDerives = new Map([
  ["Clone", "clone"],
  ["Copy", "marker"],
  ["Debug", "fmt"],
  ["Default", "default"],
  ["Eq", "cmp"],
  ["Hash", "hash"],
  ["Ord", "cmp"],
  ["PartialEq", "cmp"],
  ["PartialOrd", "cmp"],
]);

export function preludePath(
  name: string,
  edition: Edition | null | undefined,
  namespace: "type" | "value" | "macro" | "derive",
): string[] | undefined {
  if (!edition) return;
  if (namespace === "macro")
    return preludeMacros.has(name) ? [name] : undefined;
  if (namespace === "derive") {
    const module = preludeDerives.get(name);
    return module ? [module, name] : undefined;
  }
  const path =
    namespace === "value"
      ? preludeValues.get(name)
      : (preludeTypes.get(name) ??
        (edition >= "2021" ? prelude2021.get(name) : undefined) ??
        (edition === "2024" ? prelude2024.get(name) : undefined));
  return path?.split("::");
}

const allocPreludeTypes = new Set([
  "ToOwned",
  "Box",
  "String",
  "ToString",
  "Vec",
]);

/** Entries that std and core both re-export from the same core declaration. */
export function sharedCorePrelude(
  name: string,
  namespace: "type" | "value" | "macro" | "derive",
): boolean {
  // std and core export distinct panic macros. See std/src/prelude/v1.rs
  // and core/src/prelude/v1.rs in the Rust source tree.
  if (namespace === "macro")
    return name !== "panic" && !!standardBangExports.get("core")?.has(name);
  return namespace !== "type" || !allocPreludeTypes.has(name);
}

// Known modules, whose final path segment selects an export directly rather
// than dispatching through an owning type. An unknown prefix could be a type
// alias or a reexport of a type, regardless of its capitalization.
const coreModules =
  "any arch array ascii borrow cell char clone cmp convert default error f32 f64 ffi fmt future hash hint iter marker mem net num ops option panic pin prelude primitive ptr result slice str sync sync::atomic task time".split(
    " ",
  );
const allocModules =
  "alloc borrow boxed collections collections::binary_heap collections::btree_map collections::btree_set collections::linked_list collections::vec_deque rc string sync vec".split(
    " ",
  );
const standardModules = new Map([
  ["core", new Set(coreModules)],
  ["alloc", new Set(allocModules)],
  [
    "std",
    new Set([
      ...coreModules,
      ...allocModules,
      ..."backtrace collections::hash_map collections::hash_set env fs io os os::fd os::unix os::unix::ffi os::unix::fs os::unix::io os::unix::net os::windows os::windows::ffi os::windows::fs os::windows::io path process sync::mpsc thread".split(
        " ",
      ),
    ]),
  ],
]);

type ExportNamespace =
  | "type"
  | "value"
  | "type-value"
  | "type-derive"
  | "bang"
  | "derive"
  | "attribute"
  | "multiple";

type RegistryMacro = {
  names: readonly string[];
  namespace: "bang" | "derive" | "attribute" | "type-derive";
  families: readonly string[];
  implementation?: string;
};

// Published macro facets and the implementing packages behind re-exports.
const registryMacros: Record<string, readonly RegistryMacro[]> = {
  tokio: [
    {
      names: ["main", "test"],
      namespace: "attribute",
      families: ["1.0.0"],
      implementation: "tokio-macros",
    },
    {
      names: ["select"],
      namespace: "bang",
      families: ["1.0.0"],
    },
  ],
  serde: [
    {
      names: ["Serialize", "Deserialize"],
      namespace: "derive",
      families: ["1.0.0"],
      implementation: "serde_derive",
    },
  ],
  clap: [
    {
      names: ["Parser", "Args", "Subcommand", "ValueEnum"],
      namespace: "derive",
      families: ["4.0.0"],
      implementation: "clap_derive",
    },
  ],
  rstest: [
    {
      names: ["rstest", "fixture"],
      namespace: "attribute",
      families: ["0.28.0"],
      implementation: "rstest_macros",
    },
  ],
  thiserror: [
    {
      names: ["Error"],
      namespace: "derive",
      families: ["1.0.0", "2.0.0"],
      implementation: "thiserror-impl",
    },
  ],
  defmt: [
    {
      names: ["Format"],
      namespace: "type-derive",
      families: ["1.0.1"],
      implementation: "defmt-macros",
    },
  ],
  derive_builder: [
    {
      names: ["Builder"],
      namespace: "derive",
      families: ["0.20.0"],
      implementation: "derive_builder_macro",
    },
  ],
  serde_with: [
    {
      names: ["serde_as"],
      namespace: "attribute",
      families: ["3.0.0"],
      implementation: "serde_with_macros",
    },
  ],
  schemars: [
    {
      names: ["JsonSchema"],
      namespace: "derive",
      families: ["0.8.0", "1.0.0"],
      implementation: "schemars_derive",
    },
  ],
  "pin-project": [
    {
      names: ["pin_project", "pinned_drop"],
      namespace: "attribute",
      families: ["1.0.0"],
      implementation: "pin-project-internal",
    },
  ],
  "pin-project-lite": [
    { names: ["pin_project"], namespace: "bang", families: ["0.2.0"] },
  ],
  bitflags: [{ names: ["bitflags"], namespace: "bang", families: ["2.0.0"] }],
  syn: [
    {
      names: ["parse_macro_input"],
      namespace: "bang",
      families: ["1.0.0", "2.0.0", "3.0.0"],
    },
  ],
  slotmap: [
    { names: ["new_key_type"], namespace: "bang", families: ["1.0.0"] },
  ],
  digest: [
    {
      names: ["new_test", "hash_serialization_test"],
      namespace: "bang",
      families: ["0.11.0"],
    },
  ],
};

function registryMacro(path: LibraryPath): RegistryMacro | undefined {
  const unit = path.unit.unit;
  const name = path.parts.join("::");
  return Object.hasOwn(registryMacros, unit)
    ? registryMacros[unit]!.find((entry) => entry.names.includes(name))
    : undefined;
}

export function cargoMacroSourceKnown(path: LibraryPath): boolean {
  const spec = registryMacro(path);
  const implementation = spec?.implementation;
  const direct =
    spec?.families.some((family) => registryFamily(path, family)) ||
    path.registry?.every(({ version, requirement }) =>
      auditedMacro(path.unit.unit, version, path.parts.join("::"), requirement),
    );
  return (
    !!path.registry?.length &&
    path.registry.every(
      ({ macroRegistry }) =>
        !!macroRegistry?.facade &&
        (implementation
          ? macroRegistry.implementations.includes(implementation) ||
            // C-24: an unlocked requirement inside the catalogued release
            // family resolves the facade's own dependency from the registry.
            (!!direct &&
              !!macroRegistry.unlocked &&
              !macroRegistry.unlocked.excluded.includes(implementation))
          : !!direct || macroRegistry.registryOnly),
    )
  );
}

/**
 * C-24: which crate's macro a name is. A registry facade's re-export is fixed
 * published text, so in compiling code the name is the facade's export
 * whichever source supplies the crate behind it; only what that macro
 * expands to depends on the implementing crate (`cargoMacroSourceKnown`).
 */
export function cargoMacroFacadeKnown(path: LibraryPath): boolean {
  return (
    !!path.registry?.length &&
    path.registry.every(({ macroRegistry }) => !!macroRegistry?.facade)
  );
}

export function cargoMacroReexport(path: LibraryPath): boolean {
  return registryMacro(path)?.implementation !== undefined;
}

function macroNamespace(path: LibraryPath): ExportNamespace | undefined {
  if (!cargoMacroSourceKnown(path)) return;
  const spec = registryMacro(path);
  if (spec?.families.some((family) => registryFamily(path, family))) {
    if (["serde", "clap"].includes(path.unit.unit))
      return path.registry?.every(({ features }) =>
        features?.includes("derive"),
      )
        ? "multiple"
        : undefined;
    return spec.namespace;
  }
  if (
    path.registry?.every(({ version, requirement }) =>
      auditedMacro(path.unit.unit, version, path.parts.join("::"), requirement),
    )
  )
    return "bang";
}

/** Known macro facets for the expansion-time probe. */
export function scopeMacroExport(
  path: LibraryPath,
): ExportNamespace | undefined {
  return path.unit.ecosystem === "cargo"
    ? (macroNamespace(path) ?? exportNamespace(path))
    : exportNamespace(path);
}

// Public declaration paths whose import namespace is known. A capital letter
// does not distinguish a type, a tuple constructor and a derive macro.
const standardTypes = new Set([
  ...preludeTypes.values(),
  ...prelude2021.values(),
  ...prelude2024.values(),
  ..."collections::HashMap collections::HashSet collections::BTreeMap collections::BTreeSet collections::VecDeque collections::hash_map::HashMap collections::hash_set::HashSet fmt::Formatter fmt::Result fmt::Display io::Read io::Write io::Error io::ErrorKind mem::MaybeUninit mem::ManuallyDrop marker::PhantomData ops::Bound ops::RangeBounds path::Path path::PathBuf sync::Arc sync::Mutex sync::MutexGuard sync::RwLock time::Duration time::Instant".split(
    " ",
  ),
  ..."AtomicBool AtomicPtr AtomicI8 AtomicI16 AtomicI32 AtomicI64 AtomicIsize AtomicU8 AtomicU16 AtomicU32 AtomicU64 AtomicUsize Ordering"
    .split(" ")
    .map((name) => `sync::atomic::${name}`),
]);
const standardValues = new Set(
  "env::var fs::read fs::write mem::drop mem::replace mem::size_of mem::swap mem::take thread::sleep thread::spawn ops::Bound::Unbounded".split(
    " ",
  ),
);

function registryFamily(
  path: LibraryPath,
  audited: string,
  minimum = audited,
): boolean {
  return (
    !!path.registry?.length &&
    path.registry.every(({ version, requirement }) =>
      version === undefined
        ? compatibleRequirement(audited, requirement, minimum)
        : compatibleRelease(audited, version, minimum),
    )
  );
}

export function exportNamespace(
  path: LibraryPath,
): ExportNamespace | undefined {
  const {
    unit: { ecosystem, unit },
    parts,
  } = path;
  const name = parts.join("::");
  if (ecosystem === "cargo") {
    if (
      auditedMacro(
        unit,
        path.registry?.[0]?.version,
        name,
        path.registry?.[0]?.requirement,
      ) ||
      (unit === "thiserror" && name === "Error") ||
      (unit === "syn" && name === "parse_macro_input") ||
      (unit === "tokio" && ["test", "main"].includes(name))
    )
      return macroNamespace(path);
    if (
      unit === "regex-automata" &&
      name === "meta::Regex" &&
      registryFamily(path, "0.4.0")
    )
      return "type";
    if (
      unit === "serde" &&
      registryFamily(path, "1.0.0") &&
      /^(?:(?:de|ser)(?:::(?:Error|Visitor|SeqAccess|MapAccess|EnumAccess|VariantAccess|DeserializeSeed|SerializeSeq|SerializeMap|SerializeStruct|SerializeTuple|SerializeTupleStruct|SerializeTupleVariant|SerializeStructVariant|Impossible|Unexpected))?|Serializer|Deserializer)$/.test(
        name,
      )
    )
      return "type";
    if (
      unit === "serde_test" &&
      name === "Token" &&
      registryFamily(path, "1.0.0")
    )
      return "type";
    if (
      unit === "proc-macro2" &&
      /^(?:TokenStream|TokenTree|Span|Group|Ident|Punct|Literal|Delimiter|Spacing)$/.test(
        name,
      ) &&
      registryFamily(path, "1.0.0")
    )
      return "type";
    if (
      unit === "syn" &&
      (registryFamily(path, "1.0.0") || registryFamily(path, "2.0.0"))
    ) {
      if (name === "parse") return "multiple";
      if (
        /^(?:punctuated|spanned|Ident|Type|Path|Expr|Item|DeriveInput|Attribute|Field|Fields|Generics|Visibility|Result|Error)$/.test(
          name,
        )
      )
        return "type";
    }
    return;
  }
  if (
    unit === "proc_macro" &&
    [
      "TokenStream",
      "TokenTree",
      "Span",
      "Group",
      "Ident",
      "Punct",
      "Literal",
    ].includes(name)
  )
    return "type";
  if (!["std", "core", "alloc"].includes(unit)) return;
  if (
    parts.at(-1) &&
    preludeDerives.get(parts.at(-1)!) === parts[0] &&
    parts.length === 2
  )
    return "multiple";
  if (parts.length === 1 && standardBangExports.get(unit)?.has(name))
    return standardModules.get(unit)?.has(name) ? "multiple" : "bang";
  if (
    ["std", "core"].includes(unit) &&
    ["arch::asm", "arch::global_asm", "arch::naked_asm"].includes(name)
  )
    return "bang";
  if (name === "num::Wrapping") return "type-value";
  if (standardTypes.has(name) || standardModules.get(unit)?.has(name))
    return "type";
  if (standardValues.has(name) || variants.has(name)) return "value";
}

export function permitsNamespace(
  kind: ExportNamespace | undefined,
  namespace: string,
): boolean {
  if (!kind || kind === "multiple" || namespace === "any") return true;
  if (namespace === "type" || namespace === "importType")
    return kind === "type" || kind === "type-value" || kind === "type-derive";
  if (namespace === "value") return kind === "value" || kind === "type-value";
  if (namespace === "macro")
    return (
      kind === "bang" ||
      kind === "derive" ||
      kind === "type-derive" ||
      kind === "attribute"
    );
  return true;
}

const coreImportTypes = new Set(
  "any::Any borrow::Borrow borrow::BorrowMut cell::Cell cell::Ref cell::RefCell cell::RefMut cmp::Ordering error::Error ffi::CStr fmt::Write marker::PhantomPinned num::NonZero ops::Deref ops::DerefMut ops::Index ops::IndexMut ops::Range ops::RangeInclusive pin::Pin str::FromStr task::Context task::Poll task::Waker".split(
    " ",
  ),
);
const allocImportTypes = new Set(
  "borrow::Cow collections::BinaryHeap collections::LinkedList rc::Rc rc::Weak sync::Weak".split(
    " ",
  ),
);
const stdImportTypes = new Set(
  "ffi::OsStr ffi::OsString hash::BuildHasher io::BufRead io::BufReader io::BufWriter io::Cursor io::Seek net::IpAddr net::Ipv4Addr net::Ipv6Addr net::SocketAddr path::Component process::Command process::ExitCode process::ExitStatus sync::LazyLock sync::Once sync::OnceLock time::SystemTime".split(
    " ",
  ),
);

// For imports only, use the audited namespace of these exact registry
// releases. The emitted symbol is their public spelling through the facade.
const registryImportTypes = new Map([
  ["bytes@1.11.1", new Set(["Buf", "BufMut", "Bytes", "BytesMut"])],
  ["bytes@1.12.1", new Set(["Buf", "BufMut", "Bytes", "BytesMut"])],
  [
    "actix-service@2.0.3",
    new Set([
      "boxed",
      "IntoService",
      "IntoServiceFactory",
      "Service",
      "ServiceFactory",
    ]),
  ],
  [
    "ropey@1.6.1",
    new Set(["iter", "Rope", "RopeBuilder", "RopeSlice", "str_utils"]),
  ],
]);

export function importExportNamespace(
  path: LibraryPath,
): ExportNamespace | undefined {
  const known = exportNamespace(path);
  if (known) return known;
  const name = path.parts.join("::");
  const unit = path.unit.unit;
  if (path.unit.ecosystem === "rust-std") {
    if (
      ((unit === "std" || unit === "core") && coreImportTypes.has(name)) ||
      ((unit === "std" || unit === "alloc") && allocImportTypes.has(name)) ||
      (unit === "std" && stdImportTypes.has(name))
    )
      return "type";
  } else if (
    path.registry?.length &&
    path.registry.every(
      ({ version, macroRegistry }) =>
        version &&
        macroRegistry &&
        registryImportTypes.get(`${unit}@${version}`)?.has(name),
    )
  ) {
    return "type";
  }
}

export function librarySymbol(path: LibraryPath, flavor?: string): string {
  const name = path.parts.join("::");
  if (flavor === "bang") return `${name}!`;
  if (flavor === "derive") return `#[derive(${name})]`;
  if (flavor === "attribute") return `#[${name}]`;
  return name;
}

// This small list contains inherent constructors and language-library enum
// variants whose ownership the module can establish without dependency source.
const constructors = new Set([
  "boxed::Box::new",
  "collections::BTreeMap::new",
  "collections::BTreeSet::new",
  "collections::HashMap::new",
  "collections::HashSet::new",
  "collections::VecDeque::new",
  "collections::hash_map::HashMap::new",
  "collections::hash_set::HashSet::new",
  "path::Path::new",
  "path::PathBuf::new",
  "string::String::new",
  "vec::Vec::new",
]);
const variants = new Set([
  "option::Option::Some",
  "option::Option::None",
  "result::Result::Ok",
  "result::Result::Err",
]);
const traitMembers = new Set([
  "iter::Iterator::next",
  "convert::Into::into",
  "convert::From::from",
  "clone::Clone::clone",
  "default::Default::default",
]);

export function valuePathKind(
  path: LibraryPath,
): "export" | "variant" | "owner" | undefined {
  // Stable imports can name ordinary exports and enum variants. They cannot
  // import an inherent or trait method as a free value.
  if (path.parts.length === 1 || path.namedImport) return "export";
  const prefix = path.parts.slice(0, -1).join("::");
  const key = path.parts.join("::");
  if (path.unit.ecosystem === "cargo") return;
  if (standardModules.get(path.unit.unit)?.has(prefix)) return "export";
  if (variants.has(key)) return "variant";
  if (constructors.has(key) || traitMembers.has(key)) return "owner";
}

export function sameLibraryPath(a: LibraryPath, b: LibraryPath): boolean {
  return (
    a.unit.ecosystem === b.unit.ecosystem &&
    a.unit.unit === b.unit.unit &&
    a.unit.version === b.unit.version &&
    a.unit.versionSource === b.unit.versionSource &&
    a.parts.join("::") === b.parts.join("::") &&
    a.imported === b.imported &&
    a.namedImport === b.namedImport &&
    JSON.stringify(a.registry) === JSON.stringify(b.registry)
  );
}
