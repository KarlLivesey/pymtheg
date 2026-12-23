// SPDX-License-Identifier: MIT
//! What a file declares and uses, as the resolver reads it: the types of
//! src/graph/languages/go/model.ts, before they are written as JSON.

use std::collections::HashMap;
use std::rc::Rc;

use crate::names::Name;

/// Places in the file, in bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

/// Everything a file says, before it is written.
#[derive(Default)]
pub struct Facts {
    pub symbols: Vec<Symbol>,
    pub links: Vec<Link>,
    pub values: Vec<Value>,
    pub variables: Vec<Variable>,
    pub imports: Vec<Import>,
    pub package: Option<Span>,
    /// The build constraint before the package clause.
    pub build: Option<String>,
    pub predeclared: Vec<PredeclaredUse>,
    pub bodies: Vec<Body>,
    /// The identity of each unnamed struct type's symbol, by its start.
    pub unnamed_structs: HashMap<usize, Rc<str>>,
}

/// A symbol's place in `Facts::symbols`; the file itself is the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SymbolId(pub usize);

pub const FILE: SymbolId = SymbolId(0);

pub struct Symbol {
    pub kind: &'static str,
    pub name: Rc<str>,
    pub identity: Rc<str>,
    pub span: Span,
    pub data: SymbolData,
}

pub enum SymbolData {
    File,
    Function(Function),
    /// A method an interface names.
    InterfaceMethod {
        owner: Rc<str>,
        signature: Signature,
    },
    Field {
        owner: Rc<str>,
        type_: Option<TypeReference>,
        value: ValueId,
        /// Its struct has no name.
        unnamed: bool,
    },
    EmbeddedField {
        owner: Rc<str>,
        type_: TypeReference,
        pointer: bool,
        unnamed: bool,
    },
    /// A package's variable or constant.
    Value(ValueId),
    Type(TypeFacts),
    UnnamedStruct,
}

pub struct Function {
    pub receiver: Option<Receiver>,
    pub signature: Signature,
    pub generic: bool,
    /// The results that are always a function literal of its own, or nil.
    pub closures: Vec<usize>,
}

pub struct Receiver {
    /// None when the receiver's type is not a plain name.
    pub type_: Option<Name>,
    pub pointer: bool,
}

pub struct Signature {
    pub results: Vec<ValueId>,
    /// The type as a term, written as JSON (terms.rs).
    pub term: String,
}

#[derive(Default)]
pub struct TypeFacts {
    pub generic: bool,
    /// Declared in a function.
    pub local: bool,
    /// What an alias stands for, as a term.
    pub target: Option<String>,
    pub underlying: Option<TypeReference>,
    /// `type P *T`: such a type has no methods of its own.
    pub underlying_pointer: bool,
    /// A value of this type, when it is written as a type literal.
    pub value: Option<ValueId>,
    /// The results of a named function type.
    pub results: Option<Vec<ValueId>>,
    /// An alias of a struct or an interface literal has its members itself.
    pub shape: Option<&'static str>,
    /// An interface that only constrains type parameters.
    pub constraint: bool,
}

/// A function's body, for what observes a run.
pub struct Body {
    pub symbol: SymbolId,
    pub kind: &'static str,
    /// Its `{`, or the declaration's end without one.
    pub start: usize,
    /// The one statement `panic("… not implemented …")`.
    pub unimplemented: Option<Span>,
}

/// A value's place in `Facts::values`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ValueId(pub u32);

/// A local variable's place in `Facts::variables`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VariableId(pub u32);

/// What stands before a named type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Qualifier {
    /// Nothing: a type of the package, or of a function.
    None,
    /// Nothing, and the name is one Go declares itself.
    Predeclared,
    Package(Name),
}

/// A named type as written: `T`, `*T`, `p.T` and `G[int]` all come to this.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TypeReference {
    pub qualifier: Qualifier,
    pub name: Name,
    /// The identity of a type declared in a function.
    pub local: Option<Rc<str>>,
}

/// What a file alone can say of a value (`Desc` in model.ts).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    /// A name no scope of the file declares.
    Name(Name),
    Selector(ValueId, Name),
    /// A value of a named type.
    Of(TypeReference),
    /// Result `index` of a call. `builtin` is the result when the callee
    /// turns out to be Go's own `new`, `make` or `append`.
    Call {
        callee: ValueId,
        index: usize,
        builtin: Option<ValueId>,
    },
    /// `x[…]`: a function or type with type arguments, or an element.
    /// `argument` is a name that would have to be a type.
    Instance {
        of: ValueId,
        argument: Option<ValueId>,
    },
    Element(ValueId),
    Key(ValueId),
    Container {
        element: ValueId,
        key: Option<ValueId>,
        channel: bool,
    },
    Function(Vec<ValueId>),
    /// A value of a type parameter, with its constraint when that is one
    /// named type.
    OfTypeParameter(Option<TypeReference>),
    /// A local without an evident type. For a value of an unnamed struct or
    /// interface: the named types it embeds, its fields or methods, and the
    /// start of the struct type, by which its symbol is found.
    Unnamed {
        embedded: Vec<ValueId>,
        members: Vec<(Name, ValueId)>,
        structure: Option<usize>,
    },
    /// A value whose type defeats looking for members.
    Opaque,
    LocalType(LocalType),
    /// A local variable: what is known of it is settled when the facts are
    /// written, once every write has been seen.
    Variable(VariableId),
    /// Not described. `part` is what is written in it; `stars` counts the
    /// `*` before the name it then is.
    Unknown {
        part: Option<ValueId>,
        stars: usize,
    },
}

impl Value {
    pub const UNEVIDENT: Value = Value::Unnamed {
        embedded: Vec::new(),
        members: Vec::new(),
        structure: None,
    };
    pub const UNKNOWN: Value = Value::Unknown {
        part: None,
        stars: 0,
    };
}

/// A type that a function declares, or a type parameter.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LocalType {
    Declared(Rc<str>),
    Parameter(Option<TypeReference>),
}

/// A local variable: its declared value and every later write.
#[derive(Debug)]
pub struct Variable {
    pub name: Name,
    /// The identifier that declares it.
    pub span: Span,
    pub value: ValueId,
    /// What a call of it calls, where that is not `value`: an explicit
    /// function type or an index expression hides it.
    pub callee: Option<ValueId>,
    pub origin: Origin,
    pub writes: Vec<Write>,
    /// Some write cannot be known: its address is taken, or a range, a
    /// receive or `op=` assigns to it.
    pub written_unseen: bool,
}

#[derive(Debug)]
pub struct Write {
    pub value: ValueId,
    /// It assigns a function literal.
    pub literal: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    /// A parameter, result or receiver: its value is the caller's.
    Parameter,
    /// Declared without a value.
    Zero,
    /// Declared with a value; `literal` when that is a function literal.
    Initialized { literal: bool },
    /// Declared with a named type, whose methods can write it through a
    /// pointer that is not seen.
    NamedType,
}

pub struct Link {
    pub source: SymbolId,
    pub kind: &'static str,
    pub target: Target,
    pub span: Span,
    pub data: LinkData,
}

/// How a link writes what it leads to.
pub enum Target {
    /// The source there, without blanks and cut when long.
    Written(Span),
    /// A plain name, as it is.
    Name(Name),
    /// `p.X`, whatever stands between.
    OfPackage(Name, Name),
    Symbol(SymbolId),
    /// An import's path, by its place in `Facts::imports`.
    Import(usize),
}

pub enum LinkData {
    Child(SymbolId),
    Import(usize),
    Type(TypeReference),
    Embedded { type_: TypeReference, pointer: bool },
    Expression(Expression),
}

pub struct Expression {
    pub value: ValueId,
    /// The name is one of Go's own functions.
    pub builtin_name: bool,
    /// A call of a parameter, result or receiver: its value is the caller's.
    pub parameter: Option<VariableId>,
    /// A call of a local that only ever holds one function literal.
    pub literal: Option<VariableId>,
}

pub struct Import {
    /// As written between its quotes.
    pub path: Span,
    pub alias: Option<Span>,
}

/// A use of a name Go declares itself. It becomes a link only when the
/// package declares the name too, which one file cannot tell.
pub struct PredeclaredUse {
    /// `value`, `type`, or `call` for a conversion.
    pub place: &'static str,
    pub span: Span,
    pub source: SymbolId,
}

impl From<&crate::tree::Node> for Span {
    fn from(node: &crate::tree::Node) -> Self {
        Span {
            start: node.start,
            end: node.end,
        }
    }
}
