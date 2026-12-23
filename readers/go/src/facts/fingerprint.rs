// SPDX-License-Identifier: MIT
//! Fingerprints of declarations that no change of layout or comment moves:
//! a hash of a symbol's tokens (src/graph/token-fingerprint.ts).

use super::model::Span;
use crate::parser::File;
use crate::sha256;

/// A file's tokens, each followed by a zero byte. Those of any stretch of
/// the file are then one slice, however many symbols hold them.
pub struct Tokens {
    text: Vec<u8>,
    /// Where each token starts in the file, and in `text`.
    starts: Vec<(usize, usize)>,
}

impl Tokens {
    pub fn new(file: &File) -> Self {
        let mut tokens = Tokens {
            text: Vec::with_capacity(file.source.len()),
            starts: Vec::with_capacity(file.tokens.len()),
        };
        for (start, end) in &file.tokens {
            let text = &file.source[*start..*end];
            match text.as_bytes()[0] {
                b'"' => tokens.add_string(*start, text),
                b'`' => {
                    let last = text.len() - 1;
                    tokens.add_pieces(*start, &[&text[..1], &text[1..last], &text[last..]]);
                }
                _ => tokens.add_pieces(*start, &[text]),
            }
        }
        tokens
    }

    fn add_pieces(&mut self, start: usize, pieces: &[&str]) {
        let mut at = start;
        for piece in pieces.iter().filter(|piece| !piece.is_empty()) {
            self.starts.push((at, self.text.len()));
            self.text.extend_from_slice(piece.as_bytes());
            self.text.push(0);
            at += piece.len();
        }
    }

    /// The quotes, each escape and the text between them count as tokens of
    /// their own, as they did in the tree the hashes were defined on.
    fn add_string(&mut self, start: usize, text: &str) {
        let last = text.len() - 1;
        let mut pieces = vec![&text[..1]];
        let mut rest = &text[1..last];
        while let Some(escape) = rest.find('\\') {
            let length = match rest.as_bytes()[escape + 1] {
                b'x' | b'0'..=b'7' => 4,
                b'u' => 6,
                b'U' => 10,
                _ => 2,
            };
            pieces.extend([&rest[..escape], &rest[escape..escape + length]]);
            rest = &rest[escape + length..];
        }
        pieces.extend([rest, &text[last..]]);
        self.add_pieces(start, &pieces);
    }

    /// The hashes of a declaration's tokens before its first `{` and from it
    /// on; the second is empty without one.
    pub fn fingerprint(&self, span: Span) -> [String; 2] {
        let first = self
            .starts
            .partition_point(|(start, _)| *start < span.start);
        let after = self.starts.partition_point(|(start, _)| *start < span.end);
        let place = |index: usize| {
            let start = self.starts.get(index);
            start.map_or(self.text.len(), |(_, start)| *start)
        };
        let brace = (first..after).find(|index| self.text[place(*index)..].starts_with(b"{\0"));
        let signature = &self.text[place(first)..place(brace.unwrap_or(after))];
        let body = brace.map(|brace| hash(&self.text[place(brace)..place(after)]));
        [hash(signature), body.unwrap_or_default()]
    }
}

fn hash(tokens: &[u8]) -> String {
    let mut digest = sha256::hex(tokens);
    digest.truncate(32);
    digest
}
