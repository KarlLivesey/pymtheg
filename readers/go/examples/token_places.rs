// SPDX-License-Identifier: MIT
//! For ../compare.mjs: reads paths, one a line, and prints for each file a
//! hash of where its tokens start, or `-` when the lexer refuses it. The
//! hash is the one ../compare/main.go makes.

use go_reader::lexer::Lexer;
use go_reader::token::Kind;

fn main() {
    for path in std::io::stdin().lines().map_while(Result::ok) {
        let places = std::fs::read_to_string(path)
            .ok()
            .as_deref()
            .and_then(places);
        println!("{}", places.map_or("-".to_owned(), |hash| hash.to_string()));
    }
}

fn places(source: &str) -> Option<u64> {
    let mut lexer = Lexer::new(source);
    let mut hash = 0u64;
    loop {
        let token = lexer.advance().ok()?;
        if token.kind == Kind::EndOfFile {
            return Some(hash);
        }
        hash = hash
            .wrapping_mul(1_000_003)
            .wrapping_add(token.start as u64 + 1);
    }
}
