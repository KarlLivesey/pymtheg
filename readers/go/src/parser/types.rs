// SPDX-License-Identifier: MIT
//! Types and what declares names with types: signatures, struct fields,
//! interface elements and type parameters.

use super::Parser;
use crate::token::{Fault, Kind};
use crate::tree::{Id, Role, Shape};

/// One entry of a parameter list. Until the whole list is read, a lone word
/// is a type or a name whose type follows a later one.
struct Entry {
    word: Option<Id>,
    /// Its type, when that is not the lone word.
    of: Option<Id>,
    variadic: bool,
    start: usize,
    end: usize,
}

/// What `[` after a word opened.
enum Bracketed {
    /// A type of its own, `[]T` or `[n]T`: the word before it is a name.
    TypeOf(Option<Id>),
    /// Type arguments: together with the word, a generic type.
    Generic(Id),
}

impl Parser<'_> {
    pub(super) fn starts_type(&self) -> bool {
        matches!(
            self.token.kind,
            Kind::Identifier
                | Kind::Star
                | Kind::LeftParen
                | Kind::LeftBracket
                | Kind::Struct
                | Kind::Map
                | Kind::Chan
                | Kind::Interface
                | Kind::Func
                | Kind::Arrow
        )
    }

    pub(super) fn type_(&mut self) -> Option<Id> {
        self.deeper(Self::type_here)
    }

    fn type_here(&mut self) -> Option<Id> {
        match self.token.kind {
            Kind::Identifier => {
                let word = self.name(Shape::TypeName)?;
                self.named_type(word)
            }
            Kind::Star => self.prefixed(Shape::PointerType),
            Kind::LeftParen => {
                let node = self.open(Shape::ParenthesizedType);
                self.advance();
                let inner = self.type_();
                self.add(node, Role::Plain, inner);
                self.expect(Kind::RightParen);
                Some(self.close(node))
            }
            Kind::LeftBracket => self.array_or_slice(),
            Kind::Map => {
                let node = self.open(Shape::MapType);
                self.advance();
                self.expect(Kind::LeftBracket);
                let key = self.type_();
                self.add(node, Role::Key, key);
                self.expect(Kind::RightBracket);
                let value = self.type_();
                self.add(node, Role::Value, value);
                Some(self.close(node))
            }
            Kind::Chan | Kind::Arrow => self.channel(),
            Kind::Func => {
                let node = self.open(Shape::FunctionType);
                self.advance();
                self.signature(node);
                Some(self.close(node))
            }
            Kind::Struct => self.structure(),
            Kind::Interface => self.interface(),
            _ => {
                self.unexpected();
                None
            }
        }
    }

    /// `*T` or `~T`.
    fn prefixed(&mut self, shape: Shape) -> Option<Id> {
        let node = self.open(shape);
        self.advance();
        let inner = self.type_();
        self.add(node, Role::Plain, inner);
        Some(self.close(node))
    }

    fn array_or_slice(&mut self) -> Option<Id> {
        let node = self.open(Shape::SliceType);
        self.advance();
        if !self.at(Kind::RightBracket) {
            if self.pass(Kind::Ellipsis) {
                self.tree.node_mut(node).shape = Shape::ImplicitLengthArrayType;
            } else {
                self.tree.node_mut(node).shape = Shape::ArrayType;
                let length = self.bracketed(Self::expression);
                self.add(node, Role::Length, length);
            }
        }
        self.expect(Kind::RightBracket);
        let element = self.type_();
        self.add(node, Role::Element, element);
        Some(self.close(node))
    }

    /// A `<-` belongs to the leftmost `chan` it can (spec, "Channel types"):
    /// `chan<- chan T` sends channels that go both ways.
    fn channel(&mut self) -> Option<Id> {
        let node = self.open(Shape::ChannelType);
        if self.pass(Kind::Arrow) {
            self.tree.node_mut(node).mark = Some(Kind::Arrow);
            self.expect(Kind::Chan);
        } else {
            self.advance();
            if self.pass(Kind::Arrow) {
                self.tree.node_mut(node).mark = Some(Kind::Chan);
            }
        }
        let value = self.type_();
        self.add(node, Role::Value, value);
        Some(self.close(node))
    }

    /// The type that starts with `word`: itself, `word.T`, and either with
    /// type arguments.
    pub(super) fn named_type(&mut self, word: Id) -> Option<Id> {
        let mut base = word;
        self.tree.node_mut(word).shape = Shape::TypeName;
        if self.pass(Kind::Dot) {
            base = self.open_at(Shape::QualifiedType, word);
            self.tree.node_mut(word).shape = Shape::PackageName;
            self.tree.add(base, Role::Package, word);
            let name = self.name(Shape::TypeName);
            self.add(base, Role::Name, name);
            self.close(base);
        }
        if self.at(Kind::LeftBracket) {
            self.advance();
            let (items, _) = self.items();
            self.expect(Kind::RightBracket);
            base = self.generic(base, items, self.end);
        }
        Some(base)
    }

    /// What stands between brackets that may hold type arguments, and
    /// whether there is a comma.
    fn items(&mut self) -> (Vec<Id>, bool) {
        self.bracketed(|parser| {
            let first = parser.expression_or_type();
            let (more, comma) = parser.more_items();
            (first.into_iter().chain(more).collect(), comma)
        })
    }

    /// The items after the first one. A comma may end them.
    pub(super) fn more_items(&mut self) -> (Vec<Id>, bool) {
        let mut items = Vec::new();
        let mut comma = false;
        while self.pass(Kind::Comma) {
            comma = true;
            if self.at(Kind::RightBracket) {
                break;
            }
            items.extend(self.expression_or_type());
        }
        (items, comma)
    }

    /// At `[` after a word where a name or a type can stand: `a []T`,
    /// `a [n]T` or `T[A]`. Only what follows the `]` tells the last two apart.
    fn bracket_after(&mut self, word: Id) -> Bracketed {
        let start = self.token.start;
        self.advance();
        if self.pass(Kind::RightBracket) {
            let node = self.tree.open(Shape::SliceType, start);
            let element = self.type_();
            self.add(node, Role::Element, element);
            return Bracketed::TypeOf(Some(self.close(node)));
        }
        let (items, comma) = self.items();
        self.expect(Kind::RightBracket);
        if let ([length], false, true) = (&items[..], comma, self.starts_type()) {
            let node = self.tree.open(Shape::ArrayType, start);
            self.tree.add(node, Role::Length, *length);
            let element = self.type_();
            self.add(node, Role::Element, element);
            return Bracketed::TypeOf(Some(self.close(node)));
        }
        self.tree.node_mut(word).shape = Shape::TypeName;
        Bracketed::Generic(self.generic(word, items, self.end))
    }

    // ---- signatures

    /// Parameters and result, as children of `node`.
    pub(super) fn signature(&mut self, node: Id) {
        let parameters = self.parameters(true);
        self.add(node, Role::Parameters, parameters);
        if self.at(Kind::LeftParen) {
            let results = self.parameters(false);
            self.add(node, Role::Result, results);
        } else if self.starts_type() {
            let result = self.type_();
            self.add(node, Role::Result, result);
        }
    }

    /// A list of parameters, or of results or a receiver, where no `...` may
    /// stand. Go names every entry of a list or none (spec, "Function types").
    pub(super) fn parameters(&mut self, variadic: bool) -> Option<Id> {
        let list = self.open(Shape::ParameterList);
        self.expect(Kind::LeftParen);
        let mut entries = Vec::new();
        while !self.at(Kind::RightParen) && !self.at(Kind::EndOfFile) {
            entries.push(self.parameter()?);
            if !self.pass(Kind::Comma) {
                break;
            }
        }
        self.expect(Kind::RightParen);
        self.close(list);
        let named = entries
            .iter()
            .any(|entry| entry.word.is_some() && entry.of.is_some());
        if named {
            self.named_parameters(list, entries);
        } else {
            for entry in entries {
                let type_ = entry.of.or(entry.word);
                self.declare_parameter(list, &[], &entry, type_);
            }
        }
        self.check_variadic(list, variadic);
        Some(list)
    }

    /// Gives every lone word the type that follows it.
    fn named_parameters(&mut self, list: Id, entries: Vec<Entry>) {
        let mut names: Vec<Id> = Vec::new();
        for entry in entries {
            match (entry.word, entry.of) {
                (Some(word), None) => names.push(word),
                (Some(word), Some(type_)) => {
                    names.push(word);
                    self.declare_parameter(list, &names, &entry, Some(type_));
                    names.clear();
                }
                _ => return self.mixed(entry.start),
            }
        }
        if let Some(name) = names.first() {
            self.mixed(self.tree.node(*name).start);
        }
    }

    fn mixed(&mut self, at: usize) {
        self.fail(Fault::new(
            at,
            "some parameters have a name and some have none",
        ));
    }

    fn declare_parameter(&mut self, list: Id, names: &[Id], entry: &Entry, type_: Option<Id>) {
        let shape = if entry.variadic {
            Shape::VariadicParameterDeclaration
        } else {
            Shape::ParameterDeclaration
        };
        let start = names
            .first()
            .map_or(entry.start, |name| self.tree.node(*name).start);
        let node = self.tree.open(shape, start);
        for name in names {
            self.tree.add(node, Role::Name, *name);
        }
        if let (Some(word), true) = (type_, names.is_empty())
            && self.tree.shape(word) == Shape::Identifier
        {
            self.tree.node_mut(word).shape = Shape::TypeName;
        }
        self.add(node, Role::Type, type_);
        self.tree.node_mut(node).end = entry.end;
        self.tree.add(list, Role::Plain, node);
    }

    /// Only the last parameter can be variadic, and only under one name.
    fn check_variadic(&mut self, list: Id, allowed: bool) {
        let entries: Vec<Id> = self.tree.children(list).collect();
        for (index, entry) in entries.iter().enumerate() {
            let node = *self.tree.node(*entry);
            let names = self
                .tree
                .children(*entry)
                .filter(|child| self.tree.node(*child).role == Role::Name)
                .count();
            let last = index + 1 == entries.len() && names <= 1;
            if node.shape == Shape::VariadicParameterDeclaration && !(allowed && last) {
                self.fail_at(node.start, "`...` elsewhere than in the last parameter");
            }
        }
    }

    fn parameter(&mut self) -> Option<Entry> {
        let start = self.token.start;
        let (mut word, mut of, mut variadic) = (None, None, false);
        if self.pass(Kind::Ellipsis) {
            variadic = true;
            of = self.type_();
        } else if self.at(Kind::Identifier) {
            let first = self.name(Shape::Identifier)?;
            match self.token.kind {
                Kind::Comma | Kind::RightParen => word = Some(first),
                Kind::Dot => of = self.named_type(first),
                Kind::LeftBracket => match self.bracket_after(first) {
                    Bracketed::TypeOf(type_) => (word, of) = (Some(first), type_),
                    Bracketed::Generic(type_) => of = Some(type_),
                },
                _ => {
                    word = Some(first);
                    variadic = self.pass(Kind::Ellipsis);
                    of = self.type_();
                }
            }
        } else {
            of = self.type_();
        }
        Some(Entry {
            word,
            of,
            variadic,
            start,
            end: self.end,
        })
    }

    // ---- type parameters

    /// `[K comparable, V int | string]`.
    pub(super) fn type_parameters(&mut self) -> Option<Id> {
        let list = self.open(Shape::TypeParameterList);
        self.expect(Kind::LeftBracket);
        loop {
            let node = self.open(Shape::TypeParameterDeclaration);
            loop {
                let name = self.name(Shape::Identifier)?;
                self.tree.add(node, Role::Name, name);
                if !self.pass(Kind::Comma) {
                    break;
                }
            }
            let constraint = self.union(Shape::TypeConstraint, None);
            self.add(node, Role::Type, constraint);
            self.close(node);
            self.tree.add(list, Role::Plain, node);
            if !self.pass(Kind::Comma) || self.at(Kind::RightBracket) {
                break;
            }
        }
        self.expect(Kind::RightBracket);
        Some(self.close(list))
    }

    /// Types joined by `|`, of which `first` may have been read already.
    fn union(&mut self, shape: Shape, first: Option<Id>) -> Option<Id> {
        let node = match first {
            Some(first) => self.open_at(shape, first),
            None => self.open(shape),
        };
        let first = first.or_else(|| self.term());
        self.add(node, Role::Plain, first);
        while self.pass(Kind::Or) {
            let next = self.term();
            self.add(node, Role::Plain, next);
        }
        Some(self.close(node))
    }

    /// `T` or, only in a union, `~T`.
    fn term(&mut self) -> Option<Id> {
        if self.at(Kind::Tilde) {
            self.prefixed(Shape::NegatedType)
        } else {
            self.type_()
        }
    }

    // ---- structs and interfaces

    fn structure(&mut self) -> Option<Id> {
        let node = self.open(Shape::StructType);
        self.advance();
        let list = self.open(Shape::FieldDeclarationList);
        self.expect(Kind::LeftBrace);
        while !self.at(Kind::RightBrace) && !self.at(Kind::EndOfFile) {
            let field = self.field();
            self.add(list, Role::Plain, field);
            self.separate(Kind::RightBrace);
        }
        self.expect(Kind::RightBrace);
        self.close(list);
        self.tree.add(node, Role::Plain, list);
        Some(self.close(node))
    }

    fn field(&mut self) -> Option<Id> {
        let node = self.open(Shape::FieldDeclaration);
        if self.pass(Kind::Star) {
            // An embedded `*T`: the grammar keeps the star beside the type.
            self.tree.node_mut(node).mark = Some(Kind::Star);
            let word = self.name(Shape::TypeName)?;
            let type_ = self.named_type(word);
            self.add(node, Role::Type, type_);
        } else {
            let first = self.name(Shape::FieldName)?;
            let type_ = match self.token.kind {
                Kind::Dot | Kind::Semicolon | Kind::RightBrace | Kind::String | Kind::RawString => {
                    self.named_type(first)
                }
                Kind::LeftBracket => match self.bracket_after(first) {
                    Bracketed::Generic(type_) => Some(type_),
                    Bracketed::TypeOf(type_) => {
                        self.tree.add(node, Role::Name, first);
                        type_
                    }
                },
                _ => {
                    self.tree.add(node, Role::Name, first);
                    while self.pass(Kind::Comma) {
                        let name = self.name(Shape::FieldName);
                        self.add(node, Role::Name, name);
                    }
                    self.type_()
                }
            };
            self.add(node, Role::Type, type_);
        }
        if matches!(self.token.kind, Kind::String | Kind::RawString) {
            let tag = self.literal();
            self.tree.add(node, Role::Tag, tag);
        }
        Some(self.close(node))
    }

    fn interface(&mut self) -> Option<Id> {
        let node = self.open(Shape::InterfaceType);
        self.advance();
        self.expect(Kind::LeftBrace);
        while !self.at(Kind::RightBrace) && !self.at(Kind::EndOfFile) {
            let element = self.interface_element();
            self.add(node, Role::Plain, element);
            self.separate(Kind::RightBrace);
        }
        self.expect(Kind::RightBrace);
        Some(self.close(node))
    }

    fn interface_element(&mut self) -> Option<Id> {
        if !self.at(Kind::Identifier) {
            return self.union(Shape::TypeElement, None);
        }
        let word = self.name(Shape::FieldName)?;
        if !self.at(Kind::LeftParen) {
            let type_ = self.named_type(word);
            return self.union(Shape::TypeElement, type_);
        }
        let method = self.open_at(Shape::MethodElement, word);
        self.tree.add(method, Role::Name, word);
        self.signature(method);
        Some(self.close(method))
    }
}
