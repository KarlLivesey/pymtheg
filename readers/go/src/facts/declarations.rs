// SPDX-License-Identifier: MIT
//! A file's top level: its package, imports, functions, methods and values
//! (extract-declarations.ts).

use super::model::{Function, Import, LocalType, Receiver, Span, SymbolData, Value, ValueId};
use super::{Extractor, constraints};
use crate::names::{Class, Names};
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    pub(super) fn file(&mut self) {
        let whole = Span {
            start: 0,
            end: self.file.source.len(),
        };
        let name = self.file_name;
        self.symbol("file", name.into(), name.into(), whole, SymbolData::File);
        let tree = self.tree;
        for declaration in tree.children(self.file.root) {
            match self.shape(declaration) {
                Shape::PackageClause => {
                    let before = &self.file.source[..self.span(declaration).start];
                    self.facts.build = constraints::before_package(before);
                    self.facts.package = self.first(declaration).map(|name| self.span(name));
                }
                Shape::ImportDeclaration => self.imports(declaration),
                Shape::FunctionDeclaration => self.function(declaration),
                Shape::MethodDeclaration => self.method(declaration),
                Shape::TypeDeclaration => {
                    for spec in self.children(declaration) {
                        self.type_declaration(spec, None);
                    }
                }
                Shape::VarDeclaration => self.package_values("var", declaration),
                Shape::ConstDeclaration => self.package_values("const", declaration),
                _ => {}
            }
        }
    }

    fn imports(&mut self, declaration: Id) {
        let Some(first) = self.first(declaration) else {
            return;
        };
        let specs = match self.shape(first) {
            Shape::ImportSpecList => self.children(first).collect(),
            _ => vec![first],
        };
        for spec in specs {
            let Some(literal) = self.part(spec, Role::Path) else {
                continue;
            };
            let Span { start, end } = self.span(literal);
            let path = Span {
                start: start + 1,
                end: end - 1,
            };
            if path.start == path.end {
                continue;
            }
            let alias = self.part(spec, Role::Name).map(|name| self.span(name));
            self.facts.imports.push(Import { path, alias });
        }
    }

    // ---- functions

    fn function(&mut self, node: Id) {
        let Some(name) = self.part(node, Role::Name) else {
            return;
        };
        let parameters = self.part(node, Role::TypeParameters);
        let scope = self.type_parameters(parameters);
        let data = SymbolData::Function(Function {
            receiver: None,
            signature: self.signature(node, &scope),
            generic: !scope.is_empty(),
        });
        let name = self.text(name);
        let span = self.span(node);
        let symbol = self.symbol("function", name.into(), name.into(), span, data);
        self.within(symbol, |this| {
            this.open_with(&scope);
            this.walk_type_parameters(parameters);
            this.walk_signature(node);
            this.scopes.close();
        });
    }

    fn method(&mut self, node: Id) {
        let receiver = self.part(node, Role::Receiver);
        let receiver = receiver.and_then(|list| self.first(list));
        let Some(name) = self.part(node, Role::Name) else {
            return;
        };
        // Go's parser lets `func () m()` pass: it has no receiver to name.
        let mut type_ = receiver.and_then(|receiver| self.part(receiver, Role::Type));
        let written = type_.filter(|type_| self.shape(*type_) == Shape::PointerType);
        let pointer = written.is_some();
        if let Some(written) = written {
            type_ = self.first(written);
        }
        // `(r R[K, V])` declares K and V for the whole method.
        let mut scope = Vec::new();
        if let Some(generic) = type_.filter(|type_| self.shape(*type_) == Shape::GenericType) {
            for name in self.names_of_arguments(generic) {
                let parameter = Value::LocalType(LocalType::Parameter(None));
                scope.push((name, self.value(parameter)));
            }
            type_ = self.part(generic, Role::Type);
        }
        let parameters = self.part(node, Role::TypeParameters);
        scope.extend(self.type_parameters(parameters));
        let type_ = type_.filter(|type_| self.shape(*type_) == Shape::TypeName);
        let type_name = type_.and_then(|type_| self.word(type_));
        let identity = format!(
            "({}{}).{}",
            if pointer { "*" } else { "" },
            type_name.map_or("?", |name| self.names.text(name)),
            self.text(name),
        );
        let data = SymbolData::Function(Function {
            receiver: Some(Receiver {
                type_: type_name,
                pointer,
            }),
            signature: self.signature(node, &scope),
            generic: parameters.is_some(),
        });
        let name = self.text(name).into();
        let symbol = self.symbol("method", name, identity.into(), self.span(node), data);
        self.within(symbol, |this| {
            this.open_with(&scope);
            this.walk_type_parameters(parameters);
            this.walk_signature(node);
            this.scopes.close();
        });
    }

    /// The type names among a generic type's arguments, in the order of the
    /// source.
    fn names_of_arguments(&self, generic: Id) -> Vec<crate::names::Name> {
        let mut found = Vec::new();
        let arguments = self.part(generic, Role::TypeArguments);
        let mut unread = Vec::from_iter(arguments);
        while let Some(node) = unread.pop() {
            if self.shape(node) == Shape::TypeName {
                found.extend(self.word(node));
            }
            let first_inner = unread.len();
            unread.extend(self.tree.children(node));
            unread[first_inner..].reverse();
        }
        found
    }

    // ---- constants and variables

    pub(super) fn value_specs(&self, declaration: Id) -> Vec<Id> {
        let first = self.first(declaration);
        let list = first.filter(|first| self.shape(*first) == Shape::VarSpecList);
        self.children(list.unwrap_or(declaration)).collect()
    }

    fn package_values(&mut self, kind: &'static str, declaration: Id) {
        for spec in self.value_specs(declaration) {
            self.package_value(kind, spec);
        }
    }

    fn package_value(&mut self, kind: &'static str, spec: Id) {
        let names = self.parts(spec, Role::Name);
        let type_ = self.part(spec, Role::Type);
        let values = self.entries(self.part(spec, Role::Value));
        let described = self.declared_values(names.len(), type_, &values);
        for (node, value) in names.into_iter().zip(described) {
            let name = self.word(node).map(Names::class);
            if name.is_none_or(|class| class == Class::Blank) {
                continue;
            }
            let span = Span {
                start: self.span(node).start,
                end: self.span(spec).end,
            };
            let name = self.text(node);
            let data = SymbolData::Value(value);
            self.symbol(kind, name.into(), name.into(), span, data);
        }
    }

    /// What is known of each declared name's value: from the written type,
    /// its own value, or its place among the results of one call.
    fn declared_values(&mut self, names: usize, type_: Option<Id>, values: &[Id]) -> Vec<ValueId> {
        if let Some(type_) = type_ {
            return vec![self.value_of_type(type_); names];
        }
        if values.len() == names {
            return values.iter().map(|value| self.describe(*value)).collect();
        }
        let only = match values {
            [only] => Some(self.describe(*only)),
            _ => None,
        };
        let mut result = |index: usize| {
            let only = only?;
            match self.read_value(only) {
                Value::Call {
                    callee, builtin, ..
                } => {
                    let (callee, builtin) = (*callee, *builtin);
                    Some(self.value(Value::Call {
                        callee,
                        index,
                        builtin,
                    }))
                }
                _ => (index == 0).then_some(only),
            }
        };
        let known: Vec<Option<ValueId>> = (0..names).map(&mut result).collect();
        let known = known.into_iter();
        known
            .map(|value| value.unwrap_or_else(|| self.value(Value::UNEVIDENT)))
            .collect()
    }
}
