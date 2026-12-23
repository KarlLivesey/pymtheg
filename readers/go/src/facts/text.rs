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
