// SPDX-License-Identifier: MIT
//! A file's facts as the JSON text of its `ParseResult` (src/graph/types.ts),
//! with places in UTF-16 units. Fields come in the order the reader before
//! this one gave them, so that stored records stay equal.

use super::Limit;
use super::constraints::FileName;
use super::json::{Json, Places, boolean};
use super::model::{Facts, Function, Signature, Span, Symbol, SymbolData, TypeFacts};
use crate::parser::File;

/// The `ParseResult` of a file that could be read, unless it is longer than
/// `json::MOST`. Links, notes and fingerprints are not part of it yet.
pub fn write(file: &File, facts: &Facts, file_name: &str) -> Result<String, Limit> {
    let mut out = Writer::new(file, facts, file_name);
    out.raw(r#"{"status":"clean","diagnostics":[],"symbols":["#);
    for (index, symbol) in facts.symbols.iter().enumerate() {
        out.json.comma(index);
        out.symbol(index, symbol);
    }
    out.raw(r#"],"links":[],"data":{"go":"#);
    out.file_facts();
    out.raw("}}");
    if out.json.is_full() {
        return Err(Limit::Size);
    }
    Ok(out.json.into_string())
}

pub(super) struct Writer<'a> {
    pub json: Json,
    pub facts: &'a Facts,
    pub file_name: FileName<'a>,
    pub file: &'a File<'a>,
    places: Places,
    /// Each symbol's key, as a JSON string.
    keys: Vec<String>,
}

impl<'a> Writer<'a> {
    fn new(file: &'a File, facts: &'a Facts, file_name: &'a str) -> Self {
        let places = Places::new(file.source);
        let key = |symbol: &Symbol| {
            let mut key = Json::default();
            match symbol.data {
                SymbolData::File => key.string("file"),
                _ => {
                    let start = places.of(symbol.span.start);
                    key.string(&format!("{}:{start}:{}", symbol.kind, symbol.identity))
                }
            };
            key.into_string()
        };
        let keys = facts.symbols.iter().map(key).collect();
        Writer {
            json: Json::default(),
            facts,
            file_name: FileName::read(file_name),
            file,
            places,
            keys,
        }
    }

    pub fn raw(&mut self, text: &str) -> &mut Json {
        self.json.raw(text)
    }

    pub fn source(&self, span: Span) -> &'a str {
        &self.file.source[span.start..span.end]
    }

    fn range(&mut self, span: Span) {
        let (start, end) = (self.places.of(span.start), self.places.of(span.end));
        self.raw(r#"{"start":"#).number(start);
        self.raw(r#","end":"#).number(end).raw("}");
    }

    pub fn list<T>(&mut self, items: &[T], mut write: impl FnMut(&mut Self, &T)) {
        self.raw("[");
        for (index, item) in items.iter().enumerate() {
            self.json.comma(index);
            write(self, item);
        }
        self.raw("]");
    }

    // ---- symbols

    fn symbol(&mut self, index: usize, symbol: &Symbol) {
        self.json.raw(r#"{"key":"#).raw(&self.keys[index]);
        self.raw(r#","name":"#).string(&symbol.name);
        self.raw(r#","kind":"#).string(symbol.kind);
        self.raw(r#","identity":"#).string(&symbol.identity);
        self.raw(r#","range":"#);
        self.range(symbol.span);
        self.raw(r#","data":"#);
        self.symbol_data(&symbol.data);
        self.raw("}");
    }

    fn symbol_data(&mut self, data: &SymbolData) {
        match data {
            SymbolData::File => self.file_data(),
            SymbolData::Function(function) => self.function(function),
            SymbolData::InterfaceMethod { owner, signature } => {
                self.raw(r#"{"owner":"#).string(owner);
                self.raw(r#","interface":true,"#);
                self.signature(signature);
            }
            SymbolData::Field {
                owner,
                type_,
                value,
                unnamed,
            } => {
                self.raw(r#"{"owner":"#).string(owner);
                if let Some(type_) = type_ {
                    self.raw(r#","t":"#);
                    self.type_reference(type_);
                }
                self.raw(r#","v":"#);
                self.value(*value);
                self.flag("anonymous", *unnamed);
            }
            SymbolData::EmbeddedField {
                owner,
                type_,
                pointer,
                unnamed,
            } => {
                self.raw(r#"{"owner":"#).string(owner);
                self.raw(r#","t":"#);
                self.type_reference(type_);
                self.raw(r#","embedded":true,"pointer":"#)
                    .raw(boolean(*pointer));
                self.flag("anonymous", *unnamed);
            }
            SymbolData::Value(value) => {
                self.raw(r#"{"d":"#);
                self.value(*value);
            }
            SymbolData::Type(facts) => return self.type_facts(facts),
            SymbolData::UnnamedStruct => {
                self.raw(r#"{"local":true,"anonymous":true"#);
            }
        }
        self.raw("}");
    }

    /// `,"name":true`, where a field is left out rather than false.
    pub fn flag(&mut self, name: &str, set: bool) {
        if set {
            self.raw(",").string(name).raw(":true");
        }
    }

    fn file_data(&mut self) {
        let test = boolean(self.file_name.test);
        self.raw(r#"{"test":"#).raw(test);
        if let Some(package) = self.facts.package {
            let package = self.source(package);
            self.raw(r#","package":"#).string(package);
        }
        if let Some(build) = &self.facts.build {
            self.raw(r#","build":"#).string(build);
        }
        if let Some(system) = self.file_name.system {
            self.raw(r#","goos":"#).string(system);
        }
        if let Some(processor) = self.file_name.processor {
            self.raw(r#","goarch":"#).string(processor);
        }
    }

    fn function(&mut self, function: &Function) {
        self.raw("{");
        if let Some(receiver) = &function.receiver {
            let type_ = receiver
                .type_
                .map_or("?", |name| self.file.names.text(name));
            self.raw(r#""receiver":"#).string(type_);
            self.raw(r#","pointer":"#)
                .raw(boolean(receiver.pointer))
                .raw(",");
        }
        self.signature(&function.signature);
        self.flag("generic", function.generic);
    }

    fn signature(&mut self, signature: &Signature) {
        self.raw(r#""results":"#);
        self.values(&signature.results);
        self.raw(r#","sig":"#).raw(&signature.term);
    }

    fn type_facts(&mut self, facts: &TypeFacts) {
        let start = self.json.place();
        self.flag("generic", facts.generic);
        self.flag("local", facts.local);
        if let Some(target) = &facts.target {
            self.raw(r#","target":"#).raw(target);
        }
        if let Some(underlying) = &facts.underlying {
            self.raw(r#","underlying":"#);
            self.type_reference(underlying);
        }
        if let Some(value) = facts.value {
            self.raw(r#","v":"#);
            self.value(value);
        }
        self.flag("underlyingPointer", facts.underlying_pointer);
        if let Some(results) = &facts.results {
            self.raw(r#","fn":"#);
            self.values(results);
        }
        if let Some(shape) = facts.shape {
            self.raw(r#","shape":"#).string(shape);
        }
        self.flag("constraint", facts.constraint);
        // Every field brought a comma; the first one's is the brace's place.
        let fields = self.json.cut_off(start);
        let fields = fields.strip_prefix(',').unwrap_or_default();
        self.raw("{").raw(fields).raw("}");
    }

    // ---- the file's own facts

    fn import(&mut self, import: usize) {
        let import = &self.facts.imports[import];
        let path = self.source(import.path);
        self.raw(r#"{"path":"#).string(path);
        if let Some(alias) = import.alias {
            let alias = self.source(alias);
            self.raw(r#","alias":"#).string(alias);
        }
        self.raw("}");
    }

    fn file_facts(&mut self) {
        self.raw(r#"{"imports":["#);
        for import in 0..self.facts.imports.len() {
            self.json.comma(import);
            self.import(import);
        }
        let test = boolean(self.file_name.test);
        self.raw(r#"],"test":"#).raw(test);
        if let Some(processor) = self.file_name.processor {
            self.raw(r#","goarch":"#).string(processor);
        }
        if let Some(system) = self.file_name.system {
            self.raw(r#","goos":"#).string(system);
        }
        if let Some(build) = &self.facts.build {
            self.raw(r#","build":"#).string(build);
        }
        if let Some(package) = self.facts.package {
            let name = self.source(package);
            self.raw(r#","package":"#).string(name);
            self.raw(r#","packageRange":"#);
            self.range(package);
        }
        let facts = self.facts;
        if !facts.predeclared.is_empty() {
            self.raw(r#","predeclared":"#);
            self.list(&facts.predeclared, |out, used| {
                let name = out.source(used.span);
                out.raw(r#"{"n":"#).string(name);
                out.raw(r#","k":"#).string(used.place);
                let (start, end) = (out.places.of(used.span.start), out.places.of(used.span.end));
                out.raw(r#","s":"#).number(start);
                out.raw(r#","e":"#).number(end);
                out.json.raw(r#","src":"#).raw(&out.keys[used.source.0]);
                out.raw("}");
            });
        }
        self.raw("}");
    }
}
