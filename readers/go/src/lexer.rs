// SPDX-License-Identifier: MIT
//! A Go file's tokens, one at a time, with the semicolons that line ends
//! stand for (spec, "Semicolons").

use crate::literal;
use crate::names::Names;
use crate::token::{Fault, Kind, Token};

pub struct Lexer<'a> {
    source: &'a str,
    at: usize,
    /// The last token was one a line's end turns into a semicolon.
    ends_statement: bool,
    pub names: Names<'a>,
}

/// A place to come back to, for a spelling that is read twice.
#[derive(Clone, Copy)]
pub struct Place {
    at: usize,
    ends_statement: bool,
}

/// Every operator and mark, a longer one before those it starts with.
const MARKS: [(&str, Kind); 47] = [
    ("<<=", Kind::OperatorAssign),
    (">>=", Kind::OperatorAssign),
    ("&^=", Kind::OperatorAssign),
    ("...", Kind::Ellipsis),
    ("&&", Kind::LogicalAnd),
    ("||", Kind::LogicalOr),
    ("<-", Kind::Arrow),
    ("++", Kind::Increment),
    ("--", Kind::Decrement),
    ("==", Kind::Equal),
    ("!=", Kind::NotEqual),
    ("<=", Kind::LessOrEqual),
    (">=", Kind::GreaterOrEqual),
    (":=", Kind::Define),
    ("+=", Kind::OperatorAssign),
    ("-=", Kind::OperatorAssign),
    ("*=", Kind::OperatorAssign),
    ("/=", Kind::OperatorAssign),
    ("%=", Kind::OperatorAssign),
    ("&=", Kind::OperatorAssign),
    ("|=", Kind::OperatorAssign),
    ("^=", Kind::OperatorAssign),
    ("<<", Kind::ShiftLeft),
    (">>", Kind::ShiftRight),
    ("&^", Kind::AndNot),
    ("+", Kind::Plus),
    ("-", Kind::Minus),
    ("*", Kind::Star),
    ("/", Kind::Slash),
    ("%", Kind::Percent),
    ("&", Kind::And),
    ("|", Kind::Or),
    ("^", Kind::Xor),
    ("<", Kind::Less),
    (">", Kind::Greater),
    ("=", Kind::Assign),
    ("!", Kind::Not),
    ("~", Kind::Tilde),
    (".", Kind::Dot),
    (":", Kind::Colon),
    ("(", Kind::LeftParen),
    (")", Kind::RightParen),
    ("[", Kind::LeftBracket),
    ("]", Kind::RightBracket),
    ("{", Kind::LeftBrace),
    ("}", Kind::RightBrace),
    (",", Kind::Comma),
];

impl<'a> Lexer<'a> {
    pub fn new(source: &'a str) -> Self {
        Lexer {
            source,
            // A byte order mark may start a file and stand nowhere else.
            at: if source.starts_with('\u{feff}') { 3 } else { 0 },
            ends_statement: false,
            names: Names::new(source),
        }
    }

    pub fn place(&self) -> Place {
        Place {
            at: self.at,
            ends_statement: self.ends_statement,
        }
    }

    pub fn return_to(&mut self, place: Place) {
        self.at = place.at;
        self.ends_statement = place.ends_statement;
    }

    /// The next token, and then the file's end for ever.
    pub fn advance(&mut self) -> Result<Token, Fault> {
        if let Some(line_end) = self.skip_space()? {
            self.ends_statement = false;
            return Ok(Token {
                kind: Kind::Semicolon,
                start: line_end,
                end: line_end,
                name: None,
            });
        }
        let start = self.at;
        let mut name = None;
        let (kind, end) = match self.byte(start) {
            None => (Kind::EndOfFile, start),
            Some(b'"') => (Kind::String, literal::string(self.source, start)?),
            Some(b'`') => (Kind::RawString, literal::raw_string(self.source, start)?),
            Some(b'\'') => (Kind::Rune, literal::rune(self.source, start)?),
            Some(b';') => (Kind::Semicolon, start + 1),
            Some(b'0'..=b'9') => literal::number(self.source, start)?,
            Some(b'.')
                if self
                    .byte(start + 1)
                    .is_some_and(|next| next.is_ascii_digit()) =>
            {
                literal::number(self.source, start)?
            }
            Some(_) => match self.word(start) {
                0 => self.mark(start)?,
                length => {
                    let word = self.names.at(start, start + length);
                    name = Some(word);
                    let kind = Names::keyword(word).unwrap_or(Kind::Identifier);
                    (kind, start + length)
                }
            },
        };
        self.at = end;
        self.ends_statement = kind.ends_statement();
        Ok(Token {
            kind,
            start,
            end,
            name,
        })
    }

    fn byte(&self, at: usize) -> Option<u8> {
        self.source.as_bytes().get(at).copied()
    }

    /// Skips blanks and comments. The place of the line's end (or the file's)
    /// that stands for a semicolon, when it meets one.
    fn skip_space(&mut self) -> Result<Option<usize>, Fault> {
        loop {
            match self.byte(self.at) {
                Some(b' ' | b'\t' | b'\r') => self.at += 1,
                Some(b'\n') => {
                    self.at += 1;
                    if self.ends_statement {
                        return Ok(Some(self.at - 1));
                    }
                }
                Some(b'/') if self.byte(self.at + 1) == Some(b'/') => {
                    let rest = &self.source[self.at..];
                    self.at += rest.find('\n').unwrap_or(rest.len());
                }
                Some(b'/') if self.byte(self.at + 1) == Some(b'*') => {
                    let start = self.at;
                    let inside = &self.source[start + 2..];
                    let length = inside
                        .find("*/")
                        .ok_or_else(|| Fault::new(start, "comment not terminated"))?;
                    self.at = start + 2 + length + 2;
                    // A comment over several lines acts like a line's end.
                    if self.ends_statement && inside[..length].contains('\n') {
                        return Ok(Some(start));
                    }
                }
                None if self.ends_statement => return Ok(Some(self.at)),
                _ => return Ok(None),
            }
        }
    }

    /// The length of the identifier or keyword at `start`, 0 when there is
    /// none. Outside ASCII this takes Unicode's alphabetic characters, a few
    /// more than Go's letters (the standard library has no table of those).
    fn word(&self, start: usize) -> usize {
        let part = |(at, character): &(usize, char)| {
            *character == '_' || character.is_alphabetic() || (*at > 0 && character.is_numeric())
        };
        self.source[start..]
            .char_indices()
            .take_while(part)
            .map(|(_, character)| character.len_utf8())
            .sum()
    }

    fn mark(&self, start: usize) -> Result<(Kind, usize), Fault> {
        let rest = &self.source[start..];
        MARKS
            .iter()
            .find(|(text, _)| rest.starts_with(text))
            .map(|(text, kind)| (*kind, start + text.len()))
            .ok_or_else(|| Fault::new(start, "a character Go does not use here"))
    }
}
