// SPDX-License-Identifier: MIT
//! A file's top level: its package, imports, functions, methods and values
//! (extract-declarations.ts).

use super::locals::LocalCallee;
use super::model::{
    FILE, Function, Import, Link, LinkData, LocalType, Receiver, Span, SymbolData, Target, Value,
};
use super::{Extent, Extractor, constraints};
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
        self.settle_local_calls();
    }

    /// Every write has been seen: a call of a local that provably holds one
    /// function literal is the enclosing function's own, and one of a
    /// parameter, result or receiver is the caller's to know.
    fn settle_local_calls(&mut self) {
        for (link, variable) in std::mem::take(&mut self.local_calls) {
            let origin = self.facts.variables[variable.0 as usize].origin;
            let callee = self.local_callee(variable);
            let source = self.facts.links[link].source;
            // A literal in a package's value has no function to belong to.
            let in_function = matches!(self.facts.symbols[source.0].kind, "function" | "method");
            let LinkData::Expression(expression) = &mut self.facts.links[link].data else {
                continue;
            };
            match callee {
                _ if origin == super::model::Origin::Parameter => {
                    expression.parameter = Some(variable);
                }
                Some(LocalCallee::Value(value)) => expression.value = value,
                Some(LocalCallee::Literal) if in_function => expression.literal = Some(variable),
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
            let import = self.facts.imports.len() - 1;
            self.facts.links.push(Link {
                source: FILE,
                kind: "imports",
                target: Target::Import(import),
                span: self.span(spec),
                data: LinkData::Import(import),
            });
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
            closures: Vec::new(),
        });
        let name = self.text(name);
        let span = self.span(node);
        let symbol = self.symbol("function", name.into(), name.into(), span, data);
        self.record_body(symbol, node);
        self.contains(FILE, symbol);
        self.within(symbol, |this| {
            this.open_with(&scope);
            this.walk_type_parameters(parameters);
            this.walk_signature(node, true);
            // The body can write a parameter with `:=`: both are one scope.
            this.walk_body(symbol, node);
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
            closures: Vec::new(),
        });
        let name = self.text(name).into();
        let symbol = self.symbol("method", name, identity.into(), self.span(node), data);
        self.record_body(symbol, node);
        self.contains(FILE, symbol);
        self.within(symbol, |this| {
            this.open_with(&scope);
            let reference = type_name.map(Self::plain_type);
            if let (Some(type_), Some(reference)) = (type_, &reference) {
                this.link("receiver", type_, LinkData::Type(reference.clone()));
            }
            this.walk_type_parameters(parameters);
            this.walk_signature(node, true);
            // After the signature, whose types do not see it either.
            let name = receiver.and_then(|receiver| this.part(receiver, Role::Name));
            if let (Some(name), Some(reference)) = (name, reference) {
                let value = this.value(Value::Of(reference));
                this.declare_parameter(name, value);
            }
            this.walk_body(symbol, node);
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
        let list = self.part(spec, Role::Value);
        let values: Vec<Id> = list
            .into_iter()
            .flat_map(|list| self.children(list))
            .collect();
        let described = self.declared_values(names.len(), type_, &values);
        let mut symbols = Vec::new();
        for (node, value) in names.iter().zip(described) {
            let blank = self
                .word(*node)
                .is_none_or(|name| Names::class(name) == Class::Blank);
            if blank {
                symbols.push(FILE);
                continue;
            }
            let span = Span {
                start: self.span(*node).start,
                end: self.span(spec).end,
            };
            let name = self.text(*node);
            let data = SymbolData::Value(value);
            symbols.push(self.symbol(kind, name.into(), name.into(), span, data));
        }
        for symbol in symbols.iter().filter(|symbol| **symbol != FILE) {
            self.contains(FILE, *symbol);
        }
        if self.extent == Extent::Declarations {
            return;
        }
        let first = symbols.iter().copied().find(|symbol| *symbol != FILE);
        let first = first.unwrap_or(FILE);
        if let Some(type_) = type_ {
            self.within(first, |this| this.walk(type_));
        }
        for (index, value) in values.iter().enumerate() {
            let own = values.len() == names.len();
            let owner = if own { symbols[index] } else { first };
            self.within(owner, |this| this.walk(*value));
        }
    }
}
