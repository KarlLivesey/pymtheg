// SPDX-License-Identifier: MIT
//! JSON text, and places as JavaScript counts them.

use std::ops::Range;

/// The most that is said of a file: a backstop, so that none takes all
/// memory. A struct in which every field names two fields of the next one
/// doubles with each level, and twenty lines of it would. The longest answer
/// found for a file of a published module has 72 million bytes.
pub const MOST: usize = 128 * 1024 * 1024;

/// JSON text in the making.
#[derive(Default)]
pub struct Json {
    text: String,
    full: bool,
}

impl Json {
    /// Text that is JSON already. Every other text comes through here too.
    pub fn raw(&mut self, text: &str) -> &mut Self {
        self.full |= self.text.len() + text.len() > MOST;
        if !self.full {
            self.text.push_str(text);
        }
        self
    }

    /// Whether more than `MOST` would have been written. The text is of no
    /// use then, and whoever writes it stops.
    pub fn is_full(&self) -> bool {
        self.full
    }

    /// Counts as too long from here on.
    pub fn fill(&mut self) {
        self.full = true;
    }

    pub fn number(&mut self, number: usize) -> &mut Self {
        self.raw(&number.to_string())
    }

    /// A string, written as `JSON.stringify` does.
    pub fn string(&mut self, text: &str) -> &mut Self {
        self.raw("\"");
        let mut written = 0;
        for (at, byte) in text.bytes().enumerate() {
            if byte >= b' ' && byte != b'"' && byte != b'\\' {
                continue;
            }
            self.raw(&text[written..at]);
            written = at + 1;
            match byte {
                b'"' => self.raw("\\\""),
                b'\\' => self.raw("\\\\"),
                b'\n' => self.raw("\\n"),
                b'\t' => self.raw("\\t"),
                b'\r' => self.raw("\\r"),
                0x08 => self.raw("\\b"),
                0x0c => self.raw("\\f"),
                _ => self.raw(&format!("\\u{byte:04x}")),
            };
        }
        self.raw(&text[written..]).raw("\"")
    }

    /// Before every item of a list but the first.
    pub fn comma(&mut self, index: usize) -> &mut Self {
        self.raw(if index > 0 { "," } else { "" })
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
        self.full |= self.text.len() + range.len() > MOST;
        if !self.full {
            self.text.extend_from_within(range);
        }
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
