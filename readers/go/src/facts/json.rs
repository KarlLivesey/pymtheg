// SPDX-License-Identifier: MIT
//! JSON text, and places as JavaScript counts them.

use std::fmt::Write;
use std::ops::Range;

/// JSON text in the making.
#[derive(Default)]
pub struct Json {
    text: String,
}

impl Json {
    /// Text that is JSON already.
    pub fn raw(&mut self, text: &str) -> &mut Self {
        self.text.push_str(text);
        self
    }

    pub fn number(&mut self, number: usize) -> &mut Self {
        // Writing to a string cannot fail.
        let _ = write!(self.text, "{number}");
        self
    }

    /// A string, written as `JSON.stringify` does.
    pub fn string(&mut self, text: &str) -> &mut Self {
        self.text.push('"');
        let mut written = 0;
        for (at, byte) in text.bytes().enumerate() {
            if byte >= b' ' && byte != b'"' && byte != b'\\' {
                continue;
            }
            self.text.push_str(&text[written..at]);
            written = at + 1;
            match byte {
                b'"' => self.text.push_str("\\\""),
                b'\\' => self.text.push_str("\\\\"),
                b'\n' => self.text.push_str("\\n"),
                b'\t' => self.text.push_str("\\t"),
                b'\r' => self.text.push_str("\\r"),
                0x08 => self.text.push_str("\\b"),
                0x0c => self.text.push_str("\\f"),
                _ => {
                    let _ = write!(self.text, "\\u{byte:04x}");
                }
            }
        }
        self.text.push_str(&text[written..]);
        self.text.push('"');
        self
    }

    /// Before every item of a list but the first.
    pub fn comma(&mut self, index: usize) -> &mut Self {
        if index > 0 {
            self.text.push(',');
        }
        self
    }

    /// How much is written: a place to repeat from or go back to.
    pub fn place(&self) -> usize {
        self.text.len()
    }

    /// Takes back what is written from a place on.
    pub fn cut_off(&mut self, place: usize) -> String {
        self.text.split_off(place)
    }

    pub fn truncate(&mut self, length: usize) {
        self.text.truncate(length);
    }

    /// Writes again what stands at a place already.
    pub fn repeat(&mut self, range: Range<usize>) {
        self.text.extend_from_within(range);
    }

    pub fn into_string(self) -> String {
        self.text
    }
}

/// Where UTF-16 places part from bytes: after each character outside ASCII,
/// how far behind they are from there on.
pub struct Places {
    behind: Vec<(usize, usize)>,
}

impl Places {
    pub fn new(source: &str) -> Self {
        let mut behind = Vec::new();
        let mut distance = 0;
        if !source.is_ascii() {
            for (start, character) in source.char_indices() {
                let length = character.len_utf8();
                if length > 1 {
                    distance += length - character.len_utf16();
                    behind.push((start + length, distance));
                }
            }
        }
        Places { behind }
    }

    pub fn of(&self, at: usize) -> usize {
        let index = self.behind.partition_point(|(start, _)| *start <= at);
        let distance = index.checked_sub(1).map_or(0, |index| self.behind[index].1);
        at - distance
    }
}

pub fn boolean(value: bool) -> &'static str {
    if value { "true" } else { "false" }
}
