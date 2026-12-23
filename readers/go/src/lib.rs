// SPDX-License-Identifier: MIT
//! Reads Go source files. `../build.mjs` builds it to one WebAssembly file;
//! `module` is what that file offers. So far it reads a file's tokens and
//! says why a file that has a wrong one cannot be read.

pub mod failure;
pub mod letters;
pub mod lexer;
pub mod literal;
#[cfg(target_arch = "wasm32")]
mod module;
pub mod names;
pub mod token;

use failure::Failure;
use lexer::Lexer;
use token::Kind;

/// Why a file cannot be read, if it cannot.
pub fn failure(source: &str) -> Option<Failure> {
    let mut lexer = Lexer::new(source);
    loop {
        match lexer.advance() {
            Err(fault) => return Some(Failure::new(source, &fault)),
            Ok(token) if token.kind == Kind::EndOfFile => return None,
            Ok(_) => {}
        }
    }
}
