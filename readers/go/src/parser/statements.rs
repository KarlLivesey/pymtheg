// SPDX-License-Identifier: MIT
//! Statements (spec, "Statements") and the blocks and clauses they make.

use super::Parser;
use crate::token::Kind;
use crate::tree::{Id, Role, Shape};

impl Parser<'_> {
    pub(super) fn block(&mut self) -> Id {
        let node = self.open(Shape::Block);
        self.expect(Kind::LeftBrace);
        let statements = self.statements();
        self.add(node, Role::Plain, statements);
        self.expect(Kind::RightBrace);
        self.close(node)
    }

    /// The statements up to the end of their block or clause; none when
    /// there is not even an empty one.
    fn statements(&mut self) -> Option<Id> {
        let list = self.open(Shape::StatementList);
        loop {
            // The first `;` after a statement ends it; each further one is
            // an empty statement.
            while self.at(Kind::Semicolon) && self.token.written() {
                let empty = self.empty_statement();
                self.tree.add(list, Role::Plain, empty);
            }
            if self.ends_statements() || self.at(Kind::EndOfFile) {
                break;
            }
            let statement = self.statement();
            self.add(list, Role::Plain, statement);
            self.separate(Kind::RightBrace);
        }
        self.close(list);
        self.tree.children(list).next().map(|_| list)
    }

    fn ends_statements(&self) -> bool {
        matches!(
            self.token.kind,
            Kind::RightBrace | Kind::Case | Kind::Default
        )
    }

    fn empty_statement(&mut self) -> Id {
        let node = self.open(Shape::EmptyStatement);
        self.advance();
        self.close(node)
    }

    fn statement(&mut self) -> Option<Id> {
        self.deeper(Self::statement_here)
    }

    fn statement_here(&mut self) -> Option<Id> {
        match self.token.kind {
            Kind::Const | Kind::Type | Kind::Var => Some(self.declaration()),
            Kind::LeftBrace => Some(self.block()),
            Kind::If => self.if_statement(),
            Kind::For => self.for_statement(),
            Kind::Switch => self.switch_statement(),
            Kind::Select => Some(self.select_statement()),
            Kind::Return => Some(self.return_statement()),
            Kind::Go => self.started_call(Shape::GoStatement),
            Kind::Defer => self.started_call(Shape::DeferStatement),
            Kind::Break => Some(self.jump(Shape::BreakStatement)),
            Kind::Continue => Some(self.jump(Shape::ContinueStatement)),
            Kind::Fallthrough => Some(self.jump(Shape::FallthroughStatement)),
            Kind::Goto => {
                let node = self.jump(Shape::GotoStatement);
                if self.tree.children(node).next().is_none() {
                    self.unexpected();
                }
                Some(node)
            }
            _ => self.simple_or_labeled(),
        }
    }

    fn return_statement(&mut self) -> Id {
        let node = self.open(Shape::ReturnStatement);
        self.advance();
        if !self.at(Kind::Semicolon) && !self.ends_statements() {
            let values = self.expressions();
            self.tree.add(node, Role::Plain, values);
        }
        self.close(node)
    }

    /// `go` or `defer`, which take a call without parentheses around it.
    fn started_call(&mut self, shape: Shape) -> Option<Id> {
        let node = self.open(shape);
        self.advance();
        let call = self.expression()?;
        let read = *self.tree.node(call);
        if !matches!(read.shape, Shape::CallExpression | Shape::TypeConversion) {
            self.fail_at(read.start, "`go` and `defer` need a function call");
        }
        self.tree.add(node, Role::Plain, call);
        Some(self.close(node))
    }

    /// `break` and the like, with the label that may follow.
    fn jump(&mut self, shape: Shape) -> Id {
        let node = self.open(shape);
        self.advance();
        if self.at(Kind::Identifier) && shape != Shape::FallthroughStatement {
            let label = self.name(Shape::LabelName);
            self.add(node, Role::Plain, label);
        }
        self.close(node)
    }

    // ---- simple statements

    fn simple_or_labeled(&mut self) -> Option<Id> {
        let statement = self.simple_statement()?;
        if !self.at(Kind::Colon) {
            return Some(statement);
        }
        let label = self
            .only_expression(statement)
            .filter(|label| self.tree.shape(*label) == Shape::Identifier);
        let Some(label) = label else {
            self.unexpected();
            return None;
        };
        self.advance();
        let node = self.open_at(Shape::LabeledStatement, label);
        self.tree.node_mut(label).shape = Shape::LabelName;
        self.tree.add(node, Role::Label, label);
        // A label may end its block, or stand before an empty statement.
        if !self.at(Kind::RightBrace) && !self.at(Kind::Semicolon) {
            let labeled = self.statement();
            self.add(node, Role::Plain, labeled);
        }
        Some(self.close(node))
    }

    /// An expression, send, `++`, `--`, assignment or short declaration.
    fn simple_statement(&mut self) -> Option<Id> {
        self.simple_statement_or_range(false)
    }

    /// The first statement in the head of a `for` can also be a range clause,
    /// `a, b := range x`.
    fn simple_statement_or_range(&mut self, range: bool) -> Option<Id> {
        let left = self.expressions();
        let operator = self.token.kind;
        let shape = match operator {
            Kind::Define => Shape::ShortVarDeclaration,
            Kind::Assign | Kind::OperatorAssign => Shape::AssignmentStatement,
            _ => return self.expression_statement(left),
        };
        let node = self.open_at(shape, left);
        self.tree.node_mut(node).mark = Some(operator);
        self.advance();
        self.tree.add(node, Role::Left, left);
        if range && self.at(Kind::Range) && operator != Kind::OperatorAssign {
            return self.range_clause(node);
        }
        let right = self.expressions();
        self.tree.add(node, Role::Right, right);
        Some(self.close(node))
    }

    /// The simple statements that hold a single expression first.
    fn expression_statement(&mut self, list: Id) -> Option<Id> {
        let items = self.tree.take_children(list);
        let &[value] = &items[..] else {
            self.unexpected();
            return None;
        };
        let (shape, role) = match self.token.kind {
            Kind::Arrow => (Shape::SendStatement, Role::Channel),
            Kind::Increment => (Shape::IncrementStatement, Role::Plain),
            Kind::Decrement => (Shape::DecrementStatement, Role::Plain),
            _ => (Shape::ExpressionStatement, Role::Plain),
        };
        let node = self.open_at(shape, value);
        self.tree.add(node, role, value);
        if shape != Shape::ExpressionStatement {
            self.advance();
        }
        if shape == Shape::SendStatement {
            let sent = self.expression();
            self.add(node, Role::Value, sent);
        }
        Some(self.close(node))
    }

    /// The expression that is all of this statement.
    fn only_expression(&self, statement: Id) -> Option<Id> {
        if self.tree.shape(statement) != Shape::ExpressionStatement {
            return None;
        }
        self.tree.children(statement).next()
    }

    // ---- if, for, switch

    /// Reads the part of a statement before its body.
    fn head<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        let in_head = std::mem::replace(&mut self.in_head, true);
        let read = read(self);
        self.in_head = in_head;
        read
    }

    /// A condition, read as the simple statement it could also have been.
    fn condition(&mut self) -> Option<Id> {
        let statement = self.simple_statement()?;
        self.as_condition(statement)
    }

    fn as_condition(&mut self, statement: Id) -> Option<Id> {
        let condition = self.only_expression(statement);
        if condition.is_none() {
            let start = self.tree.node(statement).start;
            self.fail_at(start, "a statement where a condition must stand");
        }
        condition
    }

    /// `initializer; rest` or only the rest: the statement before the `;`,
    /// and whether there was one.
    fn initializer(&mut self, node: Id) -> Option<Id> {
        let first = if self.at(Kind::Semicolon) {
            None
        } else {
            Some(self.simple_statement()?)
        };
        if !self.pass(Kind::Semicolon) {
            return first;
        }
        self.add(node, Role::Initializer, first);
        if self.at(Kind::LeftBrace) {
            return None;
        }
        self.simple_statement()
    }

    fn if_statement(&mut self) -> Option<Id> {
        let node = self.open(Shape::IfStatement);
        self.advance();
        let condition = self.head(|parser| {
            if parser.at(Kind::LeftBrace) {
                return None;
            }
            let statement = parser.initializer(node)?;
            parser.as_condition(statement)
        });
        if condition.is_none() {
            self.unexpected();
        }
        self.add(node, Role::Condition, condition);
        let body = self.block();
        self.tree.add(node, Role::Consequence, body);
        if self.pass(Kind::Else) {
            let alternative = match self.token.kind {
                Kind::If => self.deeper(Self::if_statement),
                Kind::LeftBrace => Some(self.block()),
                _ => {
                    self.unexpected();
                    None
                }
            };
            self.add(node, Role::Alternative, alternative);
        }
        Some(self.close(node))
    }

    fn for_statement(&mut self) -> Option<Id> {
        let node = self.open(Shape::ForStatement);
        self.advance();
        let head = self.head(Self::for_head);
        self.add(node, Role::Plain, head);
        let body = self.block();
        self.tree.add(node, Role::Body, body);
        Some(self.close(node))
    }

    /// Nothing, a condition, a range clause or a clause with two `;`.
    fn for_head(&mut self) -> Option<Id> {
        let clause = self.open(Shape::ForClause);
        let first = match self.token.kind {
            Kind::LeftBrace => return None,
            Kind::Range => return self.range_clause(clause),
            Kind::Semicolon => None,
            _ => Some(self.simple_statement_or_range(true)?),
        };
        if let Some(first) = first {
            if self.tree.shape(first) == Shape::RangeClause {
                return Some(first);
            }
            if !self.at(Kind::Semicolon) {
                return self.as_condition(first);
            }
        }
        self.add(clause, Role::Initializer, first);
        self.expect(Kind::Semicolon);
        if !self.at(Kind::Semicolon) {
            let condition = self.condition();
            self.add(clause, Role::Condition, condition);
        }
        self.expect(Kind::Semicolon);
        if !self.at(Kind::LeftBrace) {
            let update = self.simple_statement();
            self.add(clause, Role::Update, update);
        }
        Some(self.close(clause))
    }

    /// At `range`: `node` holds what the range assigns to, if anything.
    fn range_clause(&mut self, node: Id) -> Option<Id> {
        self.tree.node_mut(node).shape = Shape::RangeClause;
        let left = self.tree.child(node, Role::Left);
        let third = left.and_then(|left| self.tree.children(left).nth(2));
        if let Some(third) = third {
            let start = self.tree.node(third).start;
            self.fail_at(start, "a range gives at most two values");
        }
        self.advance();
        let right = self.expression();
        self.add(node, Role::Right, right);
        Some(self.close(node))
    }

    fn switch_statement(&mut self) -> Option<Id> {
        let node = self.open(Shape::ExpressionSwitch);
        self.advance();
        if !self.at(Kind::LeftBrace) {
            let tag = self.head(|parser| parser.initializer(node));
            if let Some(tag) = tag
                && !self.type_switch(node, tag)
            {
                let value = self.as_condition(tag);
                self.add(node, Role::Value, value);
            }
        }
        let of_types = self.tree.shape(node) == Shape::TypeSwitch;
        self.cases(node, |parser, case| {
            if of_types {
                parser.tree.node_mut(case).shape = Shape::TypeCase;
                loop {
                    let type_ = parser.type_();
                    parser.add(case, Role::Type, type_);
                    if !parser.pass(Kind::Comma) {
                        break;
                    }
                }
            } else {
                let values = parser.expressions();
                parser.tree.add(case, Role::Value, values);
            }
        });
        Some(self.close(node))
    }

    /// Makes `node` a type switch when `tag` is `x.(type)` or
    /// `name := x.(type)`.
    fn type_switch(&mut self, node: Id, tag: Id) -> bool {
        let is_guard = |parser: &Self, id: &Id| parser.tree.shape(*id) == Shape::TypeSwitchGuard;
        let (guard, alias) = if self.tree.shape(tag) == Shape::ShortVarDeclaration {
            let lists = [Role::Left, Role::Right].map(|role| self.tree.child(tag, role));
            let [Some(names), Some(values)] = lists else {
                return false;
            };
            let mut values = self.tree.children(values);
            let single = self.tree.children(names).count() == 1;
            match (values.next(), values.next()) {
                (Some(guard), None) if single => (Some(guard), Some(names)),
                _ => (None, None),
            }
        } else {
            (self.only_expression(tag), None)
        };
        let Some(guard) = guard.filter(|guard| is_guard(self, guard)) else {
            return false;
        };
        self.guards.pop();
        self.tree.node_mut(node).shape = Shape::TypeSwitch;
        self.add(node, Role::Alias, alias);
        let value = self.tree.child(guard, Role::Operand);
        self.add(node, Role::Value, value);
        true
    }

    fn select_statement(&mut self) -> Id {
        let node = self.open(Shape::SelectStatement);
        self.advance();
        self.cases(node, |parser, case| {
            parser.tree.node_mut(case).shape = Shape::CommunicationCase;
            let communication = parser.communication();
            parser.add(case, Role::Communication, communication);
        });
        self.close(node)
    }

    /// The clauses between a statement's braces; `read` reads what stands
    /// between a `case` and its `:`.
    fn cases(&mut self, node: Id, read: impl Fn(&mut Self, Id)) {
        self.expect(Kind::LeftBrace);
        while matches!(self.token.kind, Kind::Case | Kind::Default) {
            let case = self.open(Shape::DefaultCase);
            if self.pass(Kind::Case) {
                self.tree.node_mut(case).shape = Shape::ExpressionCase;
                read(self, case);
            } else {
                self.advance();
            }
            self.expect(Kind::Colon);
            let statements = self.statements();
            self.add(case, Role::Plain, statements);
            self.close(case);
            self.tree.add(node, Role::Plain, case);
        }
        self.expect(Kind::RightBrace);
    }

    /// What a `case` of a `select` waits for: a send, or a receive with what
    /// it assigns to.
    fn communication(&mut self) -> Option<Id> {
        let statement = self.simple_statement()?;
        match self.tree.shape(statement) {
            Shape::SendStatement => return Some(statement),
            Shape::ExpressionStatement => {
                let value = self.tree.take_children(statement);
                self.tree.add(statement, Role::Right, value[0]);
            }
            Shape::ShortVarDeclaration | Shape::AssignmentStatement
                if self.tree.node(statement).mark != Some(Kind::OperatorAssign) =>
            {
                let sides = self.tree.take_children(statement);
                let values = self.tree.take_children(sides[1]);
                let targets = self.tree.children(sides[0]).count();
                if values.len() != 1 || targets > 2 {
                    self.unexpected();
                    return None;
                }
                self.tree.add(statement, Role::Left, sides[0]);
                self.tree.add(statement, Role::Right, values[0]);
            }
            _ => {
                self.unexpected();
                return None;
            }
        }
        self.tree.node_mut(statement).shape = Shape::ReceiveStatement;
        Some(statement)
    }
}
