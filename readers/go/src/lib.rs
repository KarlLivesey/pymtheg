// SPDX-License-Identifier: MIT
//! Reads Go source files. `../build.mjs` builds it to one WebAssembly file;
//! `module` is what that file offers. For each file it gives what the file declares,
//! or says why it cannot be read.

pub mod facts;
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

/// Reads a file to the JSON text of its `ParseResult` (src/graph/types.ts).
pub fn read(source: &str, file_name: &str) -> String {
    let file = match parser::parse(source) {
        Ok(file) => file,
        Err(fault) => return Failure::new(source, &fault).to_json(),
    };
    let facts = facts::extract(&file, file_name);
    match facts.and_then(|facts| facts::write(&file, &facts, file_name)) {
        Ok(result) => result,
        Err(limit) => Failure::limit(source, &limit).to_json(),
    }
}
