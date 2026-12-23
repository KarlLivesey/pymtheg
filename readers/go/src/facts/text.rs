// SPDX-License-Identifier: MIT
//! Texts as the rules see them that were first written in JavaScript.

/// What JavaScript takes for white space, which these rules were written in.
pub fn is_blank(character: char) -> bool {
    match character {
        '\u{85}' => false,
        '\u{feff}' => true,
        _ => character.is_whitespace(),
    }
}

/// The start of a text longer than `most` UTF-16 units, with room for `mark`
/// more; none for a text that is not longer.
pub fn cut(text: &str, most: usize, mark: usize) -> Option<&str> {
    if text.len() <= most {
        return None;
    }
    let mut units = 0;
    let mut kept = 0;
    for (start, character) in text.char_indices() {
        units += character.len_utf16();
        if units <= most - mark {
            kept = start + character.len_utf8();
        }
        if units > most {
            return Some(&text[..kept]);
        }
    }
    None
}
