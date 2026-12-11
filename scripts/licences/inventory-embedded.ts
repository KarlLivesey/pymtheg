// SPDX-License-Identifier: MIT
// Licence and copyright notices embedded in bundled source text.

import type { Component } from "./inventory-packages.ts";

/** A project whose notice is embedded in a bundled file's comment. */
type EmbeddedOrigin = {
  name: string;
  declared: string;
  copyright: string;
  source: string;
};
/** What a provenance comment says, as reviewed. */
type ProvenanceReview = { match: string; from: string; licence: string };
/** One reviewed notice comment: embedded origins or a provenance note. */
type EmbeddedReview = {
  split?: RegExp;
  origins?: EmbeddedOrigin[];
  provenance?: ProvenanceReview;
};
/** A notice-like comment found in a source file. */
export type Notice = {
  text: string;
  holders: string[];
  derivative: boolean;
  line: number;
};
/** A provenance comment found in a bundled file, and whether its code ships. */
export type Provenance = ProvenanceReview & {
  component: string;
  file: string;
  line: number;
  note: string;
  ships?: string;
};

/**
 * Notices inside bundled source files that the package's own licence files do
 * not cover, reviewed. Keyed by the file's path inside node_modules; each file
 * lists one review per notice comment in it.
 * - `origins`: the comment carries other projects' licence notices. It is split
 *   into one notice per origin (at `split`), each pinned to the copyright line
 *   it must contain; each origin becomes an inventory component with that text.
 * - `provenance`: the comment says material was copied or adapted from a
 *   public source but carries no notice to reproduce. Pinned by `match`;
 *   recorded in docs/licences.md for the owner's attention.
 * A notice that matches no review blocks until reviewed.
 */
export const embeddedNotices: Record<string, EmbeddedReview[]> = {
  "vfile/lib/minpath.browser.js": [
    {
      split: /^A derivative work based on:/m,
      origins: [
        {
          name: "path-browserify",
          declared: "MIT",
          copyright: "Copyright (c) 2013 James Halliday",
          source: "https://github.com/browserify/path-browserify",
        },
        {
          name: "Node.js lib/path.js",
          declared: "MIT",
          copyright: "Copyright Joyent, Inc. and other Node contributors.",
          source: "https://github.com/nodejs/node/blob/main/lib/path.js",
        },
      ],
    },
  ],
  "micromark-util-html-tag-name/index.js": [
    {
      provenance: {
        match: "This is copied from:\n<https://spec.commonmark.org",
        from: "the CommonMark specification",
        licence:
          "the CommonMark specification is published under a Creative Commons Attribution-ShareAlike licence",
      },
    },
    {
      provenance: {
        match: "This module is copied from:\n<https://spec.commonmark.org",
        from: "the CommonMark specification",
        licence:
          "the CommonMark specification is published under a Creative Commons Attribution-ShareAlike licence",
      },
    },
  ],
  "micromark-extension-gfm-autolink-literal/lib/syntax.js": [
    {
      provenance: {
        match:
          "Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L318>",
        from: "GitHub's cmark-gfm autolink extension (reference implementation)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match:
          "Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L332>",
        from: "GitHub's cmark-gfm autolink extension (reference implementation)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match:
          "Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L12>",
        from: "GitHub's cmark-gfm autolink extension (reference implementation)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match:
          "Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L307>",
        from: "GitHub's cmark-gfm autolink extension (reference implementation)",
        licence: "not checked",
      },
    },
  ],
  "micromark-extension-gfm-table/lib/edit-map.js": [
    {
      provenance: {
        match: "Port of `edit_map.rs` from `markdown-rs`.",
        from: "markdown-rs `edit_map.rs` (same author)",
        licence: "not checked",
      },
    },
  ],
  "micromark-util-edit-map/index.js": [
    {
      provenance: {
        match:
          "Port of `edit_map.rs` from `markdown-rs`:\n<https://github.com/wooorm/markdown-rs/blob/1506572f/src/util/edit_map.rs>",
        from: "markdown-rs `edit_map.rs` (same author)",
        licence: "not checked",
      },
    },
  ],
  "inline-style-parser/esm/index.mjs": [
    {
      provenance: {
        match:
          "http://www.w3.org/TR/CSS21/grammar.html\nhttps://github.com/visionmedia/css-parse/pull/49",
        from: "the CSS 2.1 grammar (W3C) and a css-parse pull request",
        licence: "not checked",
      },
    },
  ],
  "@marijn/find-cluster-break/src/index.js": [
    {
      provenance: {
        match:
          "information from\nhttp://www.unicode.org/Public/17.0.0/ucd/auxiliary/GraphemeBreakProperty.txt",
        from: "Unicode Character Database data (GraphemeBreakProperty.txt)",
        licence: "Unicode data files are published under the Unicode licence",
      },
    },
  ],
  "vfile/lib/minproc.browser.js": [
    {
      provenance: {
        match:
          "Somewhat based on:\n<https://github.com/defunctzombie/node-process/blob/master/browser.js>",
        from: "node-process `browser.js`",
        licence: "MIT",
      },
    },
  ],
  "vfile/lib/minurl.shared.js": [
    {
      provenance: {
        match:
          "From: <https://github.com/nodejs/node/blob/6a3403c/lib/internal/url.js#L720>",
        from: "Node.js `lib/internal/url.js`",
        licence: "MIT (Node.js licence)",
      },
    },
  ],
  "zod/v4/core/regexes.js": [
    {
      provenance: {
        match:
          "Source: https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/email",
        from: "MDN Web Docs (HTML email input validation)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match:
          "from https://thekevinscott.com/emojis-in-javascript/#writing-a-regular-expression",
        from: "a blog post by Kevin Scott (emoji regular expression)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match:
          "https://stackoverflow.com/questions/7860392/determine-if-string-is-in-base64-using-javascript",
        from: "a Stack Overflow question (base64 regular expression)",
        licence:
          "Stack Overflow content is published under a Creative Commons Attribution-ShareAlike licence",
      },
    },
    {
      provenance: {
        match:
          "based on https://stackoverflow.com/questions/106179/regular-expression-to-match-dns-hostname-or-ip-address",
        from: "a Stack Overflow question (host name regular expression)",
        licence:
          "Stack Overflow content is published under a Creative Commons Attribution-ShareAlike licence",
      },
    },
    {
      provenance: {
        match:
          "https://blog.stevenlevithan.com/archives/validate-phone-number#r4-3",
        from: "a blog post by Steven Levithan (E.164 phone number regular expression)",
        licence: "not checked",
      },
    },
    {
      provenance: {
        match: "Adapted from https://stackoverflow.com/a/3143231",
        from: "a Stack Overflow answer",
        licence:
          "Stack Overflow content is published under a Creative Commons Attribution-ShareAlike licence",
      },
    },
  ],
  // zod 4.6.x: the credit-card format's Luhn checksum.
  "zod/v4/core/schemas.js": [
    {
      provenance: {
        match:
          "Luhn checksum on a digit-only string. Adapted from valibot (MIT).",
        from: "valibot's `_isLuhnAlgo` (Luhn checksum)",
        licence:
          'MIT, as the comment says; valibot\'s npm package declares MIT and its LICENSE reads "Copyright (c) Fabian Hiller"',
      },
    },
  ],
};
// Wording that says code came from elsewhere ("derived from the old state" in
// ordinary documentation prose must not count).
/**
 * What the notice scan looks for in the comments of bundled source files (a
 * wording scan; it cannot prove that nothing else was copied):
 * - a copyright line naming a holder;
 * - an `@license` banner that names no copyright holder;
 * - derivative-work wording: "derivative work", "which is licensed",
 *   "copied from", "port of", "ported from", "adapted from", or
 *   "code/file/implementation/portions/parts … derived/taken/copied/adapted from";
 * - a provenance phrase directly followed by a URL (optionally after a colon or
 *   a line break): "based on", "adapted from", "taken from", "copied from",
 *   "derived from", "from" or "Source:";
 * - a comment that begins with a URL, unless it is an issue, pull request or
 *   bug link (`/issues/`, `/pull/`, `/pulls/`, `/bug/`, `/bugs/`).
 * Ordinary prose such as "based on the current stack" or "derived from the old
 * state" does not match.
 */
const derivativeWords =
  /derivative work|which is licensed|\b(?:copied|ported|adapted) from\b|\bport of\b|\b(?:code|file|implementation|portions?|parts?) (?:is |are |was |were )?(?:derived|taken|copied|adapted) from\b/i;
const sourceReference =
  /\b(?:based on|adapted from|taken from|copied from|derived from|from|source)\s*:?\s*<?https?:\/\//i;
const leadingUrl =
  /^<?https?:\/\/(?![^\s>]*\/(?:issues|pull|pulls|bugs?)\/)[^\s>]+/i;
const noticeTrigger = new RegExp(
  `copyright\\b|\\(c\\)\\s|©|@license|https?:\\/\\/|${derivativeWords.source}`,
  "i",
);
/**
 * Comments in a source file that look like copyright, licence or provenance
 * notices, with the 1-based line of their last line.
 */
export function sourceNotices(source: string): Notice[] {
  const out: Notice[] = [];
  for (const m of source.matchAll(
    /\/\*[\s\S]*?\*\/|(?:^[ \t]*\/\/.*(?:\r?\n|$))+/gm,
  )) {
    if (!noticeTrigger.test(m[0])) continue;
    const text = m[0]
      .split("\n")
      .map((l) =>
        l
          .replace(/^\s*(\/\*+|\*\/|\*|\/\/)?\s?/, "")
          .replace(/\s*\*\/\s*$/, ""),
      )
      .join("\n")
      .trim();
    const holders = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^(copyright\b|\(c\)\s|©)/i.test(l))
      .map(holder)
      .filter((h) => h.length >= 3);
    const derivative =
      derivativeWords.test(text) ||
      sourceReference.test(text) ||
      leadingUrl.test(text) ||
      (/@license/i.test(text) && !holders.length);
    const line = source
      .slice(0, m.index + m[0].trimEnd().length)
      .split("\n").length;
    if (holders.length || derivative)
      out.push({ text, holders, derivative, line });
  }
  return out;
}
/** The holder named on a copyright line, normalised for comparison. */
function holder(line: string): string {
  return line
    .replace(/copyright|\(c\)|©|all rights reserved/gi, " ")
    .replace(/\b\d{4}(\s*-\s*(\d{4}|present))?\b/gi, " ")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}
/**
 * Notices in one bundled file that its package's licence files do not cover:
 * a derivative-work notice, or a copyright holder the licence files never name.
 */
export function uncoveredNotices(
  source: string,
  licenceTexts: string[],
): Notice[] {
  const known = licenceTexts
    .join("\n")
    .replace(/[^a-z0-9]+/gi, " ")
    .toLowerCase();
  return sourceNotices(source).filter(
    (n) => n.derivative || n.holders.some((h) => !known.includes(h)),
  );
}
/**
 * The reviewed reading of one notice comment in a bundled file: components for
 * embedded origins, a provenance record, or the reason it needs review.
 */
export function reviewEmbedded(
  key: string,
  notice: Notice,
  host: Pick<Component, "name" | "version" | "location">,
): {
  problem?: string;
  provenance?: Provenance;
  components?: Component[];
} {
  const reviews = embeddedNotices[key];
  if (!reviews)
    return {
      problem: `bundled module ${key} has a notice not covered by its licence file`,
    };
  for (const review of reviews) {
    if (review.provenance) {
      if (notice.text.includes(review.provenance.match))
        return {
          provenance: {
            component: `${host.name}@${host.version}`,
            file: key,
            line: notice.line,
            ...review.provenance,
            note: notice.text,
          },
        };
      continue;
    }
    const parts = notice.text
      .split(review.split!)
      .map((p) => p.trim())
      .filter(Boolean);
    if (
      parts.length === review.origins!.length &&
      review.origins!.every((o, i) => parts[i]!.includes(o.copyright))
    )
      return {
        components: review.origins!.map((o, i) => ({
          name: `${o.name} (embedded in ${host.name}@${host.version})`,
          version: "-",
          shipped: "embedded in a bundled package",
          direct: false,
          declared: o.declared,
          files: [`${key} (header)`],
          texts: [parts[i]!],
          source: o.source,
          location: host.location,
          note: `code in ${key} derived from ${o.name}; its notice is in that file's header, which minification removes from dist-web`,
        })),
      };
  }
  return { problem: `embedded notice no longer matches its review: ${key}` };
}
