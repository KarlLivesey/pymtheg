// SPDX-License-Identifier: MIT
//! Hashes of what other files' lookups can read of a file: while they stay
//! the same, an edit of this file changes no link of another (`surface` in
//! src/graph/languages/go/incremental.ts).

use super::json::boolean;
use super::model::{Link, LinkData, SymbolData};
use super::write::Writer;
use crate::sha256;

pub struct Surface {
    /// Everything but the ordinary functions.
    pub global: String,
    pub functions: String,
}

/// `data` is each symbol's, without its note and fingerprint, which no
/// lookup reads. Places in the file are not hashed, only their order.
pub(super) fn hashes(out: &mut Writer, data: &[String]) -> Surface {
    let facts = out.facts;
    let place = |index: usize| {
        let span = facts.symbols[index].span;
        (span.start, span.end)
    };
    let mut order: Vec<usize> = (0..facts.symbols.len()).collect();
    order.sort_by(|a, b| {
        let places = place(*a).cmp(&place(*b));
        places.then_with(|| out.key(*a).cmp(out.key(*b)))
    });
    let (functions, others): (Vec<usize>, Vec<usize>) = order.into_iter().partition(|index| {
        let symbol = &facts.symbols[*index];
        let plain = matches!(&symbol.data, SymbolData::Function(data) if data.receiver.is_none());
        plain && &*symbol.name != "init"
    });
    let functions = out.apart(|out| symbols(out, &functions, data));
    let global = out.apart(|out| {
        file(out);
        symbols(out, &others, data);
        out.raw(",");
        embedded(out, &others);
        out.raw("]");
    });
    Surface {
        global: sha256::hex(global.as_bytes()),
        functions: sha256::hex(functions.as_bytes()),
    }
}

fn file(out: &mut Writer) {
    let facts = out.facts;
    out.raw(r#"["clean","#);
    match facts.package {
        Some(package) => {
            let name = out.source(package);
            out.json.string(name);
        }
        None => {
            out.raw("null");
        }
    }
    out.raw(",[");
    for import in 0..facts.imports.len() {
        out.json.comma(import);
        out.import(import);
    }
    out.raw("]");
    let (system, processor) = (out.file_name.system, out.file_name.processor);
    for part in [facts.build.as_deref(), system, processor] {
        out.raw(",");
        match part {
            Some(part) => out.json.string(part),
            None => out.json.raw("null"),
        };
    }
    let test = boolean(out.file_name.test);
    out.raw(",").raw(test).raw(",");
}

fn symbols(out: &mut Writer, chosen: &[usize], data: &[String]) {
    out.raw("[");
    for (count, index) in chosen.iter().enumerate() {
        let symbol = &out.facts.symbols[*index];
        out.json.comma(count).raw("[").string(symbol.kind).raw(",");
        out.json.string(&symbol.name).raw(",");
        out.json.string(&symbol.identity).raw(",");
        out.json.raw(&data[*index]).raw("]");
    }
    out.raw("]");
}

/// Each embedding, its owner as a place among `others`.
fn embedded(out: &mut Writer, others: &[usize]) {
    let mut links: Vec<&Link> = out
        .facts
        .links
        .iter()
        .filter(|link| link.kind == "embeds")
        .collect();
    links.sort_by_key(|link| (link.span.start, link.span.end));
    let mut before = None;
    out.raw("[");
    for (count, link) in links.into_iter().enumerate() {
        let owner = others.iter().position(|index| *index == link.source.0);
        out.json.comma(count).raw("[");
        match owner {
            Some(owner) => out.json.number(owner),
            None => out.json.raw("null"),
        };
        out.raw(",");
        out.target(&link.target);
        // The resolver tells embeddings it cannot name apart by their start.
        let same_start = before == Some(link.span.start);
        out.raw(",").raw(boolean(same_start)).raw(",[");
        before = Some(link.span.start);
        match &link.data {
            LinkData::Embedded { type_, pointer } => {
                out.type_reference(type_);
                out.raw(",").raw(boolean(*pointer));
            }
            LinkData::Type(type_) => {
                out.type_reference(type_);
                out.raw(",null");
            }
            _ => {}
        }
        out.raw("]]");
    }
    out.raw("]");
}
