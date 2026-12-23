// SPDX-License-Identifier: MIT
//! The documentation comment above a declaration (src/graph/doc-comment.ts,
//! with Go's comments).

use super::text::{cut, is_blank};

/// A longer note is cut, in UTF-16 units.
const LONGEST: usize = 1500;
/// How many lines above a declaration are looked at.
const MOST_LINES: usize = 60;

pub struct Note {
    pub text: String,
    /// How many lines the comment, and what stands between, take before the
    /// declaration's.
    pub lines: usize,
}

/// The note above the line that holds `at`.
pub fn above(source: &str, at: usize) -> Option<Note> {
    let declaration = start_of_line(source, at);
    let mut lines = Vec::new();
    let mut first = declaration;
    let mut next = declaration;
    for _ in 0..MOST_LINES {
        if next == 0 {
            break;
        }
        let start = start_of_line(source, next - 1);
        let line = source[start..next - 1].trim_matches(is_blank);
        if !is_directive(line) {
            let Some(text) = line.strip_prefix("//") else {
                if lines.is_empty() && line.ends_with("*/") {
                    return block_note(source, next - 1, declaration);
                }
                break;
            };
            lines.push(text);
            first = start;
        }
        next = start;
    }
    lines.reverse();
    Some(Note {
        text: joined(&lines)?,
        lines: source[first..declaration].matches('\n').count(),
    })
}

/// The note of a `/* … */` that ends on the line that ends at `line_end`, if
/// it begins its own line.
fn block_note(source: &str, line_end: usize, declaration: usize) -> Option<Note> {
    let end = source[..line_end].rfind("*/")?;
    let open = source[..end].rfind("/*")?;
    let first = start_of_line(source, open);
    if !source[first..open].trim_matches(is_blank).is_empty() {
        return None;
    }
    let lines: Vec<&str> = source[open + 2..end]
        .split('\n')
        .map(|line| {
            let line = line.trim_start_matches(is_blank);
            line.strip_prefix('*').unwrap_or(line)
        })
        .collect();
    Some(Note {
        text: joined(&lines)?,
        lines: source[first..declaration].matches('\n').count(),
    })
}

fn start_of_line(source: &str, at: usize) -> usize {
    source[..at].rfind('\n').map_or(0, |end| end + 1)
}

/// A comment that speaks to a tool, as `//go:generate`, `//line` or
/// `//export`: no part of a note.
fn is_directive(line: &str) -> bool {
    let Some(text) = line.strip_prefix("//") else {
        return false;
    };
    if ["line ", "extern ", "export "]
        .iter()
        .any(|word| text.starts_with(word))
    {
        return true;
    }
    let is_part = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let tool = text.bytes().take_while(|byte| is_part(*byte)).count();
    let mut rest = text.bytes().skip(tool);
    tool > 0 && rest.next() == Some(b':') && rest.next().is_some_and(is_part)
}

/// The lines without their common indent and without blank ones around them.
fn joined(lines: &[&str]) -> Option<String> {
    let indent = |line: &&str| {
        line.chars()
            .take_while(|character| is_blank(*character))
            .count()
    };
    let filled = lines
        .iter()
        .filter(|line| !line.trim_matches(is_blank).is_empty());
    let common = filled.map(indent).min()?;
    let without_indent = |line: &&str| {
        let start = line.char_indices().nth(common);
        let rest = start.map_or("", |(start, _)| &line[start..]);
        rest.trim_end_matches(is_blank).to_owned()
    };
    let text = lines
        .iter()
        .map(without_indent)
        .collect::<Vec<_>>()
        .join("\n");
    let text = text.trim_matches(is_blank);
    Some(match cut(text, LONGEST, 1) {
        Some(start) => format!("{start}…"),
        None => text.to_owned(),
    })
}
