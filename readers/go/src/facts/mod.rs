// SPDX-License-Identifier: MIT
//! What a file declares and uses, from its tree alone: a port of
//! src/graph/languages/go/extract*.ts, rule for rule. This file holds the
//! state of the walk and what every part shares.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::names::{Class, Name, Names};
use crate::parser::File;
use crate::tree::{Id, Role, Shape, Tree};
use model::{
    Expression, FILE, Facts, Link, LinkData, LocalType, Qualifier, Span, Symbol, SymbolData,
    SymbolId, Target, Value, ValueId, VariableId,
};
use scopes::Scopes;

mod bodies;
mod constraints;
mod declarations;
mod describe;
mod fingerprint;
pub mod json;
mod locals;
pub mod model;
mod note;
mod scopes;
mod signatures;
mod surface;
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

/// How much of a file is wanted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extent {
    Whole,
    /// A dependency's declarations: no bodies, notes or fingerprints.
    Declarations,
}

/// Why the facts of a valid file are not given.
pub enum Limit {
    /// The syntax at this place is nested too deep to walk.
    Depth(Span),
    /// They say more than `json::most_for` the file.
    Size,
}

/// A file's facts, unless they pass a limit.
pub fn extract(file: &File, file_name: &str, extent: Extent) -> Result<Facts, Limit> {
    let mut extractor = Extractor {
        file,
        tree: &file.tree,
        names: &file.names,
        file_name,
        extent,
        facts: Facts::default(),
        scopes: Scopes::new(file.names.count()),
        owner: FILE,
        local_calls: Vec::new(),
        returns: None,
        identities: HashSet::new(),
        unnamed_counts: HashMap::new(),
        outer_owner: None,
        depth: 0,
        too_deep: None,
        most: json::most_for(file.source.len()),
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
    extent: Extent,
    facts: Facts,
    scopes: Scopes,
    /// The declaration being walked: the source of the links found.
    owner: SymbolId,
    /// Calls of a local variable, by link: what they call is settled at the
    /// file's end.
    local_calls: Vec<(usize, VariableId)>,
    /// What each `return` of the function being walked gives. None inside a
    /// function literal, whose results are not the function's.
    returns: Option<Vec<Vec<Returned>>>,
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
    /// How much may be said of the file.
    most: usize,
    /// How much text the terms are together.
    terms: usize,
    too_large: bool,
}

/// What a `return` gives in one place.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Returned {
    Literal,
    Nil,
    Variable(VariableId),
    Other,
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

    fn is_word(&self, node: Id, word: &str) -> bool {
        self.word(node)
            .is_some_and(|name| self.names.text(name) == word)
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

    /// A link from the declaration being walked, named as the source writes
    /// what it leads to.
    fn link(&mut self, kind: &'static str, node: Id, data: LinkData) {
        let target = match (self.word(node), &data) {
            (Some(name), _) => Target::Name(name),
            (None, LinkData::Type(type_)) if self.shape(node) == Shape::QualifiedType => {
                match type_.qualifier {
                    Qualifier::Package(package) if kind == "references" => {
                        Target::OfPackage(package, type_.name)
                    }
                    _ => Target::Written(self.span(node)),
                }
            }
            _ => Target::Written(self.span(node)),
        };
        self.facts.links.push(Link {
            source: self.owner,
            kind,
            target,
            span: self.span(node),
            data,
        });
    }

    fn link_value(&mut self, kind: &'static str, node: Id, value: ValueId) {
        let expression = Expression {
            value,
            builtin_name: false,
            parameter: None,
            literal: None,
        };
        self.link(kind, node, LinkData::Expression(expression));
    }

    fn contains(&mut self, parent: SymbolId, child: SymbolId) {
        self.facts.links.push(Link {
            source: parent,
            kind: "contains",
            target: Target::Symbol(child),
            span: self.facts.symbols[child.0].span,
            data: LinkData::Child(child),
        });
    }

    /// Walks a part whose links belong to another declaration.
    fn within(&mut self, owner: SymbolId, walk: impl FnOnce(&mut Self)) {
        let outer = std::mem::replace(&mut self.owner, owner);
        walk(self);
        self.owner = outer;
    }

    fn scoped(&mut self, walk: impl FnOnce(&mut Self)) {
        self.scopes.open();
        walk(self);
        self.scopes.close();
    }

    // ---- what a name in scope stands for

    fn local_type(&self, name: Name) -> Option<&LocalType> {
        match self.read_value(self.scopes.find(name)?) {
            Value::LocalType(type_) => Some(type_),
            _ => None,
        }
    }

    fn variable(&self, value: Option<ValueId>) -> Option<VariableId> {
        match self.read_value(value?) {
            Value::Variable(variable) => Some(*variable),
            _ => None,
        }
    }

    /// Records a write to a local variable; without a value when that
    /// cannot be known.
    fn write(&mut self, variable: VariableId, written: Option<model::Write>) {
        let variable = &mut self.facts.variables[variable.0 as usize];
        match written {
            Some(write) => variable.writes.push(write),
            None => variable.written_unseen = true,
        }
    }
}
