// SPDX-License-Identifier: MIT
// C-90 adversarial sources, kept verbatim for the production replay.
export const manifest = (edition = "2021") =>
  `[package]\nname = "testcase"\nedition = "${edition}"\n[lib]\npath = "lib.rs"\n`;
const check =
  "pub fn check() { assert_eq!(target(), 1); target(); }\nfn target() -> i32 { 1 }";
const cycle = (reverse = false) => {
  const indices = reverse ? [4, 3, 2, 1, 0] : [0, 1, 2, 3, 4];
  return indices
    .map(
      (i) =>
        `mod a${i} { pub use super::*; pub fn f${i}() {} } pub use a${i}::*;`,
    )
    .join("\n");
};
const payload =
  "#[macro_export] macro_rules! payload { ($($t:tt)*) => {{ 0 }} }";
const crossCrate = {
  "Cargo.toml": manifest() + '[dependencies]\nprovider = {path = "provider"}\n',
  "provider/Cargo.toml": manifest().replace("testcase", "provider"),
  "provider/lib.rs": payload,
};
export const cases = {
  cyclicAbsence: { "lib.rs": cycle() + "\n" + check },
  reverseGlobs: { "lib.rs": cycle(true) + "\n" + check },
  explicitAlias: {
    "lib.rs": `use crate::payload as assert_eq; ${payload}\n${check}`,
  },
  shadowedAliases: {
    "lib.rs": `${payload}
mod reexports { pub use crate::payload as r#assert_eq; }
use reexports::*;
pub fn inner() {
  use std::assert_eq;
  assert_eq!(1, 1);
}
${check}`,
  },
  possibleAliasOnly: {
    "lib.rs": `mod unresolved { pub use crate::missing as assert_eq; }
use unresolved::*;
${check}`,
  },
  guardedAlias: {
    "lib.rs": `${payload}
#[cfg(feature = "selected")] use crate::payload as assert_eq;
#[cfg(not(feature = "selected"))] use std::assert_eq;
${check}`,
  },
  crossCrateGlob: {
    ...crossCrate,
    "lib.rs": `mod exports { pub use provider::payload as assert_eq; }
use exports::*;
${check}`,
  },
  macroUse: {
    ...crossCrate,
    "provider/lib.rs": payload.replace("payload", "assert_eq"),
    "lib.rs": `#[macro_use(assert_eq)] extern crate provider;
${check}`,
  },
  exportedOnly: {
    ...crossCrate,
    "provider/lib.rs": payload.replace("payload", "assert_eq"),
    "lib.rs": `use provider::*; ${check}`,
  },
  textual: {
    "lib.rs": `mod before { pub fn f() { assert_eq!(1, 1); } }
#[macro_use] mod m { macro_rules! assert_eq { ($($t:tt)*) => { 0 } } }
mod after;
${check}`,
    "after.rs": "pub fn f() { assert_eq!(1, 1); }",
  },
  textualAlias2015: {
    "Cargo.toml": manifest("2015"),
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  textualAliasUnknownEdition: {
    "Cargo.toml": manifest().replace(
      'edition = "2021"',
      "edition.workspace = true",
    ),
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  textualAliasModern: {
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  semanticExport: {
    "Cargo.toml": manifest() + "proc-macro = true\n",
    "lib.rs": `#[proc_macro_derive(assert_eq)]
pub fn implementation(x: proc_macro::TokenStream) -> proc_macro::TokenStream { x }
${check}`,
  },
  unverifiedExport: {
    "Cargo.toml": manifest() + "proc-macro = true\n",
    "lib.rs": `#[cfg_attr(feature = "derive", proc_macro_derive(assert_eq))]
pub fn implementation(x: proc_macro::TokenStream) -> proc_macro::TokenStream { x }
${check}`,
  },
  failedInput: {
    "lib.rs": `#[macro_use] mod broken;
use broken::*;
${check}`,
    "broken.rs": "unparseable ### ///",
  },
  placementGuards: {
    "lib.rs": `#[cfg_attr(feature = "fast", path = "fast.rs")]
#[cfg_attr(not(feature = "fast"), path = "slow.rs")]
mod selected;
pub use selected::*;
${payload}
${check}`,
    "fast.rs": "pub use crate::payload as assert_eq;",
    "slow.rs": "pub fn assert_eq() {}",
  },
  noStd: {
    "lib.rs": `#![no_std]
pub fn f() { vec![1]; assert_eq!(1, 1); }`,
  },
  noPrelude: {
    "lib.rs": `#![no_implicit_prelude]
${check}`,
  },
  qualifiedShadow: {
    "lib.rs":
      "mod std {} pub fn f() { std::assert_eq!(1, 1); core::assert_eq!(1, 1); }",
  },
  generatedRebind: {
    "lib.rs": `${payload}
macro_rules! outer {
  () => {{ use crate::payload as assert_eq; assert_eq!(1, 1); }}
}
outer!();
${check}`,
  },
  generatedWildcard: {
    "lib.rs": `
mod other { pub fn target() -> i32 { 2 } }
macro_rules! outer {
  () => {{ use crate::other::*; assert_eq!(target(), 1); }}
}
outer!();
${check}`,
  },
};
