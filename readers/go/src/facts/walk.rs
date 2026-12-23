// SPDX-License-Identifier: MIT
//! The walk through bodies and initial values for calls, references and
//! local scopes (extract.ts).

use super::model::{
    Expression, LinkData, PredeclaredUse, Qualifier, TypeReference, Value, ValueId,
};
use super::{DEEPEST_WALK, Extractor};
use crate::names::{Class, Name, Names};
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    pub(super) fn walk(&mut self, node: Id) {
        if self.depth == DEEPEST_WALK {
            self.too_deep.get_or_insert(self.tree.node(node).into());
            return;
        }
        self.depth += 1;
        self.walk_here(node);
        self.depth -= 1;
    }

    pub(super) fn walk_children(&mut self, node: Id) {
        let tree = self.tree;
        for child in tree.children(node) {
            self.walk(child);
        }
    }

    pub(super) fn walk_part(&mut self, node: Id, role: Role) {
        if let Some(part) = self.part(node, role) {
            self.walk(part);
        }
    }

    fn walk_here(&mut self, node: Id) {
        match self.shape(node) {
            Shape::Block
            | Shape::ForStatement
            | Shape::IfStatement
            | Shape::ExpressionSwitch
            | Shape::SelectStatement
            | Shape::ExpressionCase
            | Shape::TypeCase
            | Shape::DefaultCase
            | Shape::CommunicationCase => self.scoped(|this| this.walk_children(node)),
            Shape::BinaryExpression => self.walk_binary(node),
            Shape::ShortVarDeclaration => self.walk_short_declaration(node),
            Shape::AssignmentStatement => self.walk_assignment(node),
            Shape::IncrementStatement | Shape::DecrementStatement => {
                if let Some(operand) = self.first(node) {
                    self.assign_unseen(operand);
                }
            }
            Shape::UnaryExpression => {
                // The address is out: anything can write the variable.
                if self.tree.node(node).mark == Some(Kind::And)
                    && let Some(operand) = self.part(node, Role::Operand)
                    && let Some(variable) = self.local_variable(operand)
                {
                    self.write(variable, None);
                }
                self.walk_children(node);
            }
            Shape::RangeClause | Shape::ReceiveStatement => self.walk_range_or_receive(node),
            Shape::TypeSwitch => self.scoped(|this| this.walk_type_switch(node)),
            Shape::VarDeclaration | Shape::ConstDeclaration => {
                for spec in self.value_specs(node) {
                    self.walk_local_values(spec);
                }
            }
            Shape::TypeDeclaration => {
                for spec in self.children(node) {
                    self.local_type_declaration(spec);
                }
            }
            Shape::StructType => self.unnamed_struct(node),
            Shape::FunctionType | Shape::MethodElement => self.walk_signature(node, false),
            Shape::FunctionLiteral => {
                let returns = self.returns.take();
                self.scoped(|this| {
                    this.walk_signature(node, true);
                    if let Some(body) = this.wanted_body(node) {
                        this.walk_children(body);
                    }
                });
                self.returns = returns;
            }
            Shape::ReturnStatement => {
                let values = self.returned_values(node);
                if let Some(returns) = &mut self.returns {
                    returns.push(values);
                }
                self.walk_children(node);
            }
            Shape::FieldDeclaration => self.walk_part(node, Role::Type),
            Shape::KeyedElement => self.walk_keyed(node),
            Shape::CallExpression => self.walk_call(node),
            Shape::TypeConversion => self.walk_conversion(node),
            Shape::SelectorExpression => self.walk_selector(node),
            Shape::Identifier => self.walk_identifier(node),
            Shape::TypeName => self.walk_type_name(node),
            Shape::QualifiedType => {
                if let Some(type_) = self.type_reference(node) {
                    self.link("references", node, LinkData::Type(type_));
                }
            }
            _ => self.walk_children(node),
        }
    }

    /// Generated files join thousands of string pieces with `+`, each one
    /// level deeper in the tree. Such a chain is walked at one level.
    fn walk_binary(&mut self, node: Id) {
        let mut chain = vec![node];
        while let Some(last) = chain.last()
            && self.adds_text(*last)
            && let Some(left) = self.tree.child(*last, Role::Left)
        {
            chain.push(left);
        }
        if let Some(innermost) = chain.pop() {
            self.walk_children(innermost);
        }
        for outer in chain.into_iter().rev() {
            if let Some(right) = self.tree.child(outer, Role::Right) {
                self.walk(right);
            }
        }
    }

    /// Whether this is `a + b + "text"`.
    fn adds_text(&self, node: Id) -> bool {
        let is_sum = |node: Id| {
            self.shape(node) == Shape::BinaryExpression
                && self.tree.node(node).mark == Some(Kind::Plus)
        };
        let part = |role| self.tree.child(node, role);
        is_sum(node)
            && part(Role::Left).is_some_and(is_sum)
            && part(Role::Right).is_some_and(|right| {
                matches!(
                    self.shape(right),
                    Shape::StringLiteral | Shape::RawStringLiteral
                )
            })
    }

    /// The expressions of a list, such as one side of an assignment.
    pub(super) fn listed(&self, node: Id, role: Role) -> Vec<Id> {
        self.entries(self.part(node, role))
    }

    /// What is known of each declared name's value: from the written type,
    /// its own value, or its place among the results of one call.
    pub(super) fn declared_values(
        &mut self,
        names: usize,
        type_: Option<Id>,
        values: &[Id],
    ) -> Vec<ValueId> {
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

    // ---- calls and references

    fn walk_keyed(&mut self, node: Id) {
        // `Field: value` names a field of a type not known here.
        if let Some(key) = self.part(node, Role::Key) {
            let field = self.first(key);
            if field.is_none_or(|field| self.identifier(field).is_none()) {
                self.walk(key);
            }
        }
        self.walk_part(node, Role::Value);
    }

    fn walk_call(&mut self, node: Id) {
        let types = self.part(node, Role::TypeArguments);
        if let Some(callee) = self.part(node, Role::Function) {
            self.walk_callee(callee, types);
        }
        if let Some(types) = types {
            self.walk(types);
        }
        self.walk_part(node, Role::Arguments);
    }

    fn walk_callee(&mut self, callee: Id, types: Option<Id>) {
        let shape = self.shape(callee);
        let named = shape == Shape::Identifier || shape == Shape::SelectorExpression;
        if shape == Shape::IndexExpression {
            // `F[int](x)` calls a generic function, `handlers["a"]()` an
            // element: the resolver tells. What stands before the brackets
            // is read either way.
            if let Some(operand) = self.part(callee, Role::Operand) {
                let of = self.describe(operand);
                let value = self.indexed(of, self.part(callee, Role::Index));
                self.link_value("calls", callee, value);
            }
            self.walk(callee);
        } else if let Some(types) = types.filter(|_| named) {
            let of = self.describe(callee);
            let value = self.indexed(of, Some(types));
            self.link_value("calls", callee, value);
            if matches!(self.read_value(value), Value::Instance { .. }) {
                self.walk(callee);
            } else {
                self.walk_operand(callee);
            }
        } else if shape == Shape::FunctionLiteral {
            self.walk(callee);
        } else if let Some(name) = self.name(callee) {
            self.walk_called_name(callee, name);
        } else if shape == Shape::SelectorExpression {
            let value = self.describe(callee);
            self.link_value("calls", callee, value);
            self.walk_operand(callee);
        } else if let Some(type_) = self.predeclared_pointer(callee) {
            self.predeclared(type_, "call");
        } else {
            let value = self.undescribed(callee);
            self.link_value("calls", callee, value);
            self.walk(callee);
        }
    }

    /// Walks what a selector selects from, unless that is a plain name,
    /// which the selector's own link holds.
    fn walk_operand(&mut self, selector: Id) {
        if let Some(operand) = self.part(selector, Role::Operand)
            && self.identifier(operand).is_none()
        {
            self.walk(operand);
        }
    }

    fn walk_called_name(&mut self, callee: Id, name: Name) {
        let declared = self.scopes.find(name);
        let class = Names::class(name);
        // `string(b)` converts, unless the package declares a `string`.
        if declared.is_none() && matches!(class, Class::Type | Class::Value) {
            return self.predeclared(callee, "call");
        }
        let value = declared.unwrap_or_else(|| self.value(Value::Name(name)));
        if let Some(variable) = self.variable(declared) {
            self.local_calls.push((self.facts.links.len(), variable));
        }
        let expression = Expression {
            value,
            builtin_name: declared.is_none() && class == Class::Function,
            parameter: None,
            literal: None,
        };
        self.link("calls", callee, LinkData::Expression(expression));
    }

    /// The type of `(*byte)(p)`, a conversion to a pointer to a type that Go
    /// declares.
    fn predeclared_pointer(&self, callee: Id) -> Option<Id> {
        let (inner, stars) = self.without_stars(callee);
        let name = self.name(inner)?;
        let own = Names::class(name) == Class::Type && self.scopes.find(name).is_none();
        (stars > 0 && own).then_some(inner)
    }

    fn walk_conversion(&mut self, node: Id) {
        if let Some(type_) = self.part(node, Role::Type) {
            let generic = self.shape(type_) == Shape::GenericType;
            let arguments = self.part(type_, Role::TypeArguments).filter(|_| generic);
            let base = match arguments {
                Some(_) => self.part(type_, Role::Type).unwrap_or(type_),
                None => type_,
            };
            match self.conversion(base, arguments) {
                Some(value) => {
                    self.link_value("calls", base, value);
                    // In `table[key](v)` the base is a value after all. A
                    // local one has no symbol to refer to.
                    if let Value::Instance { of, .. } = *self.read_value(value)
                        && self.variable(Some(of)).is_none()
                    {
                        self.link_value("references", base, of);
                    }
                    if let Some(arguments) = arguments {
                        self.walk(arguments);
                    }
                }
                None => self.walk(type_),
            }
        }
        self.walk_part(node, Role::Operand);
    }

    fn walk_selector(&mut self, node: Id) {
        let value = self.describe(node);
        // Members of a value of unknown type are not linked.
        if self.has_known_root(value) {
            self.link_value("references", node, value);
        }
        self.walk_operand(node);
    }

    fn walk_identifier(&mut self, node: Id) {
        let Some(name) = self.word(node) else {
            return;
        };
        if self.scopes.find(name).is_some() {
            return;
        }
        match Names::class(name) {
            Class::Blank => {}
            Class::Type | Class::Value | Class::Function => self.predeclared(node, "value"),
            Class::Other => {
                let value = self.value(Value::Name(name));
                self.link_value("references", node, value);
            }
        }
    }

    fn walk_type_name(&mut self, node: Id) {
        let Some(name) = self.word(node) else {
            return;
        };
        if self.scopes.find(name).is_some() {
            return;
        }
        if matches!(Names::class(name), Class::Type | Class::Value) {
            return self.predeclared(node, "type");
        }
        let type_ = TypeReference {
            qualifier: Qualifier::None,
            name,
            local: None,
        };
        self.link("references", node, LinkData::Type(type_));
    }

    /// A use of a name Go declares itself, unless a local hides it.
    fn predeclared(&mut self, node: Id, place: &'static str) {
        let declared = self.word(node).and_then(|name| self.scopes.find(name));
        if declared.is_none() {
            self.facts.predeclared.push(PredeclaredUse {
                place,
                span: self.span(node),
                source: self.owner,
            });
        }
    }
}
