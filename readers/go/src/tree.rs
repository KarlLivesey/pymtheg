// SPDX-License-Identifier: MIT
//! A file's syntax as small records in one list, each naming its first child
//! and its next sibling. The kinds, and what is a child of what, are those of
//! the tree-sitter grammar the stored facts were first defined on, so that
//! the facts stay the same.

use crate::names::Name;
use crate::token::Kind;

/// What a node is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    // The file's top level.
    File,
    PackageClause,
    ImportDeclaration,
    ImportSpecList,
    ImportSpec,
    /// The `.` of an import that takes every name.
    ImportDot,
    PackageName,
    ConstDeclaration,
    ConstSpec,
    VarDeclaration,
    VarSpecList,
    VarSpec,
    TypeDeclaration,
    TypeSpec,
    TypeAlias,
    FunctionDeclaration,
    MethodDeclaration,

    // Parts of declarations and signatures.
    TypeParameterList,
    TypeParameterDeclaration,
    TypeConstraint,
    ParameterList,
    ParameterDeclaration,
    VariadicParameterDeclaration,
    FieldDeclarationList,
    FieldDeclaration,
    FieldName,
    MethodElement,
    TypeElement,
    TypeArguments,

    // Types.
    TypeName,
    QualifiedType,
    GenericType,
    ParenthesizedType,
    PointerType,
    ArrayType,
    /// `[...]T`, of a composite literal.
    ImplicitLengthArrayType,
    SliceType,
    MapType,
    ChannelType,
    FunctionType,
    StructType,
    InterfaceType,
    NegatedType,

    // Statements.
    Block,
    StatementList,
    EmptyStatement,
    ExpressionStatement,
    SendStatement,
    ReceiveStatement,
    IncrementStatement,
    DecrementStatement,
    AssignmentStatement,
    ShortVarDeclaration,
    LabeledStatement,
    LabelName,
    FallthroughStatement,
    BreakStatement,
    ContinueStatement,
    GotoStatement,
    ReturnStatement,
    GoStatement,
    DeferStatement,
    IfStatement,
    ForStatement,
    ForClause,
    RangeClause,
    ExpressionSwitch,
    ExpressionCase,
    TypeSwitch,
    TypeCase,
    DefaultCase,
    SelectStatement,
    CommunicationCase,

    // Expressions.
    ExpressionList,
    Identifier,
    IntegerLiteral,
    FloatLiteral,
    ImaginaryLiteral,
    RuneLiteral,
    StringLiteral,
    RawStringLiteral,
    ParenthesizedExpression,
    SelectorExpression,
    IndexExpression,
    SliceExpression,
    TypeInstantiation,
    TypeAssertion,
    /// `x.(type)`, only in the head of a type switch.
    TypeSwitchGuard,
    TypeConversion,
    CallExpression,
    ArgumentList,
    VariadicArgument,
    CompositeLiteral,
    LiteralValue,
    LiteralElement,
    KeyedElement,
    FunctionLiteral,
    UnaryExpression,
    BinaryExpression,
}

impl Shape {
    /// Whether this is a type wherever it stands. A name, a selector or an
    /// index can be a type as well: which it is depends on its place.
    pub fn is_type(self) -> bool {
        matches!(
            self,
            Shape::TypeName
                | Shape::QualifiedType
                | Shape::GenericType
                | Shape::ParenthesizedType
                | Shape::PointerType
                | Shape::ArrayType
                | Shape::ImplicitLengthArrayType
                | Shape::SliceType
                | Shape::MapType
                | Shape::ChannelType
                | Shape::FunctionType
                | Shape::StructType
                | Shape::InterfaceType
                | Shape::NegatedType
        )
    }
}

/// What a node is to its parent, where the parent has parts of several roles.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// The parent's children all have the same part in it.
    Plain,
    Name,
    Type,
    Value,
    Path,
    Receiver,
    TypeParameters,
    Parameters,
    Result,
    Body,
    TypeArguments,
    Length,
    Element,
    Key,
    Tag,
    Channel,
    Left,
    Right,
    Label,
    Initializer,
    Condition,
    Consequence,
    Alternative,
    Update,
    Alias,
    Communication,
    Function,
    Arguments,
    Operand,
    Field,
    Index,
    Start,
    End,
    Capacity,
    Package,
}

/// A node's place in its tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Id(u32);

#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub shape: Shape,
    pub role: Role,
    /// Its place in the file, in bytes.
    pub start: usize,
    pub end: usize,
    /// The word a name is.
    pub name: Option<Name>,
    /// The operator of an expression or an assignment; `*` of an embedded
    /// pointer. Of a channel type: `Arrow` for `<-chan` (receive only), `Chan`
    /// for `chan<-` (send only), none for both ways.
    pub mark: Option<Kind>,
    first: Option<Id>,
    last: Option<Id>,
    next: Option<Id>,
}

#[derive(Default)]
pub struct Tree {
    nodes: Vec<Node>,
}

impl Tree {
    pub fn node(&self, id: Id) -> &Node {
        &self.nodes[id.0 as usize]
    }

    pub fn node_mut(&mut self, id: Id) -> &mut Node {
        &mut self.nodes[id.0 as usize]
    }

    pub fn shape(&self, id: Id) -> Shape {
        self.node(id).shape
    }

    /// A new node without a parent, empty until it is closed.
    pub fn open(&mut self, shape: Shape, start: usize) -> Id {
        self.nodes.push(Node {
            shape,
            role: Role::Plain,
            start,
            end: start,
            name: None,
            mark: None,
            first: None,
            last: None,
            next: None,
        });
        Id(self.nodes.len() as u32 - 1)
    }

    /// Makes `child` the last child of `parent`.
    pub fn add(&mut self, parent: Id, role: Role, child: Id) {
        let added = self.node_mut(child);
        added.role = role;
        added.next = None;
        match self.node_mut(parent).last.replace(child) {
            Some(before) => self.node_mut(before).next = Some(child),
            None => self.node_mut(parent).first = Some(child),
        }
    }

    /// Takes a node's children from it, to be added again in other roles.
    pub fn take_children(&mut self, parent: Id) -> Vec<Id> {
        let children = self.children(parent).collect();
        let emptied = self.node_mut(parent);
        emptied.first = None;
        emptied.last = None;
        children
    }

    pub fn children(&self, parent: Id) -> impl Iterator<Item = Id> + '_ {
        std::iter::successors(self.node(parent).first, |child| self.node(*child).next)
    }

    /// The first child with this role.
    pub fn child(&self, parent: Id, role: Role) -> Option<Id> {
        self.children(parent)
            .find(|child| self.node(*child).role == role)
    }

    /// How many nodes there are, to go back to with `forget`.
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Drops every node made since the tree had `length` of them, for a
    /// spelling that is read again. None of them may have been added to an
    /// older one.
    pub fn forget(&mut self, length: usize) {
        self.nodes.truncate(length);
    }
}
