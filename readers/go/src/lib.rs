// SPDX-License-Identifier: MIT
//! Reads Go source files. `../build.mjs` builds it to one WebAssembly file;
//! `module` is what that file offers. For each file it gives what the file declares
//! and uses, or says why it cannot be read.

pub mod facts;
pub mod failure;
pub mod letters;
pub mod lexer;
pub mod literal;
#[cfg(target_arch = "wasm32")]
mod module;
pub mod names;
pub mod parser;
pub mod sha256;
pub mod token;
pub mod tree;

use facts::Extent;
use failure::Failure;

/// Reads a file to the JSON text of its `ParseResult` (src/graph/types.ts).
pub fn read(source: &str, file_name: &str, extent: Extent) -> String {
    let file = match parser::parse(source) {
        Ok(file) => file,
        Err(fault) => return Failure::new(source, &fault).to_json(),
    };
    let facts = facts::extract(&file, file_name, extent);
    match facts.and_then(|facts| facts::write(&file, &facts, file_name, extent)) {
        Ok(result) => result,
        Err(limit) => Failure::limit(source, &limit).to_json(),
    }
}
