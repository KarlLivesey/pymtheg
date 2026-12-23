// SPDX-License-Identifier: MIT
//! A file's facts as the JSON text of its `ParseResult` (src/graph/types.ts),
//! with places in UTF-16 units. Fields come in the order the reader before
//! this one gave them, so that stored records stay equal.

use super::Limit;
use super::constraints::FileName;
use super::fingerprint::Tokens;
use super::json::{Json, Places, boolean, most_for};
use super::model::{
    Facts, Function, Link, LinkData, Signature, Span, Symbol, SymbolData, SymbolId, Target,
    TypeFacts, VariableId,
};
use super::text::{cut, is_blank};
use super::{Extent, note, surface};
use crate::parser::File;

/// The `ParseResult` of a file that could be read, unless it is longer than
/// `most_for` allows.
pub fn write(file: &File, facts: &Facts, file_name: &str, extent: Extent) -> Result<String, Limit> {
    let mut writer = Writer::new(file, facts, file_name);
    let tokens = (extent == Extent::Whole).then(|| Tokens::new(file));
    // Written first and apart: the surface hashes it without what is only
    // for readers, a note and a fingerprint.
    let data: Vec<String> = facts
        .symbols
        .iter()
        .map(|symbol| writer.apart(|writer| writer.symbol_data(&symbol.data)))
        .collect();
    if writer.json.is_full() {
        return Err(Limit::Size);
    }
    let out = &mut writer;
    out.raw(r#"{"status":"clean","diagnostics":[],"symbols":["#);
    for (index, symbol) in facts.symbols.iter().enumerate() {
        out.json.comma(index);
        out.symbol(index, symbol, &data[index], tokens.as_ref());
    }
    out.raw(r#"],"links":["#);
    for (index, link) in facts.links.iter().enumerate() {
        out.json.comma(index);
        out.link(link);
    }
    out.raw(r#"],"data":{"go":"#);
    out.file_facts();
    if extent == Extent::Whole {
        let surface = surface::hashes(out, &data);
        out.raw(r#","surface":{"global":"#).string(&surface.global);
        out.raw(r#","functions":"#).string(&surface.functions);
        out.raw(r#"},"bodies":{"#);
        out.bodies();
        out.raw("}");
    }
    out.raw("}}");
    if writer.json.is_full() {
        return Err(Limit::Size);
    }
    Ok(writer.json.into_string())
}

pub(super) struct Writer<'a> {
    pub json: Json,
    most: usize,
    pub facts: &'a Facts,
    pub file_name: FileName<'a>,
    pub file: &'a File<'a>,
    places: Places,
    /// Each symbol's key, as a JSON string.
    keys: Vec<String>,
    /// How much was written `apart`.
    apart: usize,
}

impl<'a> Writer<'a> {
    fn new(file: &'a File, facts: &'a Facts, file_name: &'a str) -> Self {
        let places = Places::new(file.source);
        let most = most_for(file.source.len());
        let key = |symbol: &Symbol| {
            let mut key = Json::up_to(usize::MAX);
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
            json: Json::up_to(most),
            most,
            facts,
            file_name: FileName::read(file_name),
            file,
            places,
            keys,
            apart: 0,
        }
    }

    pub fn raw(&mut self, text: &str) -> &mut Json {
        self.json.raw(text)
    }

    pub fn key(&self, symbol: usize) -> &str {
        &self.keys[symbol]
    }

    pub fn source(&self, span: Span) -> &'a str {
        &self.file.source[span.start..span.end]
    }

    /// What `write` writes, by itself. All such texts together may have twice
    /// the length of the answer: the surface repeats what the symbols say.
    pub fn apart(&mut self, write: impl FnOnce(&mut Self)) -> String {
        let around = std::mem::replace(&mut self.json, Json::up_to(self.most));
        write(self);
        let written = std::mem::replace(&mut self.json, around);
        self.apart += written.place();
        if written.is_full() || self.apart > 2 * self.most {
            self.json.fill();
        }
        written.into_string()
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

    fn symbol(&mut self, index: usize, symbol: &Symbol, data: &str, tokens: Option<&Tokens>) {
        self.json.raw(r#"{"key":"#).raw(&self.keys[index]);
        self.raw(r#","name":"#).string(&symbol.name);
        self.raw(r#","kind":"#).string(symbol.kind);
        self.raw(r#","identity":"#).string(&symbol.identity);
        self.raw(r#","range":"#);
        self.range(symbol.span);
        // `data` is an object; what follows joins it before its brace.
        self.raw(r#","data":"#).raw(&data[..data.len() - 1]);
        if let Some(tokens) = tokens {
            let is_file = matches!(symbol.data, SymbolData::File);
            let at = match self.facts.package {
                Some(package) if is_file => package.start,
                _ => symbol.span.start,
            };
            let mut comma = usize::from(data != "{}");
            if let Some(note) = note::above(self.file.source, at) {
                self.json.comma(comma).raw(r#""doc":"#).string(&note.text);
                self.raw(r#","docLines":"#).number(note.lines);
                comma = 1;
            }
            let [signature, body] = tokens.fingerprint(symbol.span);
            self.json.comma(comma).raw(r#""tokenHash":["#);
            self.json.string(&signature).raw(",").string(&body).raw("]");
        }
        self.raw("}}");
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
        if !function.closures.is_empty() {
            self.raw(r#","closures":"#);
            self.list(&function.closures, |out, index| {
                out.json.number(*index);
            });
        }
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

    // ---- links

    fn link(&mut self, link: &Link) {
        self.json
            .raw(r#"{"sourceKey":"#)
            .raw(&self.keys[link.source.0]);
        self.raw(r#","kind":"#).string(link.kind);
        self.raw(r#","targetName":"#);
        self.target(&link.target);
        self.raw(r#","range":"#);
        self.range(link.span);
        self.raw(r#","data":"#);
        match &link.data {
            LinkData::Child(SymbolId(child)) => {
                self.json.raw(r#"{"child":"#).raw(&self.keys[*child]);
                self.raw("}");
            }
            LinkData::Import(import) => self.import(*import),
            LinkData::Type(type_) => {
                self.raw(r#"{"t":"#);
                self.type_reference(type_);
                self.raw("}");
            }
            LinkData::Embedded { type_, pointer } => {
                self.raw(r#"{"t":"#);
                self.type_reference(type_);
                self.raw(r#","pointer":"#).raw(boolean(*pointer)).raw("}");
            }
            LinkData::Expression(expression) => {
                self.raw(r#"{"expr":"#);
                self.value(expression.value);
                self.flag("builtinName", expression.builtin_name);
                self.variable_name("localParameter", expression.parameter);
                self.variable_name("localBinding", expression.literal);
                self.raw("}");
            }
        }
        self.raw("}");
    }

    pub fn target(&mut self, target: &Target) {
        match target {
            Target::Written(span) => {
                let written = compact(self.source(*span));
                self.json.string(&written);
            }
            Target::Name(name) => {
                self.json.string(self.file.names.text(*name));
            }
            Target::OfPackage(package, name) => {
                let names = &self.file.names;
                let written = format!("{}.{}", names.text(*package), names.text(*name));
                self.json.string(&written);
            }
            Target::Symbol(symbol) => {
                self.json.string(&self.facts.symbols[symbol.0].identity);
            }
            Target::Import(import) => {
                let path = self.source(self.facts.imports[*import].path);
                self.json.string(path);
            }
        }
    }

    pub fn import(&mut self, import: usize) {
        let import = &self.facts.imports[import];
        let path = self.source(import.path);
        self.raw(r#"{"path":"#).string(path);
        if let Some(alias) = import.alias {
            let alias = self.source(alias);
            self.raw(r#","alias":"#).string(alias);
        }
        self.raw("}");
    }

    fn variable_name(&mut self, field: &str, variable: Option<VariableId>) {
        let Some(variable) = variable else {
            return;
        };
        let variable = &self.facts.variables[variable.0 as usize];
        let name = self.file.names.text(variable.name);
        self.raw(",").string(field).raw(r#":{"name":"#).string(name);
        let Span { start, end } = variable.span;
        let (start, end) = (self.places.of(start), self.places.of(end));
        self.raw(r#","start":"#).number(start);
        self.raw(r#","end":"#).number(end).raw("}");
    }

    // ---- the file's own facts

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

    fn bodies(&mut self) {
        let facts = self.facts;
        for (index, body) in facts.bodies.iter().enumerate() {
            self.json.comma(index).raw(&self.keys[body.symbol.0]);
            let start = self.places.of(body.start);
            self.raw(r#":{"body":{"kind":"#).string(body.kind);
            self.raw(r#","start":"#).number(start).raw("}");
            if let Some(call) = body.unimplemented {
                self.raw(r#","failFastAt":"#);
                self.range(call);
            }
            self.raw("}");
        }
    }
}

/// A callee or type as a link names it: without blanks, and not all of a
/// long one.
fn compact(written: &str) -> String {
    const LONGEST: usize = 120;
    const CUT: &str = "...";
    let text = written.replace(is_blank, "");
    match cut(&text, LONGEST, CUT.len()) {
        Some(start) => format!("{start}{CUT}"),
        None => text,
    }
}
