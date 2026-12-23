// SPDX-License-Identifier: MIT
//! Reads Go source files. `../build.mjs` builds it to one WebAssembly file;
//! `module` is what that file offers. So far it reads a file's syntax and
//! says why a file that is not valid Go cannot be read.

pub mod failure;
pub mod letters;
pub mod lexer;
pub mod literal;
#[cfg(target_arch = "wasm32")]
mod module;
pub mod names;
pub mod parser;
pub mod token;
pub mod tree;

use failure::Failure;

/// Why a file cannot be read, if it cannot.
pub fn failure(source: &str) -> Option<Failure> {
    let fault = parser::parse(source).err()?;
    Some(Failure::new(source, &fault))
}
