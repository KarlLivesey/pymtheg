// SPDX-License-Identifier: MIT
//! Written types: the named type one comes to, and what is known of a value
//! of it (extract-types.ts).

use super::model::{LocalType, Qualifier, TypeReference, Value, ValueId};
use super::{DEEPEST_VALUE, Extractor};
use crate::names::{Class, Names};
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    /// The named type of `T`, `*T`, `p.T` or `G[int]`; none for a type
    /// without a name and for a type parameter.
    pub(super) fn type_reference(&self, type_: Id) -> Option<TypeReference> {
        let mut named = type_;
        if self.shape(named) == Shape::PointerType {
            named = self.first(named)?;
        }
        if self.shape(named) == Shape::GenericType {
            named = self.part(named, Role::Type)?;
        }
        match self.shape(named) {
            Shape::TypeName => {
                let name = self.word(named)?;
                let (qualifier, local) = if self.scopes.find(name).is_some() {
                    let Some(LocalType::Declared(identity)) = self.local_type(name) else {
                        return None;
                    };
                    (Qualifier::None, Some(identity.clone()))
                } else if Names::class(name) == Class::Type {
                    (Qualifier::Predeclared, None)
                } else {
                    (Qualifier::None, None)
                };
                Some(TypeReference {
                    qualifier,
                    name,
                    local,
                })
            }
            Shape::QualifiedType => Some(TypeReference {
                qualifier: Qualifier::Package(self.word(self.part(named, Role::Package)?)?),
                name: self.word(self.part(named, Role::Name)?)?,
                local: None,
            }),
            _ => None,
        }
    }

    /// What is known of a value of the written type.
    pub(super) fn value_of_type(&mut self, type_: Id) -> ValueId {
        self.value_of(Some(type_), 0)
    }

    /// `depth` counts the types around this one.
    fn value_of(&mut self, type_: Option<Id>, depth: usize) -> ValueId {
        let Some(type_) = type_.filter(|_| depth < DEEPEST_VALUE) else {
            return self.value(Value::UNEVIDENT);
        };
        let depth = depth + 1;
        let value = match self.shape(type_) {
            Shape::PointerType => return self.value_of(self.first(type_), depth),
            // How a generic type is instantiated is not kept.
            Shape::GenericType => return self.value_of(self.part(type_, Role::Type), depth),
            Shape::TypeName => self.value_of_named(type_),
            Shape::QualifiedType => self
                .type_reference(type_)
                .map_or(Value::UNEVIDENT, Value::Of),
            Shape::SliceType | Shape::ArrayType | Shape::ImplicitLengthArrayType => {
                Value::Container {
                    element: self.value_of(self.part(type_, Role::Element), depth),
                    key: None,
                    channel: false,
                }
            }
            Shape::MapType => Value::Container {
                element: self.value_of(self.part(type_, Role::Value), depth),
                key: Some(self.value_of(self.part(type_, Role::Key), depth)),
                channel: false,
            },
            Shape::ChannelType => Value::Container {
                element: self.value_of(self.part(type_, Role::Value), depth),
                key: None,
                channel: true,
            },
            Shape::FunctionType => {
                Value::Function(self.results_within(self.part(type_, Role::Result), depth))
            }
            Shape::StructType => self.value_of_struct(type_, depth),
            Shape::InterfaceType => self.value_of_interface(type_, depth),
            _ => Value::UNEVIDENT,
        };
        self.value(value)
    }

    fn value_of_named(&self, type_: Id) -> Value {
        let Some(name) = self.word(type_) else {
            return Value::UNEVIDENT;
        };
        match self.local_type(name) {
            Some(LocalType::Parameter(constraint)) => Value::OfTypeParameter(constraint.clone()),
            _ => self
                .type_reference(type_)
                .map_or(Value::UNEVIDENT, Value::Of),
        }
    }

    fn value_of_struct(&mut self, type_: Id, depth: usize) -> Value {
        let (mut embedded, mut members) = (Vec::new(), Vec::new());
        for field in self.fields(type_) {
            let Some(field_type) = self.part(field, Role::Type) else {
                continue;
            };
            let names = self.parts(field, Role::Name);
            if names.is_empty() {
                self.mentioned(field_type, &mut embedded);
                continue;
            }
            let value = self.value_of(Some(field_type), depth);
            let names = names.into_iter().filter_map(|name| self.word(name));
            members.extend(names.map(|name| (name, value)));
        }
        let start = self.span(type_).start;
        let structure = (!embedded.is_empty() || !members.is_empty()).then_some(start);
        Value::Unnamed {
            embedded,
            members,
            structure,
        }
    }

    fn value_of_interface(&mut self, type_: Id, depth: usize) -> Value {
        let (mut embedded, mut members) = (Vec::new(), Vec::new());
        for element in self.children(type_) {
            if self.shape(element) != Shape::MethodElement {
                self.mentioned(element, &mut embedded);
                continue;
            }
            let results = self.results_within(self.part(element, Role::Result), depth);
            let method = self.value(Value::Function(results));
            let name = self.part(element, Role::Name);
            members.extend(
                name.and_then(|name| self.word(name))
                    .map(|name| (name, method)),
            );
        }
        Value::Unnamed {
            embedded,
            members,
            structure: None,
        }
    }

    /// A struct type's field declarations.
    pub(super) fn fields(&self, type_: Id) -> Vec<Id> {
        self.entries(self.first(type_))
    }

    /// Adds every named type written inside a type, as a value of it. Some
    /// generated types mention thousands: 64 of one type are kept.
    fn mentioned(&mut self, type_: Id, found: &mut Vec<ValueId>) {
        let most = found.len() + 64;
        let mut unread = vec![type_];
        while let Some(node) = unread.pop() {
            if found.len() >= most {
                return;
            }
            if !matches!(self.shape(node), Shape::QualifiedType | Shape::TypeName) {
                unread.extend(self.tree.children(node));
                continue;
            }
            if let Some(type_) = self
                .type_reference(node)
                .filter(|type_| type_.qualifier != Qualifier::Predeclared)
            {
                found.push(self.value(Value::Of(type_)));
            }
        }
    }

    /// What is known of each result a signature declares.
    pub(super) fn results(&mut self, result: Option<Id>) -> Vec<ValueId> {
        self.results_within(result, 0)
    }

    fn results_within(&mut self, result: Option<Id>, depth: usize) -> Vec<ValueId> {
        let Some(result) = result else {
            return Vec::new();
        };
        if self.shape(result) != Shape::ParameterList {
            return vec![self.value_of(Some(result), depth)];
        }
        let mut values = Vec::new();
        for entry in self.children(result) {
            let value = self.value_of(self.part(entry, Role::Type), depth);
            let count = self.parts(entry, Role::Name).len().max(1);
            values.extend(std::iter::repeat_n(value, count));
        }
        values
    }
}
