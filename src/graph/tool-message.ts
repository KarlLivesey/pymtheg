// SPDX-License-Identifier: MIT
/**
 * What a tool (cargo, rustc, rust-analyzer, go) said, as it may be shown and
 * kept. Every text of a tool goes through here before it is either.
 */
import { homedir } from "node:os";
import { sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

const HIDDEN = "…";
/** Longer texts are cut: they are not a message, and take long to search. */
const LONGEST = 4800;
/**
 * Each pattern below reads a text in one way only and looks a bounded way
 * ahead: what a tool says can hold anything, and must not hold up an index.
 */
const AHEAD = `{0,${LONGEST}}`;
/** What an address goes on with, also inside a quoted text. */
const IN = '[^\\s`"<>]';

const HEADER = "\\b(?:(?:proxy-)?authorization|(?:set-)?cookie)";
const SETTING =
  "(?:(?<![\\w-])[\\w-]{1,300}?-(?:token|key|secret|auth)|\\b_\\w{0,300}?(?:auth|passw|token)\\w{0,300})(?![\\w-])";
/** What can stand before a value: quotes, brackets and names such as `Some(`. */
const OPENS = "(?:[\\s\"'\\\\([{]|\\w{1,300}(?:\\s?[([{]|:\\s))*";
/** From a name to its value; after a comma only one that is written as such. */
const GIVES = `["'\\\\]*\\s*(?:[:=]>?|,(?=\\s*(?:["'\\\\]|\\w{0,300}[([{]|\\w{1,300}:\\s?["'\\\\])))${OPENS}`;
const SCHEME = "(?:(?:bearer|basic|digest|token)\\s+)?";

/** Each form a login can have in an address, and what is left of it. */
const LOGINS: readonly (readonly [RegExp, string])[] = [
  // scheme://user:password@host and user:password@host, with any sign in the
  // password. In one pattern, so that the one that begins first is taken: a
  // password can hold what looks like the other. An address that cannot be
  // read may lack its colon; `host:80/@name` is a port.
  [
    new RegExp(
      `((?:(?<![\\w+.-])[\\w+.-]{1,40}:?)?//)[^\\s/?#:@\`"<>]*:(?!\\d+[/?#])${IN}${AHEAD}?@|(?<![\\w./+:%@-])[\\w.+%-]+:(?![:/]|[\\w+.-]{1,30}://)${IN}${AHEAD}?@(?=[\\w[])`,
      "g",
    ),
    "$1",
  ],
  // A token alone with a slash in it: what stands before that is no host.
  [
    new RegExp(
      `(//)(?!localhost/)[^\\s/?#:.@\`"<>]+/${IN}${AHEAD}?(?<!/)@(?=(?!v?\\d)[\\w-]+[.:]|localhost)`,
      "g",
    ),
    "$1",
  ],
  // Any other, and what is left where a password holds an @.
  [new RegExp(`(//)[^\\s/?#\`"<>]*@`, "g"), "$1"],
  [new RegExp(`(%2F%2F)[^\\s/?#&\`"<>]${AHEAD}?%40`, "gi"), "$1"],
  // user@host:path; a version after the @ (`name@1.2.3:`,
  // `path/name@v1.2.3:`) is none.
  [/(?<![\w./+:%@-])[\w.+%@-]+@(?=(?!v?\d)[\w.-]+:)/g, ""],
  // ?token=value and its like.
  [
    /([?&;#](?:[\w.%-]{0,300}?(?:token|key|secret|passw|pwd|auth|sig|cred|session|user|login|jwt|access_code)[\w.%-]{0,300}|pat)=)[^&;\s`"'<>#]*/gi,
    `$1${HIDDEN}`,
  ],
  // A request's headers and npm's settings, also as a program prints them:
  // in quotes, a list, a pair or a value's own name.
  [
    new RegExp(`(${HEADER}${GIVES})[^\`"'\\\\\\r\\n]+`, "gi"),
    `$1${HIDDEN}`,
  ],
  [
    new RegExp(`(${SETTING}${GIVES})[^\\s\`"'\\\\,;]+`, "gi"),
    `$1${HIDDEN}`,
  ],
  // By itself only what looks like a token: `the bearer token`, `Basic Usage`.
  [
    /(\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)(?:\s*:\s*|\s+)["'\\]*)(?=[\w.~+/=%-]*(?:[\d=+/~%]|[a-z][A-Z]|[A-Z]{2})|\w{20})[\w.~+/=%-]{4,}/g,
    `$1${HIDDEN}`,
  ],
  // An address as Rust prints its parts.
  [
    /(\b(?:username|password): (?:Some\()?")(?:[^"\\]|\\.)*(?=")/g,
    `$1${HIDDEN}`,
  ],
];

/** Takes the login out of every address: user, password and token. */
export const withoutLogins = (text: string): string =>
  LOGINS.reduce((left, [form, rest]) => left.replace(form, rest), text);

/** A whole message without logins, as it is kept or passed on. */
export const keptMessage = (text: string): string =>
  text.length > LONGEST
    ? // The word at the cut may be half an address: it goes.
      `${withoutLogins(text.slice(0, LONGEST).replace(/\S*$/, ""))}…`
    : withoutLogins(text);

/**
 * Passes on what a tool writes while it runs, line by line: one that has not
 * ended waits, as an address may go on. `end` gives what is left.
 */
export function cleanOutput(write: (text: string) => void) {
  const decoder = new StringDecoder("utf8");
  let open = "";
  /** The rest of a line that was too long is not passed on. */
  let cut = false;
  /** The last line gave a header's name, and its value is still to come. */
  let named = false;
  const clean = (line: string) => {
    if (named) {
      if (ONLY_OPENS.test(line)) return line;
      named = false;
      // One value and nothing else: a sentence is none.
      if (ONE_VALUE.test(line)) return `${/^\s*/.exec(line)![0]}${HIDDEN}`;
    }
    named = ENDS_IN_NAME.test(line.slice(-200));
    return keptMessage(line);
  };
  const take = (text: string) => {
    let said = "";
    for (const part of text.split(/(?<=[\r\n])/)) {
      const ended = /[\r\n]$/.test(part);
      if (!cut) open += ended ? part.slice(0, -1) : part;
      if (!cut && (ended || open.length > LONGEST)) {
        said += clean(open);
        open = "";
        cut = !ended;
      }
      if (ended) {
        said += part.at(-1);
        cut = false;
      }
    }
    if (said) write(said);
  };
  return {
    push: (chunk: Buffer) => take(decoder.write(chunk)),
    end: () => {
      take(decoder.end());
      if (open) write(clean(open));
      open = "";
    },
  };
}
const ONLY_OPENS = new RegExp(`^${OPENS}$`);
const ONE_VALUE = new RegExp(
  `^${OPENS}${SCHEME}[^\\s"'\\\\)\\]}]+["'\\\\)\\]},;\\s]*$`,
  "i",
);
const ENDS_IN_NAME = new RegExp(
  `(?:${HEADER}|${SETTING})["'\\\\]*\\s*[:=]>?${OPENS}$`,
  "i",
);

/** Paths in the run's copy as the project writes them, and home as `~`. */
export const shortened = (run: string, home = "") => {
  const folder = home.replace(/[/\\]+$/, "");
  // The folder itself: not one whose name goes on, nor the end of a longer path.
  const own =
    folder &&
    new RegExp(
      `(?<![\\p{L}\\p{N}_.\\-/\\\\])${folder.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}(?![\\p{L}\\p{N}_\\-]|\\.[\\p{L}\\p{N}_])`,
      "gu",
    );
  return (text: string) => {
    const short = run
      ? text
          .replaceAll(`${run}${sep}project${sep}`, "")
          .replaceAll(`${run}${sep}project`, ".")
          .replaceAll(`${run}${sep}`, "")
      : text;
    return own ? short.replace(own, "~") : short;
  };
};

/** One line of at most `length` signs, without logins or home's path. */
export function toolMessage(
  text: string,
  shorten: (text: string) => string = shortened("", homedir()),
  length = 240,
): string {
  const clean = shorten(keptMessage(text))
    // Control and direction characters could change how the line is shown.
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
  return clean.length > length ? `${clean.slice(0, length)}…` : clean;
}

/** The line that says what went wrong: warnings can stand before it. */
export function errorLine(
  text: string,
  shorten?: (text: string) => string,
): string {
  const lines = text.trim().split(/\r?\n/);
  return toolMessage(
    lines.find((line) => /^error\b/.test(line)) ?? lines[0]!,
    shorten,
  );
}
