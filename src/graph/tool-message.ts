// SPDX-License-Identifier: MIT
/**
 * What a tool (cargo, rustc, rust-analyzer, go) said, as it may be shown and
 * kept. Every text of a tool goes through here before it is either.
 */
import { homedir } from "node:os";
import { sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

const HIDDEN = "…";
/** What an address goes on with, also inside a quoted text. */
const IN = '[^\\s`"<>]';

/** Each form a login can have in an address, and what is left of it. */
const LOGINS: readonly (readonly [RegExp, string])[] = [
  // scheme://user:password@host, whatever stands before the scheme. An
  // address that cannot be read may lack its colon.
  [new RegExp(`(//)[^\\s/?#\`"<>]*@`, "g"), "$1"],
  // The same with a sign in the password that ends the host; `host:80/@name`
  // is a port.
  [new RegExp(`(//)[^\\s/?#:@\`"<>]*:(?!\\d+[/?#])${IN}*?@`, "g"), "$1"],
  [/(%2F%2F)[^\s/?#&`"<>]*?%40/gi, "$1"],
  // user:password@host and user@host:path without a scheme; a version after
  // the @ (`name@1.2.3:`, `path/name@v1.2.3:`) is none.
  [
    new RegExp(`(?<![\\w./+:@-])[\\w.+%-]+:(?![:/])${IN}*?@(?=[\\w[])`, "g"),
    "",
  ],
  [/(?<![\w./+:@-])[\w.+%@-]+@(?=(?!v?\d)[\w.-]+:)/g, ""],
  // ?token=value and its like.
  [
    /([?&;#](?:[\w.%-]*(?:token|key|secret|passw|pwd|auth|sig|cred|session|user|login|jwt|access_code)[\w.%-]*|pat)=)[^&;\s`"'<>#]*/gi,
    `$1${HIDDEN}`,
  ],
  // A request's headers and npm's settings, also as a program prints them,
  // each in quotes.
  [
    /(\b(?:(?:proxy-)?authorization|(?:set-)?cookie)["'\\]*\s*[:=]\s*["'\\]*)[^`"'\\\r\n]+/gi,
    `$1${HIDDEN}`,
  ],
  [
    /(\b(?:[\w-]+-(?:token|key|secret|auth)|_\w*(?:auth|passw|token)\w*)["'\\]*\s*[:=]\s*["'\\]*)[^\s`"'\\,;]+/gi,
    `$1${HIDDEN}`,
  ],
  [/(\bbearer\s+)[\w.~+/=-]+/gi, `$1${HIDDEN}`],
  // A word such as `authentication` after it is none.
  [/(\b(?:[Bb]asic|BASIC)\s+)(?=[a-z]*[\dA-Z+/=])[\w+/=-]{4,}/g, `$1${HIDDEN}`],
  // An address as Rust prints its parts.
  [
    /(\b(?:username|password): (?:Some\()?")(?:[^"\\]|\\.)*(?=")/g,
    `$1${HIDDEN}`,
  ],
];

/** Takes the login out of every address: user, password and token. */
export const withoutLogins = (text: string): string =>
  LOGINS.reduce((left, [form, rest]) => left.replace(form, rest), text);

/** Longer texts are cut: they are not a message, and take long to search. */
const LONGEST = 4800;
/** A whole message without logins, as it is kept or passed on. */
export const keptMessage = (text: string): string =>
  text.length > LONGEST
    ? // What stands at the cut may be half an address.
      `${withoutLogins(text.slice(0, LONGEST)).slice(0, LONGEST / 2)}…`
    : withoutLogins(text);

/**
 * Passes on what a tool writes while it runs, line by line: one that has not
 * ended waits, as an address may go on. `end` gives what is left.
 */
export function cleanOutput(write: (text: string) => void) {
  const decoder = new StringDecoder("utf8");
  let open = "";
  const take = (text: string) => {
    const lines = (open + text).split(/(?<=[\r\n])/);
    open = /[\r\n]$/.test(lines.at(-1)!) ? "" : lines.pop()!;
    const whole = lines.map((line) => {
      const [, said, end] = /^(.*?)([\r\n]*)$/s.exec(line)!;
      return keptMessage(said!) + end;
    });
    if (whole.length) write(whole.join(""));
  };
  return {
    push: (chunk: Buffer) => take(decoder.write(chunk)),
    end: () => {
      take(decoder.end());
      if (open) write(keptMessage(open));
      open = "";
    },
  };
}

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
  // Of a long text only the first signs are shown: the rest is not searched.
  const clean = shorten(withoutLogins(text.slice(0, 20 * length)))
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
