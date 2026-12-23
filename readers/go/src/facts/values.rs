// SPDX-License-Identifier: MIT
//! Writing what is known of a value.

use super::model::{LocalType, Qualifier, TypeReference, Value, ValueId};
use super::write::Writer;

impl Writer<'_> {
    pub fn type_reference(&mut self, type_: &TypeReference) {
        let names = &self.file.names;
        self.raw("{");
        match type_.qualifier {
            Qualifier::None => {}
            Qualifier::Predeclared => {
                self.raw(r#""q":"","#);
            }
            Qualifier::Package(package) => {
                self.raw(r#""q":"#).string(names.text(package)).raw(",");
            }
        }
        self.raw(r#""n":"#).string(names.text(type_.name));
        if let Some(identity) = &type_.local {
            self.raw(r#","l":"#).string(identity);
        }
        self.raw("}");
    }

    pub fn values(&mut self, values: &[ValueId]) {
        self.list(values, |out, value| out.value(*value));
    }

    pub fn value(&mut self, value: ValueId) {
        // A value can hold another twice, and that one the next: it ends here.
        if self.json.is_full() {
            return;
        }
        let facts = self.facts;
        let names = &self.file.names;
        match &facts.values[value.0 as usize] {
            Value::Name(name) => {
                self.raw(r#"{"k":"name","n":"#).string(names.text(*name));
            }
            Value::Selector(of, name) => {
                self.raw(r#"{"k":"sel","x":"#);
                self.value(*of);
                self.raw(r#","n":"#).string(names.text(*name));
            }
            Value::Of(type_) => {
                self.raw(r#"{"k":"val","t":"#);
                self.type_reference(type_);
            }
            Value::Call {
                callee,
                index,
                builtin,
            } => {
                self.raw(r#"{"k":"call","f":"#);
                self.value(*callee);
                self.raw(r#","i":"#).number(*index);
                self.optional("b", *builtin);
            }
            Value::Instance { of, argument } => {
                self.raw(r#"{"k":"inst","x":"#);
                self.value(*of);
                self.optional("arg", *argument);
            }
            Value::Element(of) => {
                self.raw(r#"{"k":"elem","x":"#);
                self.value(*of);
            }
            Value::Key(of) => {
                self.raw(r#"{"k":"key","x":"#);
                self.value(*of);
            }
            Value::Container {
                element,
                key,
                channel,
            } => {
                self.raw(r#"{"k":"cont","e":"#);
                self.value(*element);
                self.optional("key", *key);
                self.flag("ch", *channel);
            }
            Value::Function(results) => {
                self.raw(r#"{"k":"func","r":"#);
                self.values(results);
            }
            Value::OfTypeParameter(constraint) => {
                self.raw(r#"{"k":"tval""#);
                self.constraint(constraint.as_ref());
            }
            Value::Unnamed {
                embedded,
                members,
                structure,
            } => {
                self.raw(r#"{"k":"local""#);
                if !embedded.is_empty() {
                    self.raw(r#","m":"#);
                    self.values(embedded);
                }
                if !members.is_empty() {
                    self.raw(r#","f":"#);
                    self.list(members, |out, (name, value)| {
                        out.raw(r#"{"n":"#)
                            .string(names.text(*name))
                            .raw(r#","d":"#);
                        out.value(*value);
                        out.raw("}");
                    });
                }
                // None for a type that the walk did not reach.
                let symbol = structure.and_then(|start| facts.unnamed_structs.get(&start));
                if let Some(identity) = symbol {
                    self.raw(r#","sym":"#).string(identity);
                }
            }
            Value::Opaque => {
                self.raw(r#"{"k":"opaque""#);
            }
            Value::LocalType(LocalType::Declared(identity)) => {
                self.raw(r#"{"k":"localtype","sym":"#).string(identity);
            }
            Value::LocalType(LocalType::Parameter(constraint)) => {
                self.raw(r#"{"k":"localtype","tp":true"#);
                self.constraint(constraint.as_ref());
            }
            Value::Unknown { part, stars } => {
                self.raw(r#"{"k":"unknown""#);
                if let Some(part) = part {
                    self.raw(r#","m":["#);
                    self.value(*part);
                    self.raw("]");
                }
                if *stars > 0 {
                    self.raw(r#","p":"#).number(*stars);
                }
            }
        }
        self.raw("}");
    }

    fn optional(&mut self, field: &str, value: Option<ValueId>) {
        if let Some(value) = value {
            self.raw(",").string(field).raw(":");
            self.value(value);
        }
    }

    fn constraint(&mut self, constraint: Option<&TypeReference>) {
        if let Some(constraint) = constraint {
            self.raw(r#","c":"#);
            self.type_reference(constraint);
        }
    }
}
