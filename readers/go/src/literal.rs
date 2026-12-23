// SPDX-License-Identifier: MIT
//! Number, rune and string literals (spec, "Lexical elements"), checked as
//! strictly as Go's own scanner does.

use crate::token::{Fault, Kind};

/// The byte at `at`, 0 past the end. No literal holds a zero byte.
fn byte(source: &str, at: usize) -> u8 {
    source.as_bytes().get(at).copied().unwrap_or(0)
}

/// The number that starts at `start`: its kind and its end.
pub fn number(source: &str, start: usize) -> Result<(Kind, usize), Fault> {
    let (base, mut at) = match (byte(source, start), byte(source, start + 1) | 0x20) {
        (b'0', b'x') => (16, start + 2),
        (b'0', b'o') => (8, start + 2),
        (b'0', b'b') => (2, start + 2),
        _ => (10, start),
    };
    let digits = at;
    let mut kind = Kind::Integer;
    at = skip_digits(source, at, base);
    let mut count = count_digits(&source[digits..at]);
    if byte(source, at) == b'.' {
        if base == 8 || base == 2 {
            return Err(Fault::new(at, "a point in a number that takes none"));
        }
        kind = Kind::Float;
        let fraction = at + 1;
        at = skip_digits(source, fraction, base);
        count += count_digits(&source[fraction..at]);
    }
    if count == 0 {
        return Err(Fault::new(start, "a number without digits"));
    }
    let exponent = byte(source, at) | 0x20;
    if (base == 10 && exponent == b'e') || (base == 16 && exponent == b'p') {
        kind = Kind::Float;
        at += 1;
        if matches!(byte(source, at), b'+' | b'-') {
            at += 1;
        }
        let power = at;
        at = skip_digits(source, power, 10);
        if count_digits(&source[power..at]) == 0 {
            return Err(Fault::new(at, "an exponent without digits"));
        }
    } else if matches!(exponent, b'e' | b'p') {
        return Err(Fault::new(at, "an exponent the number's base has not"));
    } else if base == 16 && kind == Kind::Float {
        return Err(Fault::new(start, "a hexadecimal fraction without a `p`"));
    }
    if byte(source, at) == b'i' {
        kind = Kind::Imaginary;
        at += 1;
    }
    let text = &source[start..at];
    if !separated(text, base) {
        return Err(Fault::new(start, "`_` must separate digits"));
    }
    // Only an integer's digits must fit its base, and one that starts with 0
    // is octal: `08.5`, `08i` and, as Go has it, `0b2i` are fine.
    let largest = match base {
        _ if kind != Kind::Integer => b'9',
        2 => b'1',
        8 => b'7',
        10 if text.starts_with('0') => b'7',
        _ => b'9',
    };
    let wrong = |digit: u8| digit.is_ascii_digit() && digit > largest;
    match source[digits..at].bytes().position(wrong) {
        Some(index) => Err(Fault::new(
            digits + index,
            "a digit the number's base has not",
        )),
        None => Ok((kind, at)),
    }
}

/// Past the digits and separators at `at`. Bases below 16 take every decimal
/// digit here: one too large is reported as such, not as a second number.
fn skip_digits(source: &str, at: usize, base: u32) -> usize {
    let digit = |byte: &u8| {
        *byte == b'_' || byte.is_ascii_digit() || (base == 16 && byte.is_ascii_hexdigit())
    };
    at + source.as_bytes()[at..]
        .iter()
        .take_while(|byte| digit(byte))
        .count()
}

fn count_digits(text: &str) -> usize {
    text.bytes().filter(|byte| *byte != b'_').count()
}

/// Whether every `_` stands between two digits of the number's base, or
/// between the base's prefix and a digit.
fn separated(text: &str, base: u32) -> bool {
    let is_digit = |at: usize| {
        let byte = text.as_bytes().get(at);
        byte.is_some_and(|byte| char::from(*byte).is_digit(base.max(10)))
    };
    text.bytes().enumerate().all(|(at, byte)| {
        let after_prefix = base != 10 && at == 2;
        byte != b'_' || ((after_prefix || (at > 0 && is_digit(at - 1))) && is_digit(at + 1))
    })
}

/// The end of the rune literal that starts at `start`.
pub fn rune(source: &str, start: usize) -> Result<usize, Fault> {
    let unterminated = || Fault::new(start, "rune not terminated");
    let end = match source[start + 1..].chars().next() {
        None | Some('\n') => return Err(unterminated()),
        Some('\'') => return Err(Fault::new(start, "a rune without a character")),
        Some('\\') => escape(source, start + 1, b'\'')?,
        Some(character) => start + 1 + character.len_utf8(),
    };
    if byte(source, end) == b'\'' {
        return Ok(end + 1);
    }
    let line = source[end..].lines().next().unwrap_or("");
    if line.contains('\'') {
        Err(Fault::new(start, "more than one character in a rune"))
    } else {
        Err(unterminated())
    }
}

/// The end of the interpreted string literal that starts at `start`.
pub fn string(source: &str, start: usize) -> Result<usize, Fault> {
    let mut at = start + 1;
    loop {
        match source.as_bytes().get(at) {
            Some(b'"') => return Ok(at + 1),
            None | Some(b'\n') => return Err(Fault::new(start, "string not terminated")),
            Some(b'\\') => at = escape(source, at, b'"')?,
            Some(_) => at += 1,
        }
    }
}

/// The end of the raw string literal that starts at `start`.
pub fn raw_string(source: &str, start: usize) -> Result<usize, Fault> {
    match source[start + 1..].find('`') {
        Some(length) => Ok(start + 1 + length + 1),
        None => Err(Fault::new(start, "raw string not terminated")),
    }
}

/// The end of the escape sequence whose `\` is at `start`, in a literal
/// between `quote`s.
fn escape(source: &str, start: usize, quote: u8) -> Result<usize, Fault> {
    let invalid = || Fault::new(start, "invalid escape sequence");
    let (digits, length, base, largest) = match byte(source, start + 1) {
        b'a' | b'b' | b'f' | b'n' | b'r' | b't' | b'v' | b'\\' => return Ok(start + 2),
        letter if letter == quote => return Ok(start + 2),
        b'0'..=b'7' => (start + 1, 3, 8, 255),
        b'x' => (start + 2, 2, 16, 255),
        b'u' => (start + 2, 4, 16, 0x10_FFFF),
        b'U' => (start + 2, 8, 16, 0x10_FFFF),
        _ => return Err(invalid()),
    };
    let text = source.get(digits..digits + length).ok_or_else(invalid)?;
    if !text.chars().all(|digit| digit.is_digit(base)) {
        return Err(invalid());
    }
    let value = u32::from_str_radix(text, base).map_err(|_| invalid())?;
    // `\u` and `\U` name a character: not a surrogate, nor past the last.
    let character = length < 4 || char::from_u32(value).is_some();
    if value <= largest && character {
        Ok(digits + length)
    } else {
        Err(invalid())
    }
}
