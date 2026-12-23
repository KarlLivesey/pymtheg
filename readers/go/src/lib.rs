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
    match facts::extract(&file, file_name) {
        Ok(facts) => facts::write(&file, &facts, file_name),
        Err(place) => Failure::too_deep(source, place).to_json(),
    }
}
