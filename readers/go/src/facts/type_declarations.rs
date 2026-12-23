// SPDX-License-Identifier: MIT
//! Types as symbols: named and local ones, their fields and methods, and
//! structs without a name (extract-type-declarations.ts).

use std::rc::Rc;

use super::Extractor;
use super::model::{
    FILE, LinkData, Qualifier, Span, SymbolData, SymbolId, TypeFacts, TypeReference,
};
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

/// The type whose members are declared.
struct Owner {
    symbol: SymbolId,
    identity: Rc<str>,
    unnamed: bool,
}

impl Extractor<'_> {
    /// The identity of the declaration around this place.
    pub(super) fn enclosing_identity(&self) -> Rc<str> {
        if self.owner == FILE {
            return "file".into();
        }
        self.facts.symbols[self.owner.0].identity.clone()
    }

    /// The identity itself, or with `#2`, `#3` and so on when the file has
    /// it already.
    pub(super) fn unique_identity(&mut self, wanted: String) -> Rc<str> {
        let mut identity: Rc<str> = wanted.as_str().into();
        let mut count = 2;
        while !self.identities.insert(identity.clone()) {
            identity = format!("{wanted}#{count}").into();
            count += 1;
        }
        identity
    }

    /// A type declaration; `local` is the identity of one in a function.
    pub(super) fn type_declaration(&mut self, spec: Id, local: Option<Rc<str>>) {
        let (Some(name), Some(type_)) = (self.part(spec, Role::Name), self.part(spec, Role::Type))
        else {
            return;
        };
        let shape = self.shape(type_);
        let alias = self.shape(spec) == Shape::TypeAlias;
        let kind = match shape {
            _ if alias => "alias",
            Shape::StructType => "struct",
            Shape::InterfaceType => "interface",
            _ => "type",
        };
        let parameters = self.part(spec, Role::TypeParameters);
        let scope = self.type_parameters(parameters);
        let data = TypeFacts {
            generic: !scope.is_empty(),
            local: local.is_some(),
            ..TypeFacts::default()
        };
        let parent = if local.is_some() { self.owner } else { FILE };
        let identity = local.unwrap_or_else(|| self.text(name).into());
        let span = self.span(spec);
        let data = SymbolData::Type(data);
        let symbol = self.symbol(kind, identity.clone(), identity.clone(), span, data);
        self.contains(parent, symbol);
        self.within(symbol, |this| {
            this.open_with(&scope);
            this.walk_type_parameters(parameters);
            if alias {
                // What identity compares: the whole type. That of a generic
                // alias depends on its arguments.
                let target = match parameters {
                    Some(_) => r#"{"k":"u"}"#.to_owned(),
                    None => this.type_term(type_),
                };
                this.type_facts(symbol).target = Some(target);
                this.type_facts(symbol).shape = match shape {
                    Shape::StructType => Some("struct"),
                    Shape::InterfaceType => Some("interface"),
                    _ => None,
                };
            }
            if matches!(kind, "alias" | "type") {
                this.underlying(symbol, type_, parameters.is_some());
            }
            let owner = Owner {
                symbol,
                identity,
                unnamed: false,
            };
            match shape {
                Shape::StructType => this.struct_fields(&owner, type_),
                Shape::InterfaceType => this.interface_elements(&owner, type_),
                _ => this.walk(type_),
            }
            this.scopes.close();
        });
    }

    fn type_facts(&mut self, symbol: SymbolId) -> &mut TypeFacts {
        match &mut self.facts.symbols[symbol.0].data {
            SymbolData::Type(facts) => facts,
            _ => unreachable!("only a type's symbol is asked for its facts"),
        }
    }

    /// What the declared type is made of.
    fn underlying(&mut self, symbol: SymbolId, type_: Id, generic: bool) {
        let shape = self.shape(type_);
        let underlying = self.type_reference(type_);
        // A value of a type literal is described as the literal's values are.
        let value = (underlying.is_none() && !generic).then(|| self.value_of_type(type_));
        let results =
            (shape == Shape::FunctionType).then(|| self.results(self.part(type_, Role::Result)));
        let facts = self.type_facts(symbol);
        facts.underlying_pointer = underlying.is_some() && shape == Shape::PointerType;
        facts.underlying = underlying;
        facts.value = value;
        facts.results = results;
    }

    // ---- fields

    fn struct_fields(&mut self, owner: &Owner, type_: Id) {
        for field in self.fields(type_) {
            let Some(field_type) = self.part(field, Role::Type) else {
                continue;
            };
            let names = self.parts(field, Role::Name);
            if names.is_empty() {
                self.embedded_field(owner, field, field_type);
                continue;
            }
            let reference = self.type_reference(field_type);
            let mut first = None;
            for name in names {
                let data = SymbolData::Field {
                    owner: owner.identity.clone(),
                    type_: reference.clone(),
                    value: self.value_of_type(field_type),
                    unnamed: owner.unnamed,
                };
                let span = Span {
                    start: self.span(name).start,
                    end: self.span(field).end,
                };
                let symbol = self.member("field", owner, self.text(name).into(), span, data);
                first.get_or_insert(symbol);
            }
            if let Some(first) = first {
                self.within(first, |this| this.walk(field_type));
            }
        }
    }

    /// A symbol its owner contains, named after it.
    fn member(
        &mut self,
        kind: &'static str,
        owner: &Owner,
        name: Rc<str>,
        span: Span,
        data: SymbolData,
    ) -> SymbolId {
        let identity = format!("{}.{name}", owner.identity).into();
        let symbol = self.symbol(kind, name, identity, span, data);
        self.contains(owner.symbol, symbol);
        symbol
    }

    /// A field named after its type; an `embeds` link stands for the use of
    /// that type.
    fn embedded_field(&mut self, owner: &Owner, field: Id, field_type: Id) {
        let Some(type_) = self.type_reference(field_type) else {
            return self.within(owner.symbol, |this| this.walk(field_type));
        };
        let pointer = self.tree.node(field).mark == Some(Kind::Star);
        let data = SymbolData::EmbeddedField {
            owner: owner.identity.clone(),
            type_: type_.clone(),
            pointer,
            unnamed: owner.unnamed,
        };
        let name = self.names.text(type_.name).into();
        let symbol = self.member("field", owner, name, self.span(field), data);
        let (base, arguments) = self.base_and_arguments(field_type);
        self.within(owner.symbol, |this| {
            this.link("embeds", base, LinkData::Embedded { type_, pointer });
        });
        if let Some(arguments) = arguments {
            self.within(symbol, |this| this.walk(arguments));
        }
    }

    fn base_and_arguments(&self, type_: Id) -> (Id, Option<Id>) {
        if self.shape(type_) != Shape::GenericType {
            return (type_, None);
        }
        let base = self.part(type_, Role::Type).unwrap_or(type_);
        (base, self.part(type_, Role::TypeArguments))
    }

    // ---- interfaces

    fn interface_elements(&mut self, owner: &Owner, type_: Id) {
        for element in self.children(type_) {
            if self.shape(element) == Shape::MethodElement {
                self.interface_method(owner, element);
                continue;
            }
            let mut terms = self.children(element);
            let only = terms.next().filter(|_| terms.next().is_none());
            if let Some(only) = only.filter(|only| self.shape(*only) == Shape::InterfaceType) {
                // An interface literal gives its elements directly.
                self.interface_elements(owner, only);
                continue;
            }
            let plain = only.filter(|only| self.shape(*only) != Shape::PointerType);
            let embedded = plain.and_then(|only| Some((only, self.type_reference(only)?)));
            match embedded.filter(|(_, type_)| type_.qualifier != Qualifier::Predeclared) {
                Some((only, type_)) => self.embedded_interface(only, type_),
                None => {
                    // A union, `~T` or a type Go declares: a set of types.
                    self.type_facts(owner.symbol).constraint = true;
                    self.walk(element);
                }
            }
        }
    }

    fn interface_method(&mut self, owner: &Owner, element: Id) {
        let Some(name) = self.part(element, Role::Name) else {
            return;
        };
        let data = SymbolData::InterfaceMethod {
            owner: owner.identity.clone(),
            signature: self.signature(element, &[]),
        };
        let name = self.text(name).into();
        let symbol = self.member("method", owner, name, self.span(element), data);
        self.within(symbol, |this| this.walk_signature(element, false));
    }

    fn embedded_interface(&mut self, node: Id, type_: TypeReference) {
        let (base, arguments) = self.base_and_arguments(node);
        self.link("embeds", base, LinkData::Type(type_));
        if let Some(arguments) = arguments {
            self.walk(arguments);
        }
    }

    // ---- structs without a name

    /// A struct type in the middle of a declaration or a function. With at
    /// least one field it is a symbol, so that selectors on its values find
    /// its fields.
    ///
    /// Its identity is counted within the declaration that holds it: apart
    /// for those that embed something (`struct#n`, which were symbols first)
    /// and the rest (`anon#n`). The first kind is named after the nearest
    /// declaration outside the second kind, as it was before those were
    /// symbols.
    pub(super) fn unnamed_struct(&mut self, node: Id) {
        let fields = self.fields(node);
        if fields.is_empty() {
            return self.walk_children(node);
        }
        let embeds = fields
            .iter()
            .any(|field| self.parts(*field, Role::Name).is_empty());
        let enclosing = self.enclosing_identity();
        let outer = self.outer_owner.clone();
        let around = outer.clone().unwrap_or_else(|| enclosing.clone());
        let named_after = if embeds { around.clone() } else { enclosing };
        let counter = (embeds, named_after.clone());
        let count = self.unnamed_counts.entry(counter).or_insert(0);
        *count += 1;
        let word = if embeds { "struct" } else { "anon" };
        let within_owner = format!("{named_after}.{word}#{count}");
        let prefix = format!("{}:", self.file_name);
        // An owner inside this file carries the file's name already.
        let identity = if !embeds && named_after.starts_with(&prefix) {
            within_owner
        } else {
            prefix + &within_owner
        };
        let identity = self.unique_identity(identity);
        let span = self.span(node);
        let known = identity.clone();
        self.facts.unnamed_structs.insert(span.start, known);
        let data = SymbolData::UnnamedStruct;
        let symbol = self.symbol("struct", identity.clone(), identity.clone(), span, data);
        self.contains(self.owner, symbol);
        self.outer_owner = (!embeds).then_some(around);
        let owner = Owner {
            symbol,
            identity,
            unnamed: true,
        };
        self.within(symbol, |this| this.struct_fields(&owner, node));
        self.outer_owner = outer;
    }
}
