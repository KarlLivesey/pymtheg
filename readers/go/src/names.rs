// SPDX-License-Identifier: MIT
//! The identifiers of one file as numbers, so that comparing two is
//! comparing numbers. Go's keywords come first and have fixed ones.

use crate::token::Kind;

/// An identifier's number within its file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Name(u32);

/// Go's keywords, in the order of their numbers.
const KEYWORDS: [(&str, Kind); 25] = [
    ("break", Kind::Break),
    ("case", Kind::Case),
    ("chan", Kind::Chan),
    ("const", Kind::Const),
    ("continue", Kind::Continue),
    ("default", Kind::Default),
    ("defer", Kind::Defer),
    ("else", Kind::Else),
    ("fallthrough", Kind::Fallthrough),
    ("for", Kind::For),
    ("func", Kind::Func),
    ("go", Kind::Go),
    ("goto", Kind::Goto),
    ("if", Kind::If),
    ("import", Kind::Import),
    ("interface", Kind::Interface),
    ("map", Kind::Map),
    ("package", Kind::Package),
    ("range", Kind::Range),
    ("return", Kind::Return),
    ("select", Kind::Select),
    ("struct", Kind::Struct),
    ("switch", Kind::Switch),
    ("type", Kind::Type),
    ("var", Kind::Var),
];

/// An open-addressing table over the file's own text: a name's text is kept
/// only as its first place in the file.
pub struct Names<'a> {
    source: &'a str,
    /// Each name's text, by its number.
    texts: Vec<&'a str>,
    /// Slots of a name's number plus one, 0 when empty. A power of two long.
    slots: Vec<u32>,
}

impl<'a> Names<'a> {
    pub fn new(source: &'a str) -> Self {
        let mut names = Names {
            source,
            texts: Vec::new(),
            slots: vec![0; 1024],
        };
        for (keyword, _) in KEYWORDS {
            names.add(keyword);
        }
        names
    }

    /// The name written at `start..end` of the file.
    pub fn at(&mut self, start: usize, end: usize) -> Name {
        self.add(&self.source[start..end])
    }

    pub fn text(&self, name: Name) -> &'a str {
        self.texts[name.0 as usize]
    }

    /// The keyword a name is, if it is one.
    pub fn keyword(name: Name) -> Option<Kind> {
        KEYWORDS.get(name.0 as usize).map(|(_, kind)| *kind)
    }

    fn add(&mut self, text: &'a str) -> Name {
        let slot = self.slot(text);
        if self.slots[slot] != 0 {
            return Name(self.slots[slot] - 1);
        }
        self.texts.push(text);
        self.slots[slot] = self.texts.len() as u32;
        if self.texts.len() * 2 > self.slots.len() {
            self.grow();
        }
        Name(self.texts.len() as u32 - 1)
    }

    /// The slot that holds `text`, or the empty one it belongs in.
    fn slot(&self, text: &str) -> usize {
        let mask = self.slots.len() - 1;
        let mut slot = hash(text) & mask;
        while self.slots[slot] != 0 && self.texts[self.slots[slot] as usize - 1] != text {
            slot = (slot + 1) & mask;
        }
        slot
    }

    fn grow(&mut self) {
        self.slots = vec![0; self.slots.len() * 2];
        for number in 0..self.texts.len() {
            let slot = self.slot(self.texts[number]);
            self.slots[slot] = number as u32 + 1;
        }
    }
}

fn hash(text: &str) -> usize {
    let mixed = text.bytes().fold(0u32, |hash, byte| {
        (hash.rotate_left(5) ^ u32::from(byte)).wrapping_mul(0x9E37_79B9)
    });
    (mixed >> 7) as usize
}
