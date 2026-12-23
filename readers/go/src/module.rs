// SPDX-License-Identifier: MIT
//! What the WebAssembly file offers its host. For each file the host asks
//! for `room`, writes the file's name (without its folder) and right after it
//! the text, both as UTF-8, calls `read` and takes the answer: the JSON text
//! of its `ParseResult`, `answer_size` bytes at the place `read` returned.
//!
//! Nothing is kept from one file to the next but the last answer, so the
//! memory in use is bounded by the largest file.

use std::cell::RefCell;

use crate::facts::Extent;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ANSWER: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Where to write a name and a text of at most `size` bytes together.
#[unsafe(no_mangle)]
pub extern "C" fn room(size: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        *input = vec![0; size];
        input.as_mut_ptr()
    })
}

/// Reads the file written since `room`; with `declarations_only`, no bodies,
/// notes or fingerprints.
#[unsafe(no_mangle)]
pub extern "C" fn read(name_size: usize, text_size: usize, declarations_only: bool) -> *const u8 {
    let input = INPUT.take();
    let (name, rest) = input.split_at(name_size);
    let text = |bytes| std::str::from_utf8(bytes).expect("the host writes UTF-8");
    let extent = if declarations_only {
        Extent::Declarations
    } else {
        Extent::Whole
    };
    ANSWER.set(crate::read(text(&rest[..text_size]), text(name), extent));
    ANSWER.with_borrow(|answer| answer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn answer_size() -> usize {
    ANSWER.with_borrow(String::len)
}
