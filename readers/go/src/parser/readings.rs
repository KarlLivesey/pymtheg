// SPDX-License-Identifier: MIT
//! Spellings that are a value or a type depending on what the names mean:
//! `f[T](x)` calls a generic function, calls an element of `f`, or converts
//! `x` to the type `f[T]`. A file alone cannot tell. The stored facts were
//! defined on the reading the tree-sitter grammar picks, by adding up a
//! weight for every part of each reading; the same sum is made here.

use super::Parser;
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

/// The grammar's weights (its dynamic precedences).
const PLAIN_TYPE_NAME: i32 = -1;
const GENERIC_TYPE: i32 = 3;
const MAP_TYPE: i32 = 3;
const INDEX: i32 = 1;
const TYPE_INSTANTIATION: i32 = -1;
const CALL_WITH_TYPE_ARGUMENTS: i32 = 2;
const CONVERSION: i32 = -1;

impl Parser<'_> {
    /// Whether the node is one of these words.
    pub(super) fn is_word(&self, node: Id, words: &[&str]) -> bool {
        let node = self.tree.node(node);
        node.shape == Shape::Identifier
            && node
                .name
                .is_some_and(|name| words.contains(&self.lexer.names.text(name)))
    }

    pub(super) fn without_parentheses(&self, node: Id) -> Id {
        match self.tree.children(node).next() {
            Some(inner) if self.tree.shape(node) == Shape::ParenthesizedExpression => {
                self.without_parentheses(inner)
            }
            _ => node,
        }
    }

    /// Whether `node`, read as an expression, could be a type as well.
    pub(super) fn can_be_type(&self, node: Id) -> bool {
        let mut children = self.tree.children(node);
        let mut next_can = || children.next().is_some_and(|child| self.can_be_type(child));
        match self.tree.shape(node) {
            Shape::Identifier => true,
            Shape::SelectorExpression => children
                .next()
                .is_some_and(|operand| self.tree.shape(operand) == Shape::Identifier),
            Shape::UnaryExpression => self.tree.node(node).mark == Some(Kind::Star) && next_can(),
            Shape::ParenthesizedExpression => next_can(),
            Shape::IndexExpression => {
                children
                    .next()
                    .is_some_and(|base| self.can_be_generic(base))
                    && children.next().is_some_and(|index| self.can_be_type(index))
            }
            Shape::TypeInstantiation => children
                .next()
                .is_some_and(|base| self.can_be_generic(base)),
            shape => shape.is_type(),
        }
    }

    /// Only a name, with or without its package, takes type arguments.
    fn can_be_generic(&self, node: Id) -> bool {
        match self.tree.shape(node) {
            Shape::Identifier | Shape::SelectorExpression => self.can_be_type(node),
            Shape::TypeName | Shape::QualifiedType => true,
            _ => false,
        }
    }

    /// Whether `callee(x)`, with one plain argument, is read as a conversion.
    pub(super) fn converts(&self, callee: Id) -> bool {
        match self.tree.shape(callee) {
            // The grammar reads `new` and `make` before a `[` as values.
            Shape::IndexExpression | Shape::TypeInstantiation => {
                let base = self.tree.children(callee).next();
                self.can_be_type(callee)
                    && !base.is_some_and(|base| self.is_word(base, &["new", "make"]))
            }
            // At equal weight the conversion wins.
            Shape::ParenthesizedExpression => {
                self.can_be_type(callee)
                    && CONVERSION + self.type_weight(callee) >= self.value_weight(callee)
            }
            _ => false,
        }
    }

    /// Whether `callee(...)`, not being a conversion, is read as a call with
    /// type arguments rather than as a call of an element.
    pub(super) fn is_instance(&self, callee: Id) -> bool {
        match self.tree.shape(callee) {
            Shape::TypeInstantiation => true,
            Shape::IndexExpression => self.tree.child(callee, Role::Index).is_some_and(|index| {
                self.can_be_type(index)
                    && CALL_WITH_TYPE_ARGUMENTS + self.type_weight(index)
                        > INDEX + self.value_weight(index)
            }),
            _ => false,
        }
    }

    /// What the reading of `node` as a type weighs.
    fn type_weight(&self, node: Id) -> i32 {
        let sum = |skip: usize| -> i32 {
            let children = self.tree.children(node).skip(skip);
            children.map(|child| self.type_weight(child)).sum()
        };
        match self.tree.shape(node) {
            Shape::Identifier | Shape::TypeName => PLAIN_TYPE_NAME,
            Shape::SelectorExpression | Shape::QualifiedType | Shape::FieldName => 0,
            // The name before the type arguments has no weight of its own.
            Shape::IndexExpression | Shape::TypeInstantiation | Shape::GenericType => {
                GENERIC_TYPE + sum(1)
            }
            Shape::MapType => MAP_TYPE + sum(0),
            _ => sum(0),
        }
    }

    /// What the reading of `node` as a value weighs.
    fn value_weight(&self, node: Id) -> i32 {
        let own = match self.tree.shape(node) {
            Shape::IndexExpression => INDEX,
            Shape::TypeInstantiation => TYPE_INSTANTIATION,
            _ => 0,
        };
        let children = self.tree.children(node);
        own + children.map(|child| self.value_weight(child)).sum::<i32>()
    }

    /// The type that `node` spells; a fault when it spells none.
    pub(super) fn as_type(&mut self, node: Id) -> Id {
        let read = *self.tree.node(node);
        if read.shape.is_type() {
            return node;
        }
        if !self.can_be_type(node) {
            self.fail_at(read.start, "a value where a type must stand");
            return node;
        }
        match read.shape {
            Shape::SelectorExpression => {
                let parts = self.tree.take_children(node);
                self.tree.node_mut(node).shape = Shape::QualifiedType;
                self.tree.node_mut(parts[0]).shape = Shape::PackageName;
                self.tree.node_mut(parts[1]).shape = Shape::TypeName;
                self.tree.add(node, Role::Package, parts[0]);
                self.tree.add(node, Role::Name, parts[1]);
                node
            }
            Shape::UnaryExpression => self.around_type(node, Shape::PointerType),
            Shape::ParenthesizedExpression => self.around_type(node, Shape::ParenthesizedType),
            Shape::IndexExpression | Shape::TypeInstantiation => {
                let mut parts = self.tree.take_children(node);
                let base = parts.remove(0);
                self.generic(base, parts, read.end)
            }
            _ => {
                self.tree.node_mut(node).shape = Shape::TypeName;
                node
            }
        }
    }

    /// `*T` or `(T)`, read as an expression before.
    fn around_type(&mut self, node: Id, shape: Shape) -> Id {
        let inner = self.tree.take_children(node)[0];
        let inner = self.as_type(inner);
        let outer = self.tree.node_mut(node);
        outer.shape = shape;
        outer.mark = None;
        self.tree.add(node, Role::Plain, inner);
        node
    }

    /// `base[items]` as a type that ends at `end`.
    pub(super) fn generic(&mut self, base: Id, items: Vec<Id>, end: usize) -> Id {
        let node = self.open_at(Shape::GenericType, base);
        let base = self.as_type(base);
        let arguments = self.type_arguments(base, items, end);
        self.tree.add(node, Role::Type, base);
        self.tree.add(node, Role::TypeArguments, arguments);
        self.tree.node_mut(node).end = end;
        node
    }

    /// The type arguments after `base`, from their `[` to their `]`.
    pub(super) fn type_arguments(&mut self, base: Id, items: Vec<Id>, end: usize) -> Id {
        let start = self.lexer.token_after(self.tree.node(base).end);
        let arguments = self.tree.open(Shape::TypeArguments, start);
        for item in items {
            let item = self.as_type(item);
            let element = self.open_at(Shape::TypeElement, item);
            self.tree.node_mut(element).end = self.tree.node(item).end;
            self.tree.add(element, Role::Plain, item);
            self.tree.add(arguments, Role::Plain, element);
        }
        self.tree.node_mut(arguments).end = end;
        arguments
    }
}
