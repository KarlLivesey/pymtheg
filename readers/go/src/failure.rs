// SPDX-License-Identifier: MIT
//! A fault as the code graph stores it: a message that names the line, and
//! the whole line's place in UTF-16 units, which JavaScript counts in.

use crate::token::Fault;

#[derive(Debug, PartialEq, Eq)]
pub struct Failure {
    pub message: String,
    pub start: usize,
    pub end: usize,
}

impl Failure {
    pub fn new(source: &str, fault: &Fault) -> Self {
        let (before, after) = source.split_at(fault.at);
        let line_start = before.rfind('\n').map_or(0, |end| end + 1);
        let line_end = after
            .find('\n')
            .map_or(source.len(), |end| fault.at + end + 1);
        let line = before.matches('\n').count() + 1;
        let start = utf16_length(&source[..line_start]);
        Failure {
            message: format!("syntax error in line {line}: {}", fault.message),
            start,
            end: start + utf16_length(&source[line_start..line_end]),
        }
    }

    pub fn to_json(&self) -> String {
        let Failure {
            message,
            start,
            end,
        } = self;
        let message = json_string(message);
        format!("{{\"message\":{message},\"range\":{{\"start\":{start},\"end\":{end}}}}}")
    }
}

fn utf16_length(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// A message quotes the source, so any character can be in it.
fn json_string(text: &str) -> String {
    let mut quoted = String::from('"');
    for character in text.chars() {
        match character {
            '"' | '\\' => quoted.extend(['\\', character]),
            '\0'..='\x1f' => quoted += &format!("\\u{:04x}", u32::from(character)),
            _ => quoted.push(character),
        }
    }
    quoted.push('"');
    quoted
}
