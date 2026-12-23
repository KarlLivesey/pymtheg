// SPDX-License-Identifier: MIT
//! A Go file's tokens, one at a time, with the semicolons that line ends
//! stand for (spec, "Semicolons").
//!
//! It refuses the files Go's own scanner refuses, but for one kind: a wrong
//! line directive, as in `//line x.go:0`, stays a comment here. Refusing the
//! whole file would only lose its links.

use crate::letters::{is_digit, is_letter};
use crate::literal;
use crate::names::Names;
use crate::token::{Fault, Kind, Token};

pub struct Lexer<'a> {
    source: &'a str,
    at: usize,
    /// The last token was one a line's end turns into a semicolon.
    ends_statement: bool,
    /// The first character no Go file may hold, not even in a comment.
    forbidden: Option<usize>,
    pub names: Names<'a>,
}

/// A place to come back to, for a spelling that is read twice.
#[derive(Clone, Copy)]
pub struct Place {
    at: usize,
    ends_statement: bool,
}

/// Every operator and mark, by first character, and a longer one before
/// those it starts with.
const MARKS: [(&str, Kind); 47] = [
    ("!=", Kind::NotEqual),
    ("!", Kind::Not),
    ("%=", Kind::OperatorAssign),
    ("%", Kind::Percent),
    ("&^=", Kind::OperatorAssign),
    ("&&", Kind::LogicalAnd),
    ("&=", Kind::OperatorAssign),
    ("&^", Kind::AndNot),
    ("&", Kind::And),
    ("(", Kind::LeftParen),
    (")", Kind::RightParen),
    ("*=", Kind::OperatorAssign),
    ("*", Kind::Star),
    ("++", Kind::Increment),
    ("+=", Kind::OperatorAssign),
    ("+", Kind::Plus),
    (",", Kind::Comma),
    ("--", Kind::Decrement),
    ("-=", Kind::OperatorAssign),
    ("-", Kind::Minus),
    ("...", Kind::Ellipsis),
    (".", Kind::Dot),
    ("/=", Kind::OperatorAssign),
    ("/", Kind::Slash),
    (":=", Kind::Define),
    (":", Kind::Colon),
    ("<<=", Kind::OperatorAssign),
    ("<-", Kind::Arrow),
    ("<=", Kind::LessOrEqual),
    ("<<", Kind::ShiftLeft),
    ("<", Kind::Less),
    ("==", Kind::Equal),
    ("=", Kind::Assign),
    (">>=", Kind::OperatorAssign),
    (">=", Kind::GreaterOrEqual),
    (">>", Kind::ShiftRight),
    (">", Kind::Greater),
    ("[", Kind::LeftBracket),
    ("]", Kind::RightBracket),
    ("^=", Kind::OperatorAssign),
    ("^", Kind::Xor),
    ("{", Kind::LeftBrace),
    ("||", Kind::LogicalOr),
    ("|=", Kind::OperatorAssign),
    ("|", Kind::Or),
    ("}", Kind::RightBrace),
    ("~", Kind::Tilde),
];

/// Where in `MARKS` those with each first character begin; its length for a
/// character that begins none.
const FIRST_MARK: [u8; 256] = {
    let mut first = [MARKS.len() as u8; 256];
    let mut index = MARKS.len();
    while index > 0 {
        index -= 1;
        first[MARKS[index].0.as_bytes()[0] as usize] = index as u8;
    }
    first
};

impl<'a> Lexer<'a> {
    pub fn new(source: &'a str) -> Self {
        // A byte order mark may start a file and stand nowhere else.
        const MARK: char = '\u{feff}';
        let start = if source.starts_with(MARK) {
            MARK.len_utf8()
        } else {
            0
        };
        let first = |character: char| source[start..].find(character).map(|at| start + at);
        Lexer {
            source,
            at: start,
            ends_statement: false,
            forbidden: first('\0').into_iter().chain(first(MARK)).min(),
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
        if let Some(forbidden) = self.forbidden.filter(|at| *at < end) {
            let message = "a NUL or a byte order mark inside the file";
            return Err(Fault::new(forbidden, message));
        }
        self.at = end;
        self.ends_statement = kind.ends_statement();
        Ok(Token {
            kind,
            start,
            end,
            name,
        })
    }

    /// Where the token after `end`, the end of one already read, starts.
    pub fn token_after(&mut self, end: usize) -> usize {
        let place = self.place();
        self.return_to(Place {
            at: end,
            ends_statement: false,
        });
        // The blanks and comments there were read before, without a fault.
        let _ = self.skip_space();
        let start = self.at;
        self.return_to(place);
        start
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
                    if let Some(line_end) = inside[..length].find('\n')
                        && self.ends_statement
                    {
                        return Ok(Some(start + 2 + line_end));
                    }
                }
                None if self.ends_statement => return Ok(Some(self.at)),
                _ => return Ok(None),
            }
        }
    }

    /// The length of the identifier or keyword at `start`, 0 when there is
    /// none.
    fn word(&self, start: usize) -> usize {
        let rest = &self.source[start..];
        let ascii = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
        let length = rest.bytes().take_while(|byte| ascii(byte)).count();
        // Most words are all ASCII. The caller has seen to it that no digit
        // starts this one.
        if rest.as_bytes().get(length).is_none_or(u8::is_ascii) {
            return length;
        }
        let part = |(at, character): &(usize, char)| {
            is_letter(*character) || (*at > 0 && is_digit(*character))
        };
        rest.char_indices()
            .take_while(part)
            .map(|(_, character)| character.len_utf8())
            .sum()
    }

    fn mark(&self, start: usize) -> Result<(Kind, usize), Fault> {
        let rest = &self.source.as_bytes()[start..];
        MARKS[usize::from(FIRST_MARK[usize::from(rest[0])])..]
            .iter()
            .find(|(text, _)| rest.starts_with(text.as_bytes()))
            .map(|(text, kind)| (*kind, start + text.len()))
            .ok_or_else(|| Fault::new(start, "a character Go does not use here"))
    }
}
