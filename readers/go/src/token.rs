// SPDX-License-Identifier: MIT
//! What the lexer hands the parser: Go's tokens (spec, "Tokens").

use crate::names::Name;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    EndOfFile,
    /// A `;`, written or put in at a line's end (`Token::written`).
    Semicolon,
    Identifier,
    Integer,
    Float,
    Imaginary,
    Rune,
    String,
    RawString,

    LeftParen,
    RightParen,
    LeftBracket,
    RightBracket,
    LeftBrace,
    RightBrace,
    Comma,
    Dot,
    Ellipsis,
    Colon,
    Define,
    Assign,
    /// `+=` and the others that combine an operator with `=`.
    OperatorAssign,
    Increment,
    Decrement,
    Arrow,
    Not,
    Tilde,

    Star,
    Slash,
    Percent,
    ShiftLeft,
    ShiftRight,
    And,
    AndNot,
    Plus,
    Minus,
    Or,
    Xor,
    Equal,
    NotEqual,
    Less,
    LessOrEqual,
    Greater,
    GreaterOrEqual,
    LogicalAnd,
    LogicalOr,

    Break,
    Case,
    Chan,
    Const,
    Continue,
    Default,
    Defer,
    Else,
    Fallthrough,
    For,
    Func,
    Go,
    Goto,
    If,
    Import,
    Interface,
    Map,
    Package,
    Range,
    Return,
    Select,
    Struct,
    Switch,
    Type,
    Var,
}

impl Kind {
    /// Whether a line that ends after this token ends a statement (spec,
    /// "Semicolons").
    pub fn ends_statement(self) -> bool {
        matches!(
            self,
            Kind::Identifier
                | Kind::Integer
                | Kind::Float
                | Kind::Imaginary
                | Kind::Rune
                | Kind::String
                | Kind::RawString
                | Kind::Break
                | Kind::Continue
                | Kind::Fallthrough
                | Kind::Return
                | Kind::Increment
                | Kind::Decrement
                | Kind::RightParen
                | Kind::RightBracket
                | Kind::RightBrace
        )
    }
}

/// A token and its place in the file, in bytes.
#[derive(Clone, Copy, Debug)]
pub struct Token {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
    /// An identifier's or a keyword's name.
    pub name: Option<Name>,
}

impl Token {
    /// Whether the source writes this token: a semicolon put in at a line's
    /// end takes no room.
    pub fn written(&self) -> bool {
        self.start < self.end
    }
}

/// Why a file is not valid Go, and where (in bytes).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fault {
    pub at: usize,
    pub message: String,
}

impl Fault {
    pub fn new(at: usize, message: impl Into<String>) -> Self {
        Fault {
            at,
            message: message.into(),
        }
    }
}
