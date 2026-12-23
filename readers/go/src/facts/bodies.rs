// SPDX-License-Identifier: MIT
//! Function bodies: which results are always function literals of the
//! function's own, and whether there is anything in a body at all.

use super::locals::LocalCallee;
use super::model::{Body, Span, SymbolData, SymbolId};
use super::{Extent, Extractor, Returned};
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    /// A function's body, unless only declarations are wanted.
    pub(super) fn wanted_body(&self, node: Id) -> Option<Id> {
        self.part(node, Role::Body)
            .filter(|_| self.extent == Extent::Whole)
    }

    /// Walks a function's body and records which of its results are always
    /// function literals of its own.
    pub(super) fn walk_body(&mut self, function: SymbolId, node: Id) {
        let Some(body) = self.wanted_body(node) else {
            return;
        };
        self.returns = Some(Vec::new());
        self.walk_children(body);
        let returns = self.returns.take().unwrap_or_default();
        let mut closures = self.returned_closures(&returns);
        // A named result can be assigned after `return` gave it a value, in
        // a deferred call.
        let list = self.part(node, Role::Result);
        let list = list.filter(|list| self.shape(*list) == Shape::ParameterList);
        let entries = list.into_iter().flat_map(|list| self.children(list));
        let names: Vec<Id> = entries
            .flat_map(|entry| self.parts(entry, Role::Name))
            .collect();
        closures.retain(|index| {
            let name = names.get(*index).and_then(|name| self.word(*name));
            let value = name.and_then(|name| self.scopes.find(name));
            self.variable(value)
                .is_none_or(|variable| !self.is_written(variable))
        });
        if let SymbolData::Function(data) = &mut self.facts.symbols[function.0].data {
            data.closures = closures;
        }
    }

    pub(super) fn returned_values(&self, node: Id) -> Vec<Returned> {
        let list = self.first(node);
        let values = list.into_iter().flat_map(|list| self.children(list));
        values
            .map(|value| {
                if self.shape(value) == Shape::FunctionLiteral {
                    return Returned::Literal;
                }
                let declared = self.name(value).and_then(|name| self.scopes.find(name));
                if self.is_word(value, "nil") && declared.is_none() {
                    return Returned::Nil;
                }
                let variable = self.variable(declared);
                let variable = variable.filter(|_| self.identifier(value).is_some());
                variable.map_or(Returned::Other, Returned::Variable)
            })
            .collect()
    }

    /// The results at which every `return` gives a function literal or
    /// `nil`, and one at least a literal: calling such a result runs code
    /// written in the function itself.
    fn returned_closures(&self, returns: &[Vec<Returned>]) -> Vec<usize> {
        let is_literal = |value: Option<&Returned>| match value {
            Some(Returned::Literal) => true,
            Some(Returned::Variable(variable)) => {
                self.local_callee(*variable) == Some(LocalCallee::Literal)
            }
            _ => false,
        };
        let count = returns.first().map_or(0, Vec::len);
        (0..count)
            .filter(|index| {
                let mut values = returns.iter().map(|values| values.get(*index));
                values.all(|value| is_literal(value) || value == Some(&Returned::Nil))
                    && returns.iter().any(|values| is_literal(values.get(*index)))
            })
            .collect()
    }

    /// The body's place and whether it is only `panic("… not implemented …")`.
    pub(super) fn record_body(&mut self, symbol: SymbolId, node: Id) {
        let Some(body) = self.part(node, Role::Body) else {
            self.facts.bodies.push(Body {
                symbol,
                kind: "declaration-only",
                start: self.span(node).end,
                unimplemented: None,
            });
            return;
        };
        let list = self.first(body);
        let statements: Vec<Id> = list
            .into_iter()
            .flat_map(|list| self.children(list))
            .filter(|statement| self.shape(*statement) != Shape::EmptyStatement)
            .collect();
        let unimplemented = match statements[..] {
            [only] => self.unimplemented(only),
            _ => None,
        };
        let empty = statements.is_empty();
        self.facts.bodies.push(Body {
            symbol,
            kind: if empty { "empty" } else { "present" },
            start: self.span(body).start,
            unimplemented,
        });
    }

    /// Whether `panic` is Go's own is told by the call's link, not here.
    fn unimplemented(&self, statement: Id) -> Option<Span> {
        if self.shape(statement) != Shape::ExpressionStatement {
            return None;
        }
        let call = self.tree.children(statement).next()?;
        if self.shape(call) != Shape::CallExpression {
            return None;
        }
        let callee = self.tree.child(call, Role::Function)?;
        if !self.is_word(callee, "panic") {
            return None;
        }
        let mut arguments = self.children(self.part(call, Role::Arguments)?);
        let (Some(message), None) = (arguments.next(), arguments.next()) else {
            return None;
        };
        let text = matches!(
            self.shape(message),
            Shape::StringLiteral | Shape::RawStringLiteral
        );
        let says = text
            && self
                .text(message)
                .to_lowercase()
                .contains("not implemented");
        says.then(|| self.span(call))
    }
}
