// SPDX-License-Identifier: MIT
/** The Rust standard library tables: preludes, modules and known exports. */
import type { Edition } from "./cargo.js";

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
export const standardBangExports = new Map([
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
export const preludeDerives = new Map([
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
export const standardModules = new Map([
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

// Public declaration paths whose import namespace is known. A capital letter
// does not distinguish a type, a tuple constructor and a derive macro.
export const standardTypes = new Set([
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
export const standardValues = new Set(
  "env::var fs::read fs::write mem::drop mem::replace mem::size_of mem::swap mem::take thread::sleep thread::spawn ops::Bound::Unbounded".split(
    " ",
  ),
);

export const coreImportTypes = new Set(
  "any::Any borrow::Borrow borrow::BorrowMut cell::Cell cell::Ref cell::RefCell cell::RefMut cmp::Ordering error::Error ffi::CStr fmt::Write marker::PhantomPinned num::NonZero ops::Deref ops::DerefMut ops::Index ops::IndexMut ops::Range ops::RangeInclusive pin::Pin str::FromStr task::Context task::Poll task::Waker".split(
    " ",
  ),
);
export const allocImportTypes = new Set(
  "borrow::Cow collections::BinaryHeap collections::LinkedList rc::Rc rc::Weak sync::Weak".split(
    " ",
  ),
);
export const stdImportTypes = new Set(
  "ffi::OsStr ffi::OsString hash::BuildHasher io::BufRead io::BufReader io::BufWriter io::Cursor io::Seek net::IpAddr net::Ipv4Addr net::Ipv6Addr net::SocketAddr path::Component process::Command process::ExitCode process::ExitStatus sync::LazyLock sync::Once sync::OnceLock time::SystemTime".split(
    " ",
  ),
);

// This small list contains inherent constructors and language-library enum
// variants whose ownership the module can establish without dependency source.
export const constructors = new Set([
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
export const variants = new Set([
  "option::Option::Some",
  "option::Option::None",
  "result::Result::Ok",
  "result::Result::Err",
]);
export const traitMembers = new Set([
  "iter::Iterator::next",
  "convert::Into::into",
  "convert::From::from",
  "clone::Clone::clone",
  "default::Default::default",
]);
