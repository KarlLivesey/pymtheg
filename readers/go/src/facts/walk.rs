// SPDX-License-Identifier: MIT
//! The walk through written types for the uses of names that Go declares
//! itself, and for structs without a name (extract.ts). The length of an
//! array is an expression, so those are walked too.

use super::model::PredeclaredUse;
use super::{DEEPEST_WALK, Extractor};
use crate::names::{Class, Names};
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    pub(super) fn walk(&mut self, node: Id) {
        if self.depth == DEEPEST_WALK {
            self.too_deep.get_or_insert(self.tree.node(node).into());
            return;
        }
        self.depth += 1;
        self.walk_here(node);
        self.depth -= 1;
    }

    pub(super) fn walk_children(&mut self, node: Id) {
        let tree = self.tree;
        for child in tree.children(node) {
            self.walk(child);
        }
    }

    pub(super) fn walk_part(&mut self, node: Id, role: Role) {
        if let Some(part) = self.part(node, role) {
            self.walk(part);
        }
    }

    fn walk_here(&mut self, node: Id) {
        match self.shape(node) {
            Shape::StructType => self.unnamed_struct(node),
            // Of a function literal only the signature: bodies are not read.
            Shape::FunctionType | Shape::MethodElement | Shape::FunctionLiteral => {
                self.walk_signature(node);
            }
            Shape::TypeName => self.walk_name(node, "type"),
            Shape::Identifier => self.walk_name(node, "value"),
            Shape::QualifiedType => {}
            Shape::SelectorExpression => self.walk_operand(node),
            Shape::KeyedElement => {
                // `Field: value` names a field of a type not known here.
                if let Some(key) = self.part(node, Role::Key) {
                    let field = self.first(key);
                    if field.is_none_or(|field| self.identifier(field).is_none()) {
                        self.walk(key);
                    }
                }
                self.walk_part(node, Role::Value);
            }
            Shape::CallExpression => {
                if let Some(callee) = self.part(node, Role::Function) {
                    self.walk_callee(callee);
                }
                self.walk_part(node, Role::TypeArguments);
                self.walk_part(node, Role::Arguments);
            }
            Shape::TypeConversion => {
                if let Some(type_) = self.part(node, Role::Type) {
                    self.walk_converted(type_);
                }
                self.walk_part(node, Role::Operand);
            }
            _ => self.walk_children(node),
        }
    }

    /// `string(b)` and `(*byte)(p)` convert, unless the package declares the
    /// name.
    fn walk_callee(&mut self, callee: Id) {
        let (inner, stars) = self.without_stars(callee);
        let class = self.name(inner).map(Names::class);
        match class {
            Some(Class::Type) => self.predeclared(inner, "call"),
            Some(Class::Value) if stars == 0 => self.predeclared(inner, "call"),
            Some(_) if stars == 0 => {}
            _ if self.shape(callee) == Shape::SelectorExpression => self.walk_operand(callee),
            _ => self.walk(callee),
        }
    }

    /// A conversion's type. One with a name may be a function after all, so
    /// only its arguments are types for certain.
    fn walk_converted(&mut self, type_: Id) {
        let generic = self.shape(type_) == Shape::GenericType;
        match self.type_as_name(type_) {
            Some(_) if generic => self.walk_part(type_, Role::TypeArguments),
            Some(_) => {}
            None => self.walk(type_),
        }
    }

    /// Walks what a selector selects from, unless that is a plain name.
    fn walk_operand(&mut self, selector: Id) {
        if let Some(operand) = self.part(selector, Role::Operand)
            && self.identifier(operand).is_none()
        {
            self.walk(operand);
        }
    }

    fn walk_name(&mut self, node: Id, place: &'static str) {
        let class = self.word(node).map(Names::class);
        let function = class == Some(Class::Function) && place == "value";
        if matches!(class, Some(Class::Type | Class::Value)) || function {
            self.predeclared(node, place);
        }
    }

    /// A use of a name Go declares itself, unless a type parameter hides it.
    fn predeclared(&mut self, node: Id, place: &'static str) {
        let declared = self.word(node).and_then(|name| self.scopes.find(name));
        if declared.is_none() {
            self.facts.predeclared.push(PredeclaredUse {
                place,
                span: self.span(node),
                source: self.owner,
            });
        }
    }
}
