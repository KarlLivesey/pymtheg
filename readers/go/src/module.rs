// SPDX-License-Identifier: MIT
//! What the WebAssembly file offers its host. For each file the host asks
//! for `room`, writes the text there as UTF-8, calls `read` and takes the
//! answer, `answer_size` bytes of UTF-8 at the place `read` returned: empty
//! when the file can be read, else its failure as JSON.
//!
//! Nothing is kept from one file to the next but the last answer, so the
//! memory in use is bounded by the largest file.

use std::cell::RefCell;

thread_local! {
    static TEXT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static ANSWER: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Where to write a text of at most `size` bytes.
#[unsafe(no_mangle)]
pub extern "C" fn room(size: usize) -> *mut u8 {
    TEXT.with_borrow_mut(|text| {
        *text = vec![0; size];
        text.as_mut_ptr()
    })
}

/// Reads the `size` bytes written since `room`.
#[unsafe(no_mangle)]
pub extern "C" fn read(size: usize) -> *const u8 {
    let mut text = TEXT.take();
    text.truncate(size);
    let answer = match std::str::from_utf8(&text) {
        Ok(source) => crate::failure(source).map(|failure| failure.to_json()),
        Err(_) => unreachable!("the host writes UTF-8"),
    };
    ANSWER.set(answer.unwrap_or_default());
    ANSWER.with_borrow(|answer| answer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn answer_size() -> usize {
    ANSWER.with_borrow(String::len)
}
