// SPDX-License-Identifier: MIT

// Prints src/letters.rs: the characters Go takes for letters and digits
// (spec, "Characters"), from Go's own Unicode tables. Rust's standard library
// only has wider classes, with `²` and `Ⓐ` among them.
package main

import (
	"fmt"
	"unicode"
)

func main() {
	fmt.Print(`// SPDX-License-Identifier: MIT
//! Go's letters and digits (spec, "Characters"). Written by
//! ` + "`go run ./letters`" + ` in ../compare from Go's tables: do not edit.

/// Whether an identifier may start with this character.
pub fn is_letter(character: char) -> bool {
    if character.is_ascii() {
        character.is_ascii_alphabetic() || character == '_'
    } else {
        within(&LETTERS, character)
    }
}

/// Whether an identifier may go on with this character, as with a letter.
pub fn is_digit(character: char) -> bool {
    character.is_ascii_digit() || (!character.is_ascii() && within(&DIGITS, character))
}

/// Whether one of the ranges, which are in order, holds the character.
fn within(ranges: &[(u32, u32)], character: char) -> bool {
    let code = u32::from(character);
    let index = ranges.partition_point(|(_, last)| *last < code);
    ranges.get(index).is_some_and(|(first, _)| *first <= code)
}
`)
	table("LETTERS", unicode.IsLetter)
	table("DIGITS", unicode.IsDigit)
}

// table prints the characters outside ASCII that is holds for, as the first
// and last of each run.
func table(name string, is func(rune) bool) {
	runs := []string{}
	first := rune(-1)
	for r := rune(0x80); r <= unicode.MaxRune+1; r++ {
		if is(r) && first < 0 {
			first = r
		} else if !is(r) && first >= 0 {
			runs = append(runs, fmt.Sprintf("(%#x, %#x),", first, r-1))
			first = -1
		}
	}
	fmt.Printf("\n#[rustfmt::skip]\nstatic %s: [(u32, u32); %d] = [", name, len(runs))
	for i, run := range runs {
		if i%5 == 0 {
			fmt.Print("\n   ")
		}
		fmt.Print(" ", run)
	}
	fmt.Println("\n];")
}
