// SPDX-License-Identifier: MIT
//! A written type as a term, for Go's type identity when links are resolved
//! (`TypeTerm` in model.ts). Nothing in one is settled later, so a term is
//! written as JSON at once. What cannot be said exactly is unknown, never a
//! guess.

use super::json::Json;
use super::model::LocalType;
use super::{DEEPEST_VALUE, Extractor};
use crate::names::{Class, Names};
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

const UNKNOWN: &str = r#"{"k":"u"}"#;

/// A type has a part that no term can say, so it has no term either.
struct Unsayable;

impl Extractor<'_> {
    /// A signature: its types in order, without names, one for each name of
    /// a group.
    pub(super) fn function_term(&mut self, parameters: Option<Id>, result: Option<Id>) -> String {
        let mut out = Json::up_to(self.most);
        self.write_function(&mut out, parameters, result, 0);
        self.measured(out)
    }

    pub(super) fn type_term(&mut self, type_: Id) -> String {
        let mut out = Json::up_to(self.most);
        self.write_term(&mut out, Some(type_), 0);
        self.measured(out)
    }

    /// A finished term, when all of them together do not say too much.
    fn measured(&mut self, term: Json) -> String {
        self.terms += term.place();
        self.too_large |= term.is_full() || self.terms > self.most;
        if self.too_large {
            return UNKNOWN.to_owned();
        }
        term.into_string()
    }

    fn write_function(
        &self,
        out: &mut Json,
        parameters: Option<Id>,
        result: Option<Id>,
        depth: usize,
    ) {
        out.raw(r#"{"k":"fn","p":["#);
        let variadic = parameters.is_some_and(|list| self.write_entries(out, list, depth));
        out.raw(r#"],"r":["#);
        match result {
            Some(list) if self.shape(list) == Shape::ParameterList => {
                self.write_entries(out, list, depth);
            }
            Some(_) => self.write_term(out, result, depth + 1),
            None => {}
        }
        out.raw("]");
        if variadic {
            out.raw(r#","v":true"#);
        }
        out.raw("}");
    }

    /// The types of a parameter list; whether the last is variadic.
    fn write_entries(&self, out: &mut Json, list: Id, depth: usize) -> bool {
        let mut some_variadic = false;
        for (index, entry) in self.children(list).enumerate() {
            out.comma(index);
            let variadic = self.shape(entry) == Shape::VariadicParameterDeclaration;
            some_variadic |= variadic;
            let start = out.place();
            if variadic {
                out.raw(r#"{"k":"sl","e":"#);
            }
            self.write_term(out, self.part(entry, Role::Type), depth + 1);
            if variadic {
                out.raw("}");
            }
            let end = out.place();
            for _ in 1..self.parts(entry, Role::Name).len() {
                out.raw(",");
                out.repeat(start..end);
            }
        }
        some_variadic
    }

    fn write_term(&self, out: &mut Json, type_: Option<Id>, depth: usize) {
        if out.is_full() || self.too_large {
            return;
        }
        let start = out.place();
        let written = match type_ {
            Some(type_) if depth <= DEEPEST_VALUE => self.write_known(out, type_, depth),
            _ => Err(Unsayable),
        };
        if written.is_err() {
            out.truncate(start);
            out.raw(UNKNOWN);
        }
    }

    fn write_known(&self, out: &mut Json, type_: Id, depth: usize) -> Result<(), Unsayable> {
        // `{"k":KIND,ROLE:part,...}`
        let parts = |out: &mut Json, opening: &str, parts: &[(&str, Option<Id>)]| {
            out.raw(opening);
            for (name, part) in parts {
                out.raw(name);
                self.write_term(out, *part, depth + 1);
            }
            out.raw("}");
        };
        let element = (r#","e":"#, self.part(type_, Role::Element));
        let value = (r#","e":"#, self.part(type_, Role::Value));
        match self.shape(type_) {
            Shape::TypeName => return self.write_type_name(out, type_),
            Shape::QualifiedType => {
                let text = |role| self.part(type_, role).map_or("", |part| self.text(part));
                out.raw(r#"{"k":"n","q":"#).string(text(Role::Package));
                out.raw(r#","n":"#).string(text(Role::Name)).raw("}");
            }
            Shape::GenericType => return self.write_generic(out, type_, depth),
            Shape::PointerType => {
                parts(out, r#"{"k":"ptr""#, &[(r#","e":"#, self.first(type_))]);
            }
            Shape::SliceType => parts(out, r#"{"k":"sl""#, &[element]),
            Shape::ArrayType => {
                let length = self.part(type_, Role::Length);
                let length = length.and_then(|length| self.integer(length));
                let length = length.map_or("null".to_owned(), |length| format!("\"{length}\""));
                parts(out, &format!(r#"{{"k":"ar","len":{length}"#), &[element]);
            }
            Shape::MapType => {
                let key = (r#","key":"#, self.part(type_, Role::Key));
                parts(out, r#"{"k":"map""#, &[key, value]);
            }
            Shape::ChannelType => {
                let opening = match self.tree.node(type_).mark {
                    Some(Kind::Arrow) => r#"{"k":"ch","d":"r""#,
                    Some(_) => r#"{"k":"ch","d":"s""#,
                    None => r#"{"k":"ch","d":"b""#,
                };
                parts(out, opening, &[value]);
            }
            Shape::FunctionType => {
                let parameters = self.part(type_, Role::Parameters);
                self.write_function(out, parameters, self.part(type_, Role::Result), depth + 1);
            }
            Shape::StructType => self.write_struct(out, type_, depth),
            Shape::InterfaceType => return self.write_interface(out, type_, depth),
            _ => return Err(Unsayable),
        }
        Ok(())
    }

    fn write_type_name(&self, out: &mut Json, type_: Id) -> Result<(), Unsayable> {
        let name = self.word(type_).ok_or(Unsayable)?;
        if self.scopes.find(name).is_some() {
            // A type parameter, or another local, is never compared.
            let Some(LocalType::Declared(identity)) = self.local_type(name) else {
                return Err(Unsayable);
            };
            out.raw(r#"{"k":"l","s":"#).string(identity).raw("}");
            return Ok(());
        }
        out.raw(r#"{"k":"n","n":"#).string(self.names.text(name));
        if Names::class(name) == Class::Type {
            out.raw(r#","p":true"#);
        }
        out.raw("}");
        Ok(())
    }

    fn write_generic(&self, out: &mut Json, type_: Id, depth: usize) -> Result<(), Unsayable> {
        let base = self.part(type_, Role::Type).ok_or(Unsayable)?;
        let of_function = self.word(base).and_then(|name| self.scopes.find(name));
        if of_function.is_some() || depth == DEEPEST_VALUE {
            return Err(Unsayable);
        }
        self.write_term(out, Some(base), depth + 1);
        // The arguments join the name's own term.
        out.truncate(out.place() - 1);
        out.raw(r#","a":["#);
        let arguments = self.part(type_, Role::TypeArguments);
        let arguments = arguments.map(|list| self.children(list));
        for (index, argument) in arguments.into_iter().flatten().enumerate() {
            out.comma(index);
            self.write_term(out, self.first(argument), depth + 1);
        }
        out.raw("]}");
        Ok(())
    }

    fn write_struct(&self, out: &mut Json, type_: Id, depth: usize) {
        out.raw(r#"{"k":"st","f":["#);
        let mut count = 0;
        for field in self.fields(type_) {
            let field_type = self.part(field, Role::Type);
            let tag = self.part(field, Role::Tag);
            let tag = tag.map_or(Some(String::new()), |tag| tag_value(self.text(tag)));
            let names = self.parts(field, Role::Name);
            let pointer = self.tree.node(field).mark == Some(Kind::Star);
            let embedded = names.is_empty();
            let names = if embedded {
                vec![field_type.map_or("", |type_| self.embedded_name(type_))]
            } else {
                names.into_iter().map(|name| self.text(name)).collect()
            };
            let mut term = None;
            for name in names {
                out.comma(count);
                count += 1;
                out.raw(r#"{"n":"#).string(name);
                out.raw(if embedded {
                    r#","x":true,"t":"#
                } else {
                    r#","t":"#
                });
                let start = out.place();
                if let Some(term) = term.clone() {
                    out.repeat(term);
                } else {
                    if pointer {
                        out.raw(r#"{"k":"ptr","e":"#);
                    }
                    self.write_term(out, field_type, depth + 1);
                    if pointer {
                        out.raw("}");
                    }
                    term = Some(start..out.place());
                }
                out.raw(r#","g":"#);
                match &tag {
                    Some(tag) => out.string(tag),
                    None => out.raw("null"),
                };
                out.raw("}");
            }
        }
        out.raw("]}");
    }

    /// The name of an embedded field: its type's, without the package.
    fn embedded_name(&self, type_: Id) -> &str {
        let inner = match self.shape(type_) {
            Shape::GenericType => self.part(type_, Role::Type),
            Shape::QualifiedType => self.part(type_, Role::Name),
            _ => return self.text(type_),
        };
        inner.map_or("", |inner| self.embedded_name(inner))
    }

    fn write_interface(&self, out: &mut Json, type_: Id, depth: usize) -> Result<(), Unsayable> {
        let (methods, embedded): (Vec<Id>, Vec<Id>) = self
            .children(type_)
            .partition(|element| self.shape(*element) == Shape::MethodElement);
        out.raw(r#"{"k":"if","m":["#);
        for (index, method) in methods.into_iter().enumerate() {
            out.comma(index);
            let name = self.part(method, Role::Name).ok_or(Unsayable)?;
            out.raw(r#"{"n":"#).string(self.text(name)).raw(r#","s":"#);
            let parameters = self.part(method, Role::Parameters);
            self.write_function(out, parameters, self.part(method, Role::Result), depth + 1);
            out.raw("}");
        }
        out.raw(r#"],"e":["#);
        for (index, element) in embedded.into_iter().enumerate() {
            out.comma(index);
            let mut terms = self.children(element);
            // A union or `~T` makes a set of types, which is not compared.
            let (Some(only), None) = (terms.next(), terms.next()) else {
                return Err(Unsayable);
            };
            if self.shape(only) == Shape::NegatedType {
                return Err(Unsayable);
            }
            self.write_term(out, Some(only), depth + 1);
        }
        out.raw("]}");
        Ok(())
    }

    /// An integer literal in decimal; none for any other length, which is
    /// not worked out, and for one past 128 bits.
    fn integer(&self, node: Id) -> Option<u128> {
        if self.shape(node) != Shape::IntegerLiteral {
            return None;
        }
        let digits = self.text(node).replace('_', "").to_lowercase();
        let (digits, base) = match digits.as_bytes() {
            [b'0', b'x', ..] => (&digits[2..], 16),
            [b'0', b'o', ..] => (&digits[2..], 8),
            [b'0', b'b', ..] => (&digits[2..], 2),
            [b'0', _, ..] => (&digits[1..], 8),
            _ => (&digits[..], 10),
        };
        u128::from_str_radix(digits, base).ok()
    }
}

/// A field tag's value; none when it holds an escape that is not decoded.
fn tag_value(literal: &str) -> Option<String> {
    let inside = &literal[1..literal.len() - 1];
    if literal.starts_with('`') {
        return Some(inside.replace('\r', ""));
    }
    let mut value = String::new();
    let mut characters = inside.chars();
    while let Some(character) = characters.next() {
        value.push(match character {
            '\\' => match characters.next()? {
                'n' => '\n',
                't' => '\t',
                quoted @ ('"' | '\\') => quoted,
                _ => return None,
            },
            // The reader before this one decoded tags as JSON strings.
            control if control < ' ' => return None,
            other => other,
        });
    }
    Some(value)
}
