// SPDX-License-Identifier: MIT
//! Where a file is built: the constraint above its package clause, and the
//! system and processor its name ends with.

use super::text::is_blank;

/// The constraint among the comments before the package clause: the
/// `//go:build` line or, without one, every `// +build` line with a blank
/// line somewhere after it, one per line (they all hold).
pub fn before_package(text: &str) -> Option<String> {
    let mut modern = None;
    let mut legacy = Vec::new();
    for (start, comment) in comments(text) {
        let Some(line) = comment.strip_prefix("//") else {
            continue;
        };
        if let Some(constraint) = after_word(line, "go:build") {
            modern = Some(constraint.to_owned());
        } else if let Some(terms) = after_word(line.trim_start_matches(is_blank), "+build") {
            legacy.push((start, format!("+build {terms}")));
        }
    }
    if modern.is_some() {
        return modern;
    }
    // One directly above `package` is no constraint.
    let last_blank_line = start_of_last_blank_line(text)?;
    legacy.retain(|(start, _)| *start < last_blank_line);
    let lines: Vec<String> = legacy.into_iter().map(|(_, line)| line).collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// What follows `word` and a blank.
fn after_word<'a>(line: &'a str, word: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(word)?;
    let text = rest.trim_matches(is_blank);
    (rest.starts_with(is_blank) && !text.is_empty()).then_some(text)
}

/// Each comment of a text that holds nothing else but blanks.
fn comments(text: &str) -> Vec<(usize, &str)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(skipped) = text[at..].find('/') {
        let start = at + skipped;
        let rest = &text[start..];
        let length = if rest.starts_with("/*") {
            rest.find("*/").map(|end| end + 2)
        } else {
            rest.find('\n')
        };
        at = start + length.unwrap_or(rest.len());
        found.push((start, text[start..at].trim_matches(is_blank)));
    }
    found
}

/// Among the whole lines of a text; its last, unfinished one is not looked at.
fn start_of_last_blank_line(text: &str) -> Option<usize> {
    let mut start = 0;
    let mut last = None;
    for line in text
        .split_inclusive('\n')
        .filter(|line| line.ends_with('\n'))
    {
        if line.trim_matches(is_blank).is_empty() {
            last = Some(start);
        }
        start += line.len();
    }
    last
}

/// The systems and processors Go knows (go/build, "syslist.go").
const SYSTEMS: [&str; 18] = [
    "aix",
    "android",
    "darwin",
    "dragonfly",
    "freebsd",
    "hurd",
    "illumos",
    "ios",
    "js",
    "linux",
    "nacl",
    "netbsd",
    "openbsd",
    "plan9",
    "solaris",
    "wasip1",
    "windows",
    "zos",
];
const PROCESSORS: [&str; 24] = [
    "386",
    "amd64",
    "amd64p32",
    "arm",
    "armbe",
    "arm64",
    "arm64be",
    "loong64",
    "mips",
    "mipsle",
    "mips64",
    "mips64le",
    "mips64p32",
    "mips64p32le",
    "ppc",
    "ppc64",
    "ppc64le",
    "riscv",
    "riscv64",
    "s390",
    "s390x",
    "sparc",
    "sparc64",
    "wasm",
];

/// What a file's name says of where it is built and used.
#[derive(Debug, PartialEq, Eq)]
pub struct FileName<'a> {
    pub test: bool,
    pub system: Option<&'a str>,
    pub processor: Option<&'a str>,
}

impl<'a> FileName<'a> {
    /// `name_linux_arm64_test.go`: each part may be missing.
    pub fn read(name: &'a str) -> Self {
        let test = name.ends_with("_test.go");
        let stem = name.strip_suffix(".go").unwrap_or(name);
        let stem = if test {
            &stem[..stem.len() - "_test".len()]
        } else {
            stem
        };
        let known = |list: &[&str], part: Option<&'a str>| part.filter(|part| list.contains(part));
        let mut read = FileName {
            test,
            system: None,
            processor: None,
        };
        // The first part is the file's own name, whatever it says.
        let Some((_, suffixes)) = stem.split_once('_') else {
            return read;
        };
        let mut last = suffixes.rsplit('_');
        let suffix = last.next();
        read.processor = known(&PROCESSORS, suffix);
        let before = if read.processor.is_some() {
            last.next()
        } else {
            suffix
        };
        read.system = known(&SYSTEMS, before);
        read
    }
}
