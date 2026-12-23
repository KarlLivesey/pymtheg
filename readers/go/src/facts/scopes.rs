// SPDX-License-Identifier: MIT
//! The names in scope at a place in a function.

use super::model::ValueId;
use crate::names::Name;

/// Every declaration in force. An inner one hides an outer one of its name.
pub struct Scopes {
    declared: Vec<Declared>,
    /// By name: the innermost declaration, as its index plus one.
    innermost: Vec<usize>,
    /// How many declarations there were when each open scope began.
    begins: Vec<usize>,
}

struct Declared {
    name: Name,
    value: ValueId,
    /// What `innermost` was for this name before.
    hidden: usize,
}

impl Scopes {
    /// For a file with this many names.
    pub fn new(names: usize) -> Self {
        Scopes {
            declared: Vec::new(),
            innermost: vec![0; names],
            begins: Vec::new(),
        }
    }

    pub fn open(&mut self) {
        self.begins.push(self.declared.len());
    }

    pub fn close(&mut self) {
        let begin = self.begins.pop().unwrap_or(0);
        for gone in self.declared.drain(begin..).rev() {
            self.innermost[gone.name.index()] = gone.hidden;
        }
    }

    /// Outside every function there is no scope to declare a name in.
    pub fn is_open(&self) -> bool {
        !self.begins.is_empty()
    }

    pub fn declare(&mut self, name: Name, value: ValueId) {
        let hidden = self.innermost[name.index()];
        self.declared.push(Declared {
            name,
            value,
            hidden,
        });
        self.innermost[name.index()] = self.declared.len();
    }

    pub fn find(&self, name: Name) -> Option<ValueId> {
        let index = self.innermost[name.index()].checked_sub(1)?;
        Some(self.declared[index].value)
    }

    /// As `find`, in the innermost scope only: `a, err := …` writes the
    /// `err` that scope already has.
    pub fn find_innermost(&self, name: Name) -> Option<ValueId> {
        let index = self.innermost[name.index()].checked_sub(1)?;
        let begin = self.begins.last().copied()?;
        (index >= begin).then(|| self.declared[index].value)
    }
}
