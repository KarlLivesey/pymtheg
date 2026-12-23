// SPDX-License-Identifier: MIT
//! Local variables: where statements declare and write them, and what a call
//! of one calls once every write has been seen (extract.ts and
//! extract-bindings.ts).

use super::Extractor;
use super::model::{LocalType, Origin, Value, ValueId, Variable, VariableId, Write};
use crate::names::{Class, Names};
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

/// A local that only ever holds a function literal, or what it copies.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum LocalCallee {
    Literal,
    Value(ValueId),
}

/// What declares a local variable.
pub(super) struct Declaration {
    pub value: ValueId,
    pub callee: Option<ValueId>,
    pub origin: Origin,
}

impl Extractor<'_> {
    // ---- declarations

    /// Declares a local variable in the innermost scope.
    pub(super) fn declare(&mut self, node: Id, declaration: Declaration) {
        let Some(name) = self.word(node) else {
            return;
        };
        if Names::class(name) == Class::Blank || !self.scopes.is_open() {
            return;
        }
        let Declaration {
            value,
            callee,
            origin,
        } = declaration;
        self.facts.variables.push(Variable {
            name,
            span: self.span(node),
            value,
            callee,
            origin,
            writes: Vec::new(),
            written_unseen: false,
        });
        let variable = VariableId(self.facts.variables.len() as u32 - 1);
        let value = self.value(Value::Variable(variable));
        self.scopes.declare(name, value);
    }

    pub(super) fn declare_parameter(&mut self, name: Id, value: ValueId) {
        let declaration = Declaration {
            value,
            callee: None,
            origin: Origin::Parameter,
        };
        self.declare(name, declaration);
    }

    fn declare_initialized(&mut self, name: Id, value: ValueId) {
        let declaration = Declaration {
            value,
            callee: None,
            origin: Origin::Initialized { literal: false },
        };
        self.declare(name, declaration);
    }

    /// A local type is in scope from its declaration on, hides outer names
    /// and is a type of its own for each declaration.
    pub(super) fn local_type_declaration(&mut self, spec: Id) {
        let Some(node) = self.part(spec, Role::Name) else {
            return;
        };
        let around = self.enclosing_identity();
        let written = format!("{}:{around}.{}", self.file_name, self.text(node));
        let identity = self.unique_identity(written);
        let type_ = LocalType::Declared(identity.clone());
        let value = self.value(Value::LocalType(type_));
        if let Some(name) = self.word(node).filter(|_| self.scopes.is_open())
            && Names::class(name) != Class::Blank
        {
            self.scopes.declare(name, value);
        }
        self.type_declaration(spec, Some(identity));
    }

    // ---- statements

    pub(super) fn local_variable(&self, node: Id) -> Option<VariableId> {
        self.variable(self.scopes.find(self.name(node)?))
    }

    /// An assignment of a value that cannot be known.
    pub(super) fn assign_unseen(&mut self, target: Id) {
        match self.local_variable(target) {
            Some(variable) => self.write(variable, None),
            None => self.walk(target),
        }
    }

    /// Whether the value for the name at `index` is a function literal.
    fn assigns_literal(&self, values: &[Id], names: usize, index: usize) -> bool {
        values.len() == names && self.shape(values[index]) == Shape::FunctionLiteral
    }

    pub(super) fn walk_short_declaration(&mut self, node: Id) {
        let names = self.listed(node, Role::Left);
        let values = self.listed(node, Role::Right);
        for value in &values {
            self.walk(*value);
        }
        let described = self.declared_values(names.len(), None, &values);
        let callees = self.hidden_callees(&values, &described, None);
        for (index, target) in names.iter().enumerate() {
            let Some(name) = self.name(*target) else {
                continue;
            };
            let literal = self.assigns_literal(&values, names.len(), index);
            let value = described[index];
            // `a, err := …` writes the `err` this scope already has.
            match self.variable(self.scopes.find_innermost(name)) {
                Some(variable) => self.write(variable, Some(Write { value, literal })),
                None => self.declare(
                    *target,
                    Declaration {
                        value,
                        callee: callees.get(index).copied().flatten(),
                        origin: Origin::Initialized { literal },
                    },
                ),
            }
        }
    }

    pub(super) fn walk_assignment(&mut self, node: Id) {
        let targets = self.listed(node, Role::Left);
        let values = self.listed(node, Role::Right);
        for value in &values {
            self.walk(*value);
        }
        if self.tree.node(node).mark != Some(Kind::Assign) {
            for target in targets {
                self.assign_unseen(target);
            }
            return;
        }
        let described = self.declared_values(targets.len(), None, &values);
        for (index, target) in targets.iter().enumerate() {
            let literal = self.assigns_literal(&values, targets.len(), index);
            let value = described[index];
            match self.local_variable(*target) {
                Some(variable) => self.write(variable, Some(Write { value, literal })),
                None => self.walk(*target),
            }
        }
    }

    pub(super) fn walk_local_values(&mut self, spec: Id) {
        let names = self.parts(spec, Role::Name);
        let type_ = self.part(spec, Role::Type);
        let values = self.listed(spec, Role::Value);
        for part in type_.iter().chain(&values) {
            self.walk(*part);
        }
        let described = self.declared_values(names.len(), type_, &values);
        let callees = self.hidden_callees(&values, &described, type_);
        let of_function = type_.is_none_or(|type_| self.shape(type_) == Shape::FunctionType);
        for (index, name) in names.iter().enumerate() {
            let literal = self.assigns_literal(&values, names.len(), index);
            let origin = if !of_function {
                Origin::NamedType
            } else if values.is_empty() {
                Origin::Zero
            } else {
                Origin::Initialized { literal }
            };
            let declaration = Declaration {
                value: described[index],
                callee: callees.get(index).copied().flatten(),
                origin,
            };
            self.declare(*name, declaration);
        }
    }

    pub(super) fn walk_range_or_receive(&mut self, node: Id) {
        let ranges = self.shape(node) == Shape::RangeClause;
        let source = match self.part(node, Role::Right) {
            Some(right) => {
                self.walk(right);
                self.describe(right)
            }
            None => self.value(Value::UNKNOWN),
        };
        let targets = self.listed(node, Role::Left);
        for (index, target) in targets.iter().enumerate() {
            if self.name(*target).is_none() {
                self.walk(*target);
                continue;
            }
            // A range gives a key and then an element.
            let value = match (ranges, index) {
                (false, _) => source,
                (true, 0) => self.value(Value::Key(source)),
                (true, _) => self.value(Value::Element(source)),
            };
            if self.tree.node(node).mark == Some(Kind::Define) {
                self.declare_initialized(*target, value);
            } else {
                self.assign_unseen(*target);
            }
        }
    }

    /// The variable of a type switch has its clause's type when that names
    /// one, else the type of the switched value.
    pub(super) fn walk_type_switch(&mut self, node: Id) {
        self.walk_part(node, Role::Initializer);
        self.walk_part(node, Role::Value);
        let names = self.listed(node, Role::Alias);
        let switched = match self.part(node, Role::Value) {
            Some(value) => self.describe(value),
            None => self.value(Value::UNKNOWN),
        };
        for clause in self.children(node) {
            if !matches!(self.shape(clause), Shape::TypeCase | Shape::DefaultCase) {
                continue;
            }
            let types = self.parts(clause, Role::Type);
            self.scoped(|this| {
                for type_ in &types {
                    this.walk(*type_);
                }
                let value = match types[..] {
                    [only] if !this.is_word(only, "nil") => this.value_of_type(only),
                    _ => switched,
                };
                for name in &names {
                    if this.name(*name).is_some() {
                        this.declare_initialized(*name, value);
                    }
                }
                let tree = this.tree;
                for child in tree.children(clause) {
                    if tree.node(child).role != Role::Type {
                        this.walk(child);
                    }
                }
            });
        }
    }

    // ---- what a call of a local calls

    /// What a call of each declared name calls, where its value does not
    /// say: an explicit function type hides it, and `f[T]` may be a function
    /// or an element.
    fn hidden_callees(
        &mut self,
        values: &[Id],
        described: &[ValueId],
        type_: Option<Id>,
    ) -> Vec<Option<ValueId>> {
        let of_function = type_.is_some_and(|type_| self.shape(type_) == Shape::FunctionType);
        if values.len() != described.len() || (type_.is_some() && !of_function) {
            return Vec::new();
        }
        let pairs = values.iter().zip(described);
        pairs
            .map(|(value, described)| self.hidden_callee(*value, *described, of_function))
            .collect()
    }

    fn hidden_callee(&mut self, node: Id, value: ValueId, of_function: bool) -> Option<ValueId> {
        let shape = self.shape(node);
        if shape == Shape::TypeInstantiation {
            return self.conversion(self.part(node, Role::Type)?, Some(node));
        }
        let value = if of_function {
            self.describe(node)
        } else {
            value
        };
        if shape == Shape::IndexExpression
            && let Value::Element(of) = *self.read_value(value)
        {
            let of_name = match self.read_value(of) {
                Value::Name(_) => true,
                Value::Selector(package, _) => {
                    matches!(self.read_value(*package), Value::Name(_))
                }
                _ => false,
            };
            if of_name {
                return Some(self.indexed(of, self.part(node, Role::Index)));
            }
        }
        of_function.then_some(value)
    }

    pub(super) fn is_written(&self, variable: VariableId) -> bool {
        let variable = &self.facts.variables[variable.0 as usize];
        !variable.writes.is_empty() || variable.written_unseen
    }

    /// What a call of a local calls. A variable is followed to what it
    /// copies only while nothing is ever written to it: an address taken, or
    /// a method of a named function type, can hide a write.
    pub(super) fn local_callee(&self, variable: VariableId) -> Option<LocalCallee> {
        let mut at = variable;
        let mut hidden = false;
        loop {
            let current = &self.facts.variables[at.0 as usize];
            if current.written_unseen {
                return None;
            }
            let literal = match current.origin {
                Origin::Parameter | Origin::NamedType => return None,
                // One assignment proves a function that calls itself, but a
                // copy could have been made before it.
                Origin::Zero => {
                    let [only] = &current.writes[..] else {
                        return None;
                    };
                    let proven = only.literal && at == variable;
                    return proven.then_some(LocalCallee::Literal);
                }
                Origin::Initialized { literal } => literal,
            };
            if !current.writes.is_empty() {
                return None;
            }
            if literal {
                return Some(LocalCallee::Literal);
            }
            hidden |= current.callee.is_some();
            let value = current.callee.unwrap_or(current.value);
            match self.read_value(value) {
                Value::Variable(next) => at = *next,
                Value::Name(_) | Value::Selector(..) | Value::Instance { .. } if hidden => {
                    return Some(LocalCallee::Value(value));
                }
                _ => return None,
            }
        }
    }
}
