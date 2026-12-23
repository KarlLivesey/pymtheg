// SPDX-License-Identifier: MIT
//! Expressions (spec, "Expressions"). Where a type can stand among them, as
//! in `[]byte(x)` or `f[int]`, it is read here too.

use super::Parser;
use crate::token::{Fault, Kind};
use crate::tree::{Id, Role, Shape};

/// What stands between a call's parentheses.
struct Arguments {
    list: Id,
    /// The argument, when there is exactly one and no `...`: what a
    /// conversion takes.
    single: Option<Id>,
}

impl Parser<'_> {
    /// An expression; a type is not one.
    pub(super) fn expression(&mut self) -> Option<Id> {
        let node = self.expression_or_type()?;
        self.value(node)
    }

    /// The node, unless it can only be a type.
    fn value(&mut self, node: Id) -> Option<Id> {
        let read = *self.tree.node(node);
        if read.shape.is_type() {
            self.fail_at(read.start, "a type where a value must stand");
            return None;
        }
        Some(node)
    }

    /// One or more expressions between commas.
    pub(super) fn expressions(&mut self) -> Id {
        let list = self.open(Shape::ExpressionList);
        loop {
            let item = self.expression();
            self.add(list, Role::Plain, item);
            if !self.pass(Kind::Comma) {
                return self.close(list);
            }
        }
    }

    pub(super) fn expression_or_type(&mut self) -> Option<Id> {
        self.binary(1)
    }

    /// Reads inside brackets, where a `{` after a name is a literal's again.
    pub(super) fn bracketed<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        let in_head = std::mem::replace(&mut self.in_head, false);
        let read = read(self);
        self.in_head = in_head;
        read
    }

    /// Operators of at least this precedence; those of one precedence join
    /// from the left, in a loop: generated code chains thousands.
    fn binary(&mut self, least: u8) -> Option<Id> {
        let mut left = self.unary()?;
        loop {
            let operator = self.token.kind;
            let precedence = operator.precedence();
            if precedence == 0 || precedence < least {
                return Some(left);
            }
            self.value(left)?;
            self.advance();
            let right = self.binary(precedence + 1)?;
            self.value(right)?;
            let node = self.open_at(Shape::BinaryExpression, left);
            self.tree.node_mut(node).mark = Some(operator);
            self.tree.add(node, Role::Left, left);
            self.tree.add(node, Role::Right, right);
            left = self.close(node);
        }
    }

    fn unary(&mut self) -> Option<Id> {
        self.deeper(Self::unary_here)
    }

    fn unary_here(&mut self) -> Option<Id> {
        let operator = self.token.kind;
        match operator {
            Kind::Arrow if self.before(Kind::Chan) => {
                let channel = self.type_()?;
                return self.suffixes(channel);
            }
            Kind::Plus
            | Kind::Minus
            | Kind::Not
            | Kind::Xor
            | Kind::And
            | Kind::Star
            | Kind::Arrow => {}
            _ => return self.primary(),
        }
        let node = self.open(Shape::UnaryExpression);
        self.advance();
        let operand = self.unary()?;
        if operator == Kind::Star && self.tree.shape(operand).is_type() {
            self.tree.node_mut(node).shape = Shape::PointerType;
            self.tree.add(node, Role::Plain, operand);
        } else {
            self.value(operand)?;
            self.tree.node_mut(node).mark = Some(operator);
            self.tree.add(node, Role::Operand, operand);
        }
        Some(self.close(node))
    }

    /// Whether the token after this one is of this kind.
    fn before(&mut self, kind: Kind) -> bool {
        let attempt = self.attempt();
        self.advance();
        let found = self.at(kind);
        self.undo(attempt);
        found
    }

    fn primary(&mut self) -> Option<Id> {
        let node = match self.token.kind {
            Kind::Identifier => self.name(Shape::Identifier)?,
            Kind::Integer
            | Kind::Float
            | Kind::Imaginary
            | Kind::Rune
            | Kind::String
            | Kind::RawString => self.literal(),
            Kind::LeftParen => self.parenthesized()?,
            Kind::Func => self.function_type_or_literal(),
            Kind::LeftBracket | Kind::Struct | Kind::Map | Kind::Chan | Kind::Interface => {
                self.type_()?
            }
            _ => {
                self.unexpected();
                return None;
            }
        };
        self.suffixes(node)
    }

    /// The number, rune or string here.
    pub(super) fn literal(&mut self) -> Id {
        let node = self.open(match self.token.kind {
            Kind::Integer => Shape::IntegerLiteral,
            Kind::Float => Shape::FloatLiteral,
            Kind::Imaginary => Shape::ImaginaryLiteral,
            Kind::Rune => Shape::RuneLiteral,
            Kind::RawString => Shape::RawStringLiteral,
            _ => Shape::StringLiteral,
        });
        self.advance();
        self.close(node)
    }

    fn parenthesized(&mut self) -> Option<Id> {
        let node = self.open(Shape::ParenthesizedExpression);
        self.advance();
        let inner = self.bracketed(Self::expression_or_type)?;
        self.expect(Kind::RightParen);
        if self.tree.shape(inner).is_type() {
            self.tree.node_mut(node).shape = Shape::ParenthesizedType;
        }
        self.tree.add(node, Role::Plain, inner);
        Some(self.close(node))
    }

    fn function_type_or_literal(&mut self) -> Id {
        let node = self.open(Shape::FunctionType);
        self.advance();
        self.signature(node);
        if self.at(Kind::LeftBrace) {
            self.tree.node_mut(node).shape = Shape::FunctionLiteral;
            let body = self.bracketed(Self::block);
            self.tree.add(node, Role::Body, body);
        }
        self.close(node)
    }

    /// Everything that can follow an operand: selectors, indexes, calls and
    /// a composite literal's body.
    fn suffixes(&mut self, operand: Id) -> Option<Id> {
        let mut node = operand;
        while self.fault.is_none() {
            let is_type = self.tree.shape(node).is_type();
            node = match self.token.kind {
                // Also after a type: `interface{ M() }.M` is a function.
                Kind::Dot => self.selector_or_assertion(node)?,
                Kind::LeftBracket if !is_type => self.index(node)?,
                Kind::LeftParen => self.call(node)?,
                Kind::LeftBrace if self.takes_literal_value(node) => self.composite_literal(node),
                _ => return Some(node),
            };
            if self.tree.shape(node) == Shape::TypeSwitchGuard {
                return Some(node);
            }
        }
        None
    }

    fn selector_or_assertion(&mut self, operand: Id) -> Option<Id> {
        self.advance();
        if !self.pass(Kind::LeftParen) {
            let node = self.open_at(Shape::SelectorExpression, operand);
            self.tree.add(node, Role::Operand, operand);
            let field = self.name(Shape::FieldName)?;
            self.tree.add(node, Role::Field, field);
            return Some(self.close(node));
        }
        let guard = self.at(Kind::Type);
        let node = if guard {
            self.guards.push(self.token.start);
            self.advance();
            self.open_at(Shape::TypeSwitchGuard, operand)
        } else {
            self.open_at(Shape::TypeAssertion, operand)
        };
        self.tree.add(node, Role::Operand, operand);
        if !guard {
            let type_ = self.type_();
            self.add(node, Role::Type, type_);
        }
        self.expect(Kind::RightParen);
        Some(self.close(node))
    }

    /// `x[i]`, `x[i:j]`, or `x[A, B]` and `x[[]T]`, which can only hold type
    /// arguments.
    fn index(&mut self, operand: Id) -> Option<Id> {
        self.advance();
        if self.at(Kind::Colon) {
            return Some(self.slice(operand, None));
        }
        let (items, comma) = self.bracketed(|parser| {
            let first = parser.expression_or_type();
            if parser.at(Kind::Colon) {
                return (Vec::from_iter(first), false);
            }
            let (more, comma) = parser.more_items();
            (first.into_iter().chain(more).collect(), comma)
        });
        if let ([start], false, true) = (&items[..], comma, self.at(Kind::Colon)) {
            return Some(self.slice(operand, Some(*start)));
        }
        self.expect(Kind::RightBracket);
        // A comma may end the brackets, also after an index.
        if let [index] = &items[..]
            && !self.tree.shape(*index).is_type()
        {
            let node = self.open_at(Shape::IndexExpression, operand);
            self.tree.add(node, Role::Operand, operand);
            self.tree.add(node, Role::Index, *index);
            return Some(self.close(node));
        }
        let node = self.open_at(Shape::TypeInstantiation, operand);
        // A call reads the operand as a function, anything else as a type.
        let base = if self.at(Kind::LeftParen) || !self.can_be_type(operand) {
            operand
        } else {
            self.as_type(operand)
        };
        self.tree.add(node, Role::Type, base);
        for item in items {
            let item = self.as_type(item);
            self.tree.add(node, Role::Plain, item);
        }
        Some(self.close(node))
    }

    fn slice(&mut self, operand: Id, start: Option<Id>) -> Id {
        let node = self.open_at(Shape::SliceExpression, operand);
        self.tree.add(node, Role::Operand, operand);
        self.add(node, Role::Start, start);
        self.bracketed(|parser| {
            parser.expect(Kind::Colon);
            if parser.at(Kind::RightBracket) {
                return;
            }
            let end = parser.expression();
            parser.add(node, Role::End, end);
            if parser.pass(Kind::Colon) {
                let capacity = parser.expression();
                parser.add(node, Role::Capacity, capacity);
            }
        });
        self.expect(Kind::RightBracket);
        self.close(node)
    }

    // ---- calls and conversions

    fn call(&mut self, callee: Id) -> Option<Id> {
        // Also as `(new)(T)`.
        let word = self.without_parentheses(callee);
        let makes = self.is_word(word, &["new", "make"]);
        let arguments = self.arguments(makes);
        let is_type = self.tree.shape(callee).is_type();
        if let Some(value) = arguments.single
            && (is_type || (!makes && self.converts(callee)))
        {
            let node = self.open_at(Shape::TypeConversion, callee);
            let type_ = self.as_type(callee);
            self.tree.add(node, Role::Type, type_);
            self.tree.add(node, Role::Operand, value);
            return Some(self.close(node));
        }
        if is_type {
            let start = self.tree.node(callee).start;
            self.fail(Fault::new(start, "a conversion takes one value"));
            return None;
        }
        let node = self.open_at(Shape::CallExpression, callee);
        if self.is_instance(callee) {
            let end = self.tree.node(callee).end;
            let mut parts = self.tree.take_children(callee).into_iter();
            let function = parts.next()?;
            let types = self.type_arguments(function, parts.collect(), end);
            self.tree.add(node, Role::Function, function);
            self.tree.add(node, Role::TypeArguments, types);
        } else {
            self.tree.add(node, Role::Function, callee);
        }
        self.tree.add(node, Role::Arguments, arguments.list);
        Some(self.close(node))
    }

    /// `new` and `make` take a type first.
    fn arguments(&mut self, makes: bool) -> Arguments {
        let list = self.open(Shape::ArgumentList);
        self.advance();
        let mut items = Vec::new();
        let mut spread = false;
        self.bracketed(|parser| {
            while !parser.at(Kind::RightParen) && !spread {
                let argument = if makes && items.is_empty() {
                    parser.made_type()
                } else {
                    parser.expression()
                };
                let Some(mut argument) = argument else { return };
                if parser.at(Kind::Ellipsis) {
                    let node = parser.open_at(Shape::VariadicArgument, argument);
                    parser.advance();
                    parser.tree.add(node, Role::Plain, argument);
                    argument = parser.close(node);
                    spread = true;
                }
                items.push(argument);
                if !parser.pass(Kind::Comma) {
                    return;
                }
            }
        });
        self.expect(Kind::RightParen);
        for item in &items {
            self.tree.add(list, Role::Plain, *item);
        }
        self.close(list);
        let single = match (&items[..], spread) {
            ([item], false) => Some(*item),
            _ => None,
        };
        Arguments { list, single }
    }

    /// The first argument of `new` or `make`: a type wherever it can be one.
    /// Since Go 1.26 `new` takes a value too.
    fn made_type(&mut self) -> Option<Id> {
        let argument = self.expression_or_type()?;
        let value = self.is_word(argument, &["nil", "true", "false", "iota"]);
        if !value && self.can_be_type(argument) {
            return Some(self.as_type(argument));
        }
        Some(argument)
    }

    // ---- composite literals

    /// Whether the `{` here opens the value of a literal of this type. After
    /// a name in the head of a statement it opens the body (spec, "Composite
    /// literals").
    fn takes_literal_value(&self, node: Id) -> bool {
        match self.tree.shape(node) {
            Shape::ArrayType
            | Shape::ImplicitLengthArrayType
            | Shape::SliceType
            | Shape::MapType
            | Shape::StructType => true,
            Shape::Identifier
            | Shape::SelectorExpression
            | Shape::IndexExpression
            | Shape::TypeInstantiation => !self.in_head && self.can_be_type(node),
            _ => false,
        }
    }

    fn composite_literal(&mut self, type_: Id) -> Id {
        let node = self.open_at(Shape::CompositeLiteral, type_);
        let type_ = self.as_type(type_);
        self.tree.add(node, Role::Type, type_);
        let value = self.literal_value();
        self.add(node, Role::Body, value);
        self.close(node)
    }

    fn literal_value(&mut self) -> Option<Id> {
        self.deeper(|parser| Some(parser.bracketed(Self::literal_value_here)))
    }

    fn literal_value_here(&mut self) -> Id {
        let node = self.open(Shape::LiteralValue);
        self.expect(Kind::LeftBrace);
        while !self.at(Kind::RightBrace) && !self.at(Kind::EndOfFile) {
            let mut element = self.literal_element();
            if self.pass(Kind::Colon) {
                let keyed = self.open_at(Shape::KeyedElement, element);
                self.tree.add(keyed, Role::Key, element);
                let value = self.literal_element();
                self.tree.add(keyed, Role::Value, value);
                element = self.close(keyed);
            }
            self.tree.add(node, Role::Plain, element);
            if !self.pass(Kind::Comma) {
                break;
            }
        }
        self.expect(Kind::RightBrace);
        self.close(node)
    }

    fn literal_element(&mut self) -> Id {
        let node = self.open(Shape::LiteralElement);
        let value = if self.at(Kind::LeftBrace) {
            self.literal_value()
        } else {
            self.expression()
        };
        self.add(node, Role::Plain, value);
        self.close(node)
    }
}
