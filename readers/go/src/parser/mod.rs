// SPDX-License-Identifier: MIT
//! Go's grammar (spec, from "Types" to "Packages") over the lexer's tokens.
//! This file holds what every part shares; each part is a file beside it.
//!
//! The first fault ends the reading: from then on every token is the file's
//! end, so each loop below stops by itself and no part has to pass it on.

use crate::lexer::{Lexer, Place};
use crate::names::Names;
use crate::token::{Fault, Kind, Token};
use crate::tree::{Id, Role, Shape, Tree};

mod declarations;
mod expressions;
mod readings;
mod statements;
mod types;

/// Syntax nested deeper than this is refused rather than read until the
/// stack ends.
const DEEPEST: usize = 1500;

struct Parser<'a> {
    source: &'a str,
    lexer: Lexer<'a>,
    tree: Tree,
    token: Token,
    /// The end of the token before this one: where a node that is complete
    /// ends.
    end: usize,
    depth: usize,
    /// In the head of an `if`, `for` or `switch`, outside any bracket: a `{`
    /// after a name there opens the body, not a composite literal.
    in_head: bool,
    /// Where each `.(type)` is that no type switch has taken yet.
    guards: Vec<usize>,
    /// The written tokens passed so far.
    tokens: Vec<(usize, usize)>,
    fault: Option<Fault>,
}

/// A file that is valid Go.
pub struct File<'a> {
    pub source: &'a str,
    pub names: Names<'a>,
    pub tree: Tree,
    /// The whole file's node.
    pub root: Id,
    /// Where each token starts and ends that the source writes.
    pub tokens: Vec<(usize, usize)>,
}

/// Reads a whole file, or finds its first fault.
pub fn parse(source: &str) -> Result<File<'_>, Fault> {
    let mut parser = Parser::new(source);
    let root = parser.file();
    match parser.fault {
        Some(fault) => Err(fault),
        None => Ok(File {
            source,
            names: parser.lexer.names,
            tree: parser.tree,
            root,
            tokens: parser.tokens,
        }),
    }
}

/// Where a spelling that may have to be read again starts.
struct Attempt {
    place: Place,
    token: Token,
    end: usize,
    depth: usize,
    nodes: usize,
    guards: usize,
    tokens: usize,
}

impl<'a> Parser<'a> {
    fn new(source: &'a str) -> Self {
        let mut parser = Parser {
            source,
            lexer: Lexer::new(source),
            tree: Tree::default(),
            token: Token {
                kind: Kind::EndOfFile,
                start: 0,
                end: 0,
                name: None,
            },
            end: 0,
            depth: 0,
            in_head: false,
            guards: Vec::new(),
            tokens: Vec::new(),
            fault: None,
        };
        parser.advance();
        parser
    }

    // ---- tokens

    fn at(&self, kind: Kind) -> bool {
        self.token.kind == kind
    }

    fn advance(&mut self) {
        self.end = self.token.end;
        if self.fault.is_some() {
            return;
        }
        if self.token.written() {
            self.tokens.push((self.token.start, self.token.end));
        }
        match self.lexer.advance() {
            Ok(token) => self.token = token,
            Err(fault) => self.fail(fault),
        }
    }

    /// Passes a token of this kind; false, and nothing passed, at another.
    fn pass(&mut self, kind: Kind) -> bool {
        let found = self.at(kind);
        if found {
            self.advance();
        }
        found
    }

    fn expect(&mut self, kind: Kind) {
        if self.pass(kind) {
            return;
        }
        let closer = |kind| match kind {
            Kind::RightParen => Some(")"),
            Kind::RightBracket => Some("]"),
            Kind::RightBrace => Some("}"),
            _ => None,
        };
        // Something else begins or ends here: what was open was never closed.
        let found = self.token.kind;
        let ended = matches!(found, Kind::EndOfFile | Kind::LeftBrace) || closer(found).is_some();
        match closer(kind).filter(|_| ended) {
            Some(mark) => {
                let message = format!("missing `{mark}`");
                self.fail(Fault::new(self.token.start, message));
            }
            None => self.unexpected(),
        }
    }

    /// Between two items of a list in brackets that ends with `close`.
    fn separate(&mut self, close: Kind) {
        if !self.at(close) {
            self.expect(Kind::Semicolon);
        }
    }

    // ---- faults

    fn fail(&mut self, fault: Fault) {
        self.fault.get_or_insert(fault);
        self.token.kind = Kind::EndOfFile;
    }

    fn fail_at(&mut self, at: usize, message: &str) {
        self.fail(Fault::new(at, message));
    }

    fn unexpected(&mut self) {
        let Token {
            kind, start, end, ..
        } = self.token;
        let message = if kind == Kind::Semicolon && !self.token.written() {
            "unexpected end of line".to_owned()
        } else if kind == Kind::EndOfFile {
            "unexpected end of file".to_owned()
        } else {
            format!("unexpected `{}`", shown(&self.source[start..end]))
        };
        self.fail(Fault::new(start, message));
    }

    /// Reads one level further down, unless that is too deep.
    fn deeper<T>(&mut self, read: impl FnOnce(&mut Self) -> Option<T>) -> Option<T> {
        if self.depth == DEEPEST {
            let message = format!("nesting deeper than {DEEPEST} levels");
            self.fail(Fault::new(self.token.start, message));
            return None;
        }
        self.depth += 1;
        let read = read(self);
        self.depth -= 1;
        read
    }

    // ---- reading a spelling twice

    fn attempt(&self) -> Attempt {
        Attempt {
            place: self.lexer.place(),
            token: self.token,
            end: self.end,
            depth: self.depth,
            nodes: self.tree.len(),
            guards: self.guards.len(),
            tokens: self.tokens.len(),
        }
    }

    /// Goes back to where the attempt began, as if nothing had been read.
    fn undo(&mut self, attempt: Attempt) {
        self.lexer.return_to(attempt.place);
        self.token = attempt.token;
        self.end = attempt.end;
        self.depth = attempt.depth;
        self.tree.forget(attempt.nodes);
        self.guards.truncate(attempt.guards);
        self.tokens.truncate(attempt.tokens);
        self.fault = None;
    }

    // ---- nodes

    /// A node that starts at the current token.
    fn open(&mut self, shape: Shape) -> Id {
        self.tree.open(shape, self.token.start)
    }

    /// A node that starts where `first`, which will be part of it, does.
    fn open_at(&mut self, shape: Shape, first: Id) -> Id {
        let start = self.tree.node(first).start;
        self.tree.open(shape, start)
    }

    /// The node is complete: it ends with the last token passed.
    fn close(&mut self, node: Id) -> Id {
        self.tree.node_mut(node).end = self.end;
        node
    }

    /// Adds a child that was read; none was when the file has a fault.
    fn add(&mut self, parent: Id, role: Role, child: Option<Id>) {
        if let Some(child) = child {
            self.tree.add(parent, role, child);
        }
    }

    /// The identifier here, as a node of this shape.
    fn name(&mut self, shape: Shape) -> Option<Id> {
        if !self.at(Kind::Identifier) {
            self.unexpected();
            return None;
        }
        let node = self.open(shape);
        self.tree.node_mut(node).name = self.token.name;
        self.advance();
        Some(self.close(node))
    }
}

/// A token as a message shows it: on one line, and not all of a long one.
fn shown(token: &str) -> String {
    const LONGEST: usize = 40;
    let line = token.lines().next().unwrap_or_default();
    match line.char_indices().nth(LONGEST) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_owned(),
    }
}
