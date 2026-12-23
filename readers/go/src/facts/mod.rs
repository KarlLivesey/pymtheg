// SPDX-License-Identifier: MIT
//! What a file declares, from its tree alone: a port of
//! src/graph/languages/go/extract*.ts, rule for rule. This file holds the
//! state of the walk and what every part shares.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::names::{Class, Name, Names};
use crate::parser::File;
use crate::tree::{Id, Role, Shape, Tree};
use model::{FILE, Facts, LocalType, Span, Symbol, SymbolData, SymbolId, Value, ValueId};
use scopes::Scopes;

mod constraints;
mod declarations;
mod describe;
pub mod json;
pub mod model;
mod scopes;
mod signatures;
mod terms;
mod text;
mod type_declarations;
mod types;
mod values;
mod walk;
mod write;

pub use write::write;

/// Descriptions and terms nested deeper than this are unknown.
const DEEPEST_VALUE: usize = 64;
/// Syntax nested deeper than this is not walked: the file fails.
const DEEPEST_WALK: usize = 500;

/// Why the facts of a valid file are not given.
pub enum Limit {
    /// The syntax at this place is nested too deep to walk.
    Depth(Span),
    /// They say more than `json::MOST`.
    Size,
}

/// A file's facts, unless they pass a limit.
pub fn extract(file: &File, file_name: &str) -> Result<Facts, Limit> {
    let mut extractor = Extractor {
        file,
        tree: &file.tree,
        names: &file.names,
        file_name,
        facts: Facts::default(),
        scopes: Scopes::new(file.names.count()),
        owner: FILE,
        identities: HashSet::new(),
        unnamed_counts: HashMap::new(),
        outer_owner: None,
        depth: 0,
        too_deep: None,
        terms: 0,
        too_large: false,
    };
    extractor.file();
    match extractor.too_deep {
        Some(place) => Err(Limit::Depth(place)),
        None if extractor.too_large => Err(Limit::Size),
        None => Ok(extractor.facts),
    }
}

struct Extractor<'a> {
    file: &'a File<'a>,
    tree: &'a Tree,
    names: &'a Names<'a>,
    /// The file's name, without its folder.
    file_name: &'a str,
    facts: Facts,
    scopes: Scopes,
    /// The declaration being walked: the one that uses the names found.
    owner: SymbolId,
    /// The identities given to types in functions and to unnamed structs.
    identities: HashSet<Rc<str>>,
    /// How many unnamed structs each owner has, those that embed something
    /// counted apart.
    unnamed_counts: HashMap<(bool, Rc<str>), usize>,
    /// Inside unnamed structs with named fields only: the owner around them,
    /// which an unnamed struct that embeds something is named after.
    outer_owner: Option<Rc<str>>,
    depth: usize,
    too_deep: Option<Span>,
    /// How much text the terms are together.
    terms: usize,
    too_large: bool,
}

/// Reading the tree: parentheses mean nothing, so every child is read
/// without them.
impl<'a> Extractor<'a> {
    fn shape(&self, node: Id) -> Shape {
        self.tree.shape(node)
    }

    fn without_parentheses(&self, node: Id) -> Id {
        without_parentheses(self.tree, node)
    }

    fn children(&self, node: Id) -> impl Iterator<Item = Id> + use<'a> {
        let tree = self.tree;
        let children = tree.children(node);
        children.map(move |child| without_parentheses(tree, child))
    }

    /// The entries of a list that may be missing.
    fn entries(&self, list: Option<Id>) -> Vec<Id> {
        list.map_or(Vec::new(), |list| self.children(list).collect())
    }

    fn first(&self, node: Id) -> Option<Id> {
        self.children(node).next()
    }

    fn part(&self, node: Id, role: Role) -> Option<Id> {
        let part = self.tree.child(node, role)?;
        Some(self.without_parentheses(part))
    }

    fn parts(&self, node: Id, role: Role) -> Vec<Id> {
        let children = self.tree.children(node);
        children
            .filter(|child| self.tree.node(*child).role == role)
            .map(|child| self.without_parentheses(child))
            .collect()
    }

    fn span(&self, node: Id) -> Span {
        self.tree.node(node).into()
    }

    fn text(&self, node: Id) -> &'a str {
        let Span { start, end } = self.span(node);
        &self.file.source[start..end]
    }

    /// The word a node is.
    fn word(&self, node: Id) -> Option<Name> {
        self.tree.node(node).name
    }

    /// The word an expression is, `nil` and the like among them.
    fn name(&self, node: Id) -> Option<Name> {
        self.word(node)
            .filter(|_| self.shape(node) == Shape::Identifier)
    }

    /// The word an expression is, without `nil`, `true`, `false` and `iota`.
    fn identifier(&self, node: Id) -> Option<Name> {
        self.name(node)
            .filter(|name| Names::class(*name) != Class::Value)
    }
}

fn without_parentheses(tree: &Tree, mut node: Id) -> Id {
    while matches!(
        tree.shape(node),
        Shape::ParenthesizedExpression | Shape::ParenthesizedType
    ) {
        match tree.children(node).next() {
            Some(inner) => node = inner,
            None => break,
        }
    }
    node
}

/// Recording what is found.
impl Extractor<'_> {
    fn value(&mut self, value: Value) -> ValueId {
        self.facts.values.push(value);
        ValueId(self.facts.values.len() as u32 - 1)
    }

    fn read_value(&self, value: ValueId) -> &Value {
        &self.facts.values[value.0 as usize]
    }

    fn symbol(
        &mut self,
        kind: &'static str,
        name: Rc<str>,
        identity: Rc<str>,
        span: Span,
        data: SymbolData,
    ) -> SymbolId {
        self.facts.symbols.push(Symbol {
            kind,
            name,
            identity,
            span,
            data,
        });
        SymbolId(self.facts.symbols.len() - 1)
    }

    /// Walks a part whose links belong to another declaration.
    fn within(&mut self, owner: SymbolId, walk: impl FnOnce(&mut Self)) {
        let outer = std::mem::replace(&mut self.owner, owner);
        walk(self);
        self.owner = outer;
    }

    // ---- what a name in scope stands for

    fn local_type(&self, name: Name) -> Option<&LocalType> {
        match self.read_value(self.scopes.find(name)?) {
            Value::LocalType(type_) => Some(type_),
            _ => None,
        }
    }
}
