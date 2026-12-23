// SPDX-License-Identifier: MIT
//! A file's package clause, imports and declarations (spec, "Declarations
//! and scope" and "Packages").

use super::Parser;
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

impl Parser<'_> {
    /// The whole file.
    pub(super) fn file(&mut self) -> Id {
        let file = self.open(Shape::File);
        let package = self.package_clause();
        self.add(file, Role::Plain, package);
        let mut imports = true;
        while !self.at(Kind::EndOfFile) {
            let declaration = match self.token.kind {
                Kind::Import if imports => self.import_declaration(),
                Kind::Func => self.function_declaration(),
                Kind::Const | Kind::Type | Kind::Var => Some(self.declaration()),
                _ => {
                    self.unexpected();
                    None
                }
            };
            self.add(file, Role::Plain, declaration);
            imports &=
                declaration.is_some_and(|node| self.tree.shape(node) == Shape::ImportDeclaration);
            self.expect_end_of_declaration();
        }
        if let Some(guard) = self.guards.first() {
            self.fail_at(*guard, "`.(type)` outside a type switch");
        }
        self.close(file)
    }

    fn expect_end_of_declaration(&mut self) {
        if !self.at(Kind::EndOfFile) {
            self.expect(Kind::Semicolon);
        }
    }

    fn package_clause(&mut self) -> Option<Id> {
        let node = self.open(Shape::PackageClause);
        if !self.at(Kind::Package) && !self.at(Kind::Identifier) {
            self.fail_at(self.token.start, "no package clause");
        }
        self.expect(Kind::Package);
        let name = self.name(Shape::PackageName)?;
        self.tree.add(node, Role::Plain, name);
        self.close(node);
        self.expect_end_of_declaration();
        Some(node)
    }

    fn import_declaration(&mut self) -> Option<Id> {
        let node = self.open(Shape::ImportDeclaration);
        self.advance();
        if self.at(Kind::LeftParen) {
            let list = self.open(Shape::ImportSpecList);
            self.grouped(list, Self::import_spec);
            self.close(list);
            self.tree.add(node, Role::Plain, list);
        } else {
            let spec = self.import_spec();
            self.add(node, Role::Plain, spec);
        }
        Some(self.close(node))
    }

    fn import_spec(&mut self) -> Option<Id> {
        let node = self.open(Shape::ImportSpec);
        if self.at(Kind::Dot) {
            let dot = self.open(Shape::ImportDot);
            self.advance();
            self.close(dot);
            self.tree.add(node, Role::Name, dot);
        } else if self.at(Kind::Identifier) {
            let name = self.name(Shape::PackageName);
            self.add(node, Role::Name, name);
        }
        if !matches!(self.token.kind, Kind::String | Kind::RawString) {
            self.unexpected();
            return None;
        }
        let path = self.literal();
        self.tree.add(node, Role::Path, path);
        Some(self.close(node))
    }

    /// The specs between a declaration's parentheses.
    fn grouped(&mut self, node: Id, read: impl Fn(&mut Self) -> Option<Id>) {
        self.expect(Kind::LeftParen);
        while !self.at(Kind::RightParen) && !self.at(Kind::EndOfFile) {
            let spec = read(self);
            self.add(node, Role::Plain, spec);
            self.separate(Kind::RightParen);
        }
        self.expect(Kind::RightParen);
    }

    // ---- constants, variables and types

    /// At `const`, `type` or `var`.
    pub(super) fn declaration(&mut self) -> Id {
        let (shape, read): (_, fn(&mut Self) -> Option<Id>) = match self.token.kind {
            Kind::Const => (Shape::ConstDeclaration, Self::const_spec),
            Kind::Type => (Shape::TypeDeclaration, Self::type_spec),
            _ => (Shape::VarDeclaration, Self::var_spec),
        };
        let node = self.open(shape);
        self.advance();
        if !self.at(Kind::LeftParen) {
            let spec = read(self);
            self.add(node, Role::Plain, spec);
        } else if shape == Shape::VarDeclaration {
            // Only grouped variables have a node around them in the grammar.
            let list = self.open(Shape::VarSpecList);
            self.grouped(list, read);
            self.close(list);
            self.tree.add(node, Role::Plain, list);
        } else {
            self.grouped(node, read);
        }
        self.close(node)
    }

    /// A constant may have no value of its own: it repeats the one before
    /// it. Whether there is one is not a question of syntax.
    fn const_spec(&mut self) -> Option<Id> {
        let node = self.open(Shape::ConstSpec);
        self.names_type_values(node);
        Some(self.close(node))
    }

    fn var_spec(&mut self) -> Option<Id> {
        let node = self.open(Shape::VarSpec);
        if !self.names_type_values(node) {
            self.unexpected();
        }
        Some(self.close(node))
    }

    /// `a, b T = x, y`: whether there is more than the names.
    fn names_type_values(&mut self, node: Id) -> bool {
        loop {
            let name = self.name(Shape::Identifier);
            self.add(node, Role::Name, name);
            if !self.pass(Kind::Comma) {
                break;
            }
        }
        let typed = self.starts_type();
        if typed {
            let type_ = self.type_();
            self.add(node, Role::Type, type_);
        }
        let valued = self.pass(Kind::Assign);
        if valued {
            let values = self.expressions();
            self.tree.add(node, Role::Value, values);
        }
        typed || valued
    }

    fn type_spec(&mut self) -> Option<Id> {
        let node = self.open(Shape::TypeSpec);
        let name = self.name(Shape::TypeName)?;
        self.tree.add(node, Role::Name, name);
        if self.at(Kind::LeftBracket) && !self.at_array_type() {
            let parameters = self.type_parameters();
            self.add(node, Role::TypeParameters, parameters);
        }
        if self.pass(Kind::Assign) {
            self.tree.node_mut(node).shape = Shape::TypeAlias;
        }
        let type_ = self.type_();
        self.add(node, Role::Type, type_);
        Some(self.close(node))
    }

    /// At `[` after a declared type's name: `type T [n]E` and `type T[P C]`
    /// start alike. It is an array when a whole expression fills the
    /// brackets, also in `[P *C]` (spec, "Type parameter declarations").
    fn at_array_type(&mut self) -> bool {
        let attempt = self.attempt();
        self.advance();
        let array = self.at(Kind::RightBracket)
            || self.pass(Kind::Ellipsis)
            || (self.bracketed(Self::expression).is_some() && self.at(Kind::RightBracket));
        self.undo(attempt);
        array
    }

    // ---- functions

    fn function_declaration(&mut self) -> Option<Id> {
        let node = self.open(Shape::FunctionDeclaration);
        self.advance();
        let name = if self.at(Kind::LeftParen) {
            self.tree.node_mut(node).shape = Shape::MethodDeclaration;
            let receiver = self.parameters(false);
            self.add(node, Role::Receiver, receiver);
            self.name(Shape::FieldName)
        } else {
            self.name(Shape::Identifier)
        };
        self.add(node, Role::Name, name);
        if self.at(Kind::LeftBracket) {
            let parameters = self.type_parameters();
            self.add(node, Role::TypeParameters, parameters);
        }
        self.signature(node);
        if self.at(Kind::LeftBrace) {
            let body = self.block();
            self.tree.add(node, Role::Body, body);
        }
        Some(self.close(node))
    }
}
