// SPDX-License-Identifier: MIT
//! What a file alone can say of an expression's value, and of what a call
//! calls (extract-describe.ts).

use super::model::{LocalType, Value, ValueId};
use super::{DEEPEST_VALUE, Extractor};
use crate::names::{Class, Names};
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    pub(super) fn describe(&mut self, node: Id) -> ValueId {
        self.describe_within(Some(node), 0)
    }

    /// `depth` counts the expressions around this one.
    fn describe_within(&mut self, node: Option<Id>, depth: usize) -> ValueId {
        let Some(node) = node.filter(|_| depth < DEEPEST_VALUE) else {
            return self.value(Value::UNKNOWN);
        };
        let depth = depth + 1;
        let operand = self.part(node, Role::Operand);
        let value = match self.shape(node) {
            Shape::Identifier => return self.describe_name(node),
            Shape::SelectorExpression => {
                let of = self.describe_within(operand, depth);
                let field = self.part(node, Role::Field);
                match field.and_then(|field| self.word(field)) {
                    Some(name) => Value::Selector(of, name),
                    None => Value::UNKNOWN,
                }
            }
            Shape::UnaryExpression => match self.tree.node(node).mark {
                Some(Kind::And | Kind::Star) => return self.describe_within(operand, depth),
                Some(Kind::Arrow) => Value::Element(self.describe_within(operand, depth)),
                _ => Value::UNKNOWN,
            },
            Shape::CompositeLiteral | Shape::TypeAssertion => {
                return match self.part(node, Role::Type) {
                    Some(type_) => self.value_of_type(type_),
                    None => self.value(Value::UNKNOWN),
                };
            }
            Shape::IndexExpression => Value::Element(self.describe_within(operand, depth)),
            Shape::SliceExpression => return self.describe_within(operand, depth),
            Shape::FunctionLiteral => Value::Function(self.results(self.part(node, Role::Result))),
            Shape::CallExpression => return self.describe_call(node, depth),
            Shape::TypeConversion => {
                let Some(type_) = self.part(node, Role::Type) else {
                    return self.value(Value::UNKNOWN);
                };
                match self.type_as_name(type_) {
                    Some(callee) => first_result(callee),
                    None => return self.value_of_type(type_),
                }
            }
            _ => Value::UNKNOWN,
        };
        self.value(value)
    }

    fn describe_name(&mut self, node: Id) -> ValueId {
        let Some(name) = self.word(node) else {
            return self.value(Value::UNKNOWN);
        };
        match self.scopes.find(name) {
            Some(_) if self.local_type(name).is_some() => self.value(Value::Opaque),
            Some(value) => value,
            None => self.value(Value::Name(name)),
        }
    }

    fn describe_call(&mut self, node: Id, depth: usize) -> ValueId {
        let Some(callee) = self.part(node, Role::Function) else {
            return self.value(Value::UNKNOWN);
        };
        if let Some(value) = self.describe_builtin_call(node, callee, depth) {
            return value;
        }
        match self.callee(callee, depth) {
            Some(callee) => self.value(first_result(callee)),
            // As in `(*p.T)(x)`: what is written in it is kept.
            None => self.undescribed_within(callee, depth),
        }
    }

    /// `new(T)`, `make(T, …)` and `append(s, …)` have evident results, but
    /// only when they are Go's own. Any file of the package can declare the
    /// name, so that is left to the resolver.
    fn describe_builtin_call(&mut self, node: Id, callee: Id, depth: usize) -> Option<ValueId> {
        let name = self.identifier(callee)?;
        let word = self.names.text(name);
        if !matches!(word, "new" | "make" | "append") || self.scopes.find(name).is_some() {
            return None;
        }
        let argument = self.first(self.part(node, Role::Arguments)?)?;
        // Since Go 1.26 `new` takes a value too.
        let of_value = word == "append" || (word == "new" && !self.shape(argument).is_type());
        let builtin = if of_value {
            self.describe_within(Some(argument), depth)
        } else {
            self.value_of_type(argument)
        };
        let callee = self.value(Value::Name(name));
        Some(self.value(Value::Call {
            callee,
            index: 0,
            builtin: Some(builtin),
        }))
    }

    fn callee(&mut self, callee: Id, depth: usize) -> Option<ValueId> {
        match self.shape(callee) {
            Shape::Identifier => {
                self.identifier(callee)?;
                Some(self.describe_within(Some(callee), depth))
            }
            Shape::SelectorExpression | Shape::FunctionLiteral | Shape::CallExpression => {
                Some(self.describe_within(Some(callee), depth))
            }
            Shape::IndexExpression => self.callee(self.part(callee, Role::Operand)?, depth),
            _ => None,
        }
    }

    pub(super) fn undescribed(&mut self, callee: Id) -> ValueId {
        self.undescribed_within(callee, 0)
    }

    /// A callee without a description: what is written in it, and for a name
    /// under `*`, as in `(**p.T)(x)`, how many there are.
    fn undescribed_within(&mut self, callee: Id, depth: usize) -> ValueId {
        let (inner, stars) = self.without_stars(callee);
        let name = match self.shape(inner) {
            Shape::Identifier => self.identifier(inner),
            Shape::TypeName => self.word(inner),
            _ => None,
        };
        let named = name.is_some()
            || matches!(
                self.shape(inner),
                Shape::SelectorExpression | Shape::QualifiedType
            );
        // A type declared in the function, or a type parameter: no value.
        let local_type = name.filter(|name| self.local_type(*name).is_some());
        let part = match local_type.and_then(|name| self.scopes.find(name)) {
            Some(type_) => type_,
            None => self.describe_within(Some(callee), depth),
        };
        self.value(Value::Unknown {
            part: Some(part),
            stars: if named { stars } else { 0 },
        })
    }

    /// What stands under the `*` before an expression or type, and how many
    /// there are.
    pub(super) fn without_stars(&self, node: Id) -> (Id, usize) {
        let (mut inner, mut stars) = (node, 0);
        loop {
            let next = match self.shape(inner) {
                Shape::UnaryExpression if self.tree.node(inner).mark == Some(Kind::Star) => {
                    self.part(inner, Role::Operand)
                }
                Shape::PointerType => self.first(inner),
                _ => None,
            };
            match next {
                Some(next) => (inner, stars) = (next, stars + 1),
                None => return (inner, stars),
            }
        }
    }

    // ---- `f[T]` and `x[i]`

    /// What `of[index]` is as a callee. The grammar can read `table[key](v)`
    /// as a call with type arguments or as a conversion, so a single
    /// argument that could be a value too leaves both open.
    pub(super) fn indexed(&mut self, of: ValueId, index: Option<Id>) -> ValueId {
        let mut index = index;
        if let Some(list) = index.filter(|node| self.shape(*node) == Shape::TypeArguments) {
            let mut arguments = self.children(list);
            let (Some(only), None) = (arguments.next(), arguments.next()) else {
                return of;
            };
            index = self.first(only);
        }
        if let Some(instance) = index.filter(|node| self.shape(*node) == Shape::TypeInstantiation) {
            let parts: Vec<Id> = self.children(instance).collect();
            if parts.len() > 2 {
                return of;
            }
            index = parts.get(1).copied();
        }
        // A star is a pointer type's or a dereference.
        index = index.map(|index| self.without_stars(index).0);
        // `Box[int]` is a type exactly when `Box` is; so is `held[i]` a value.
        while let Some(node) = index
            && matches!(
                self.shape(node),
                Shape::GenericType | Shape::IndexExpression | Shape::TypeInstantiation
            )
        {
            index = self.first(node);
        }
        let Some(index) = index else {
            return self.value(Value::Instance { of, argument: None });
        };
        let argument = match self.shape(index) {
            Shape::Identifier if self.identifier(index).is_none() => None,
            Shape::Identifier | Shape::TypeName => match self.word(index) {
                Some(name) if self.local_type(name).is_some() => return of,
                Some(name) if self.scopes.find(name).is_none() => {
                    Some(self.value(Value::Name(name)))
                }
                _ => None,
            },
            Shape::QualifiedType => {
                let argument = self.type_as_name(index);
                argument.filter(|argument| self.is_of_package(*argument))
            }
            Shape::SelectorExpression => {
                let argument = self.describe(index);
                Some(argument).filter(|argument| self.is_of_package(*argument))
            }
            shape if shape.is_type() => return of,
            _ => None,
        };
        self.value(Value::Instance { of, argument })
    }

    /// Whether a value is `p.X`, with `p` no local.
    fn is_of_package(&self, value: ValueId) -> bool {
        matches!(self.read_value(value), Value::Selector(of, _)
            if matches!(self.read_value(*of), Value::Name(name)
                if self.scopes.find(*name).is_none()))
    }

    /// What a conversion's type calls when it is no type after all: the name
    /// it is, with its type arguments. None for a type without a name, a
    /// local one and one Go declares.
    pub(super) fn conversion(&mut self, base: Id, arguments: Option<Id>) -> Option<ValueId> {
        let named = self.type_as_name(base);
        let Some(arguments) = arguments else {
            return named;
        };
        let local = self.word(base).and_then(|name| self.scopes.find(name));
        if let Some(of) = local.filter(|local| self.variable(Some(*local)).is_some()) {
            return Some(self.value(Value::Instance { of, argument: None }));
        }
        let named = named?;
        if matches!(self.read_value(named), Value::Selector(..)) && !self.is_of_package(named) {
            return Some(self.value(Value::Opaque));
        }
        Some(self.indexed(named, Some(arguments)))
    }

    /// A written type's name as the value of that name.
    fn type_as_name(&mut self, type_: Id) -> Option<ValueId> {
        let named = match self.shape(type_) {
            Shape::GenericType => self.part(type_, Role::Type)?,
            _ => type_,
        };
        match self.shape(named) {
            Shape::TypeName => {
                let name = self.word(named)?;
                let known = self.scopes.find(name).is_some() || Names::class(name) == Class::Type;
                (!known).then(|| self.value(Value::Name(name)))
            }
            Shape::QualifiedType => {
                let package = self.word(self.part(named, Role::Package)?)?;
                let name = self.word(self.part(named, Role::Name)?)?;
                let package = self.value(Value::Name(package));
                Some(self.value(Value::Selector(package, name)))
            }
            _ => None,
        }
    }

    // ---- what an expression rests on

    /// Whether anything is known of the operand a chain of selectors, calls
    /// and elements starts from: only then can its members be linked.
    pub(super) fn has_known_root(&self, value: ValueId) -> bool {
        let mut value = value;
        // As deep as the resolver follows one.
        for _ in 0..=12 {
            value = match self.read_value(value) {
                Value::Variable(variable) => self.facts.variables[variable.0 as usize].value,
                Value::Selector(of, _) | Value::Element(of) | Value::Key(of) => *of,
                Value::Call { callee, .. } => *callee,
                Value::Unnamed { structure, .. } => return structure.is_some(),
                Value::Unknown { .. }
                | Value::Opaque
                | Value::LocalType(LocalType::Declared(_) | LocalType::Parameter(_)) => {
                    return false;
                }
                _ => return true,
            };
        }
        false
    }
}

fn first_result(callee: ValueId) -> Value {
    Value::Call {
        callee,
        index: 0,
        builtin: None,
    }
}
