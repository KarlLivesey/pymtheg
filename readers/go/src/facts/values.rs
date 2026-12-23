// SPDX-License-Identifier: MIT
//! Writing what is known of a value. This is where a local variable is
//! replaced by its values, now that every write to it has been seen.

use std::collections::HashSet;

use super::model::{LocalType, Qualifier, TypeReference, Value, ValueId, VariableId};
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

    pub fn value(&mut self, value: ValueId) {
        self.value_within(value, &mut Vec::new());
    }

    pub fn values(&mut self, values: &[ValueId]) {
        self.values_within(values, &mut Vec::new());
    }

    fn values_within(&mut self, values: &[ValueId], within: &mut Vec<VariableId>) {
        self.list(values, |out, value| out.value_within(*value, within));
    }

    /// A value, with each local variable replaced by what is known of it.
    /// `within` holds the variables being replaced around this place.
    fn value_within(&mut self, value: ValueId, within: &mut Vec<VariableId>) {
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
                self.value_within(*of, within);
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
                self.value_within(*callee, within);
                self.raw(r#","i":"#).number(*index);
                self.optional("b", *builtin, within);
            }
            Value::Instance { of, argument } => {
                self.raw(r#"{"k":"inst","x":"#);
                self.value_within(*of, within);
                self.optional("arg", *argument, within);
            }
            Value::Element(of) => {
                self.raw(r#"{"k":"elem","x":"#);
                self.value_within(*of, within);
            }
            Value::Key(of) => {
                self.raw(r#"{"k":"key","x":"#);
                self.value_within(*of, within);
            }
            Value::Container {
                element,
                key,
                channel,
            } => {
                self.raw(r#"{"k":"cont","e":"#);
                self.value_within(*element, within);
                self.optional("key", *key, within);
                self.flag("ch", *channel);
            }
            Value::Function(results) => {
                self.raw(r#"{"k":"func","r":"#);
                self.values_within(results, within);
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
                    self.values_within(embedded, within);
                }
                if !members.is_empty() {
                    self.raw(r#","f":"#);
                    self.list(members, |out, (name, value)| {
                        out.raw(r#"{"n":"#)
                            .string(names.text(*name))
                            .raw(r#","d":"#);
                        out.value_within(*value, within);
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
                    self.value_within(*part, within);
                    self.raw("]");
                }
                if *stars > 0 {
                    self.raw(r#","p":"#).number(*stars);
                }
            }
            Value::Variable(variable) => return self.variable(*variable, within),
        }
        self.raw("}");
    }

    fn optional(&mut self, field: &str, value: Option<ValueId>, within: &mut Vec<VariableId>) {
        if let Some(value) = value {
            self.raw(",").string(field).raw(":");
            self.value_within(value, within);
        }
    }

    fn constraint(&mut self, constraint: Option<&TypeReference>) {
        if let Some(constraint) = constraint {
            self.raw(r#","c":"#);
            self.type_reference(constraint);
        }
    }

    /// A variable that nothing writes is its value. Of another, its value
    /// gives the static type, and with every write known the ones it can
    /// hold follow.
    fn variable(&mut self, id: VariableId, within: &mut Vec<VariableId>) {
        // Deeper chains, and variables that hold each other, are unevident.
        const DEEPEST: usize = 6;
        if within.contains(&id) || within.len() > DEEPEST {
            self.raw(r#"{"k":"local"}"#);
            return;
        }
        let variable = &self.facts.variables[id.0 as usize];
        within.push(id);
        if variable.writes.is_empty() && !variable.written_unseen {
            self.value_within(variable.value, within);
        } else {
            self.raw(r#"{"k":"var","d":"#);
            let start = self.json.place();
            self.value_within(variable.value, within);
            if !variable.written_unseen {
                let value = start..self.json.place();
                self.raw(r#","alts":["#).repeat(value);
                for write in self.distinct_writes(id) {
                    self.raw(",");
                    self.value_within(write, within);
                }
                self.raw("]");
            }
            self.raw("}");
        }
        within.pop();
    }

    /// The written values that differ from the declared one and from each
    /// other. Generated parsers assign the same expression thousands of
    /// times.
    fn distinct_writes(&self, variable: VariableId) -> Vec<ValueId> {
        let variable = &self.facts.variables[variable.0 as usize];
        let mut seen = HashSet::from([self.identity(variable.value)]);
        let writes = variable.writes.iter().map(|write| write.value);
        writes
            .filter(|value| seen.insert(self.identity(*value)))
            .collect()
    }

    /// A text that is the same for equal values. A variable is equal only to
    /// itself, and so is what a builtin gives.
    fn identity(&self, value: ValueId) -> String {
        let of = |value: &ValueId| self.identity(*value);
        let all = |values: &[ValueId]| values.iter().map(of).collect::<Vec<_>>().join(",");
        match &self.facts.values[value.0 as usize] {
            Value::Selector(of_value, name) => format!("({}).{name:?}", of(of_value)),
            Value::Call {
                callee,
                index,
                builtin,
            } => format!("({})#{index}{builtin:?}", of(callee)),
            Value::Instance { of: base, argument } => {
                format!("({})[{:?}]", of(base), argument.as_ref().map(of))
            }
            Value::Element(of_value) => format!("elem({})", of(of_value)),
            Value::Key(of_value) => format!("key({})", of(of_value)),
            Value::Container {
                element,
                key,
                channel,
            } => format!("[{:?}]({}){channel}", key.as_ref().map(of), of(element)),
            Value::Function(results) => format!("func({})", all(results)),
            Value::Unnamed {
                embedded,
                members,
                structure,
            } => {
                let members = members.iter();
                let members = members.map(|(name, value)| format!("{name:?}:{}", of(value)));
                let members = members.collect::<Vec<_>>().join(",");
                format!("{{{};{members};{structure:?}}}", all(embedded))
            }
            Value::Unknown { part, stars } => {
                format!("?{stars}({:?})", part.as_ref().map(of))
            }
            plain => format!("{plain:?}"),
        }
    }
}
