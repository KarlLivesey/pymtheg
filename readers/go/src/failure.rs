// SPDX-License-Identifier: MIT
//! A fault as the code graph stores it: a message that names the line, and
//! the whole line's place in UTF-16 units, which JavaScript counts in.

use crate::facts::Limit;
use crate::facts::json::{Json, most_for};
use crate::facts::model::Span;
use crate::token::Fault;

#[derive(Debug, PartialEq, Eq)]
pub struct Failure {
    pub message: String,
    pub start: usize,
    pub end: usize,
}

impl Failure {
    pub fn new(source: &str, fault: &Fault) -> Self {
        // The end of the file is after what is written last, not on the empty
        // line that follows it.
        let at = fault.at.min(source.trim_end().len());
        let (before, after) = source.split_at(at);
        let line_start = before.rfind('\n').map_or(0, |end| end + 1);
        let line_end = after.find('\n').map_or(source.len(), |end| at + end + 1);
        let line = before.matches('\n').count() + 1;
        let start = utf16_length(&source[..line_start]);
        Failure {
            message: format!("syntax error in line {line}: {}", fault.message),
            start,
            end: start + utf16_length(&source[line_start..line_end]),
        }
    }

    /// A valid file whose facts are not given.
    pub fn limit(source: &str, limit: &Limit) -> Self {
        match limit {
            Limit::Depth(place) => Self::too_deep(source, *place),
            Limit::Size => Failure {
                message: format!(
                    "what it declares takes more than {} MiB",
                    most_for(source.len()) >> 20
                ),
                start: 0,
                end: utf16_length(source),
            },
        }
    }

    fn too_deep(source: &str, place: Span) -> Self {
        let before = &source[..place.start];
        let line = before.matches('\n').count() + 1;
        let line_start = before.rfind('\n').map_or(0, |end| end + 1);
        let column = utf16_length(&before[line_start..]) + 1;
        let start = utf16_length(before);
        Failure {
            message: format!("line {line}, column {column}: nesting deeper than 500 levels"),
            start,
            end: start + utf16_length(&source[place.start..place.end]),
        }
    }

    /// The `ParseResult` of a file that cannot be read.
    pub fn to_json(&self) -> String {
        let mut out = Json::up_to(usize::MAX);
        out.raw(r#"{"status":"failed","diagnostics":[{"message":"#);
        out.string(&self.message);
        out.raw(r#","range":{"start":"#).number(self.start);
        out.raw(r#","end":"#).number(self.end);
        out.raw(r#"}}],"symbols":[],"links":[]}"#);
        out.into_string()
    }
}

fn utf16_length(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}
