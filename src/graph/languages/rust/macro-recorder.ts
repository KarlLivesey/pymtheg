// SPDX-License-Identifier: MIT
/**
 * Stands between rust-analyzer and the toolchain's own proc-macro server
 * (toolchain-expansions.ts starts it): every byte passes through unchanged,
 * and for each attribute macro and function-like macro the project's
 * packages expand, one line says which written names the expansion kept.
 *
 * The server's messages carry each token's span (file, anchor item, start,
 * end, hygiene context), so a kept name is exact: the same span and text
 * comes out once. A name the macro drops, copies, rebuilds from text or
 * gives another context is not kept.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { sep } from "node:path";

/** The message layout read here; any other version is passed through unread. */
export const MACRO_PROTOCOL = 6;

/** A written name: its file, anchor item, start from the anchor, and text. */
export type WrittenName = [
  file: number,
  anchor: number,
  start: number,
  text: string,
];
export type ExpansionRecord =
  | { protocol: number }
  | {
      /** The package's folder. */
      dir: string;
      /** The attribute as written; absent for a function-like macro. */
      attribute?: [file: number, anchor: number, start: number];
      kept: WrittenName[];
      lost: WrittenName[];
    };

interface TokenTree {
  /** Per subtree: open and close span, delimiter kind, first and last token. */
  subtree: number[];
  /** Per name: span, text, raw or not. */
  ident: number[];
  /** Per mark: span, character, spacing. */
  punct: number[];
  text: string[];
}
const SPAN = 5;
/**
 * Contexts above every interned one are roots (one per edition): the name is
 * written in a file. A lower one is some macro's output, whatever its span.
 */
const LAST_INTERNED = 0xffff_ff00;

function names(tree: TokenTree, spans: readonly number[]) {
  // A doc comment arrives as `#[doc = "..."]`, every token at its span.
  const marks = new Set(tree.punct.filter((_, i) => i % 3 === 0));
  const out: {
    span: readonly number[];
    text: string;
    raw: boolean;
    shared: boolean;
  }[] = [];
  for (let i = 0; i < tree.ident.length; i += 3) {
    const at = tree.ident[i]! * SPAN;
    out.push({
      span: spans.slice(at, at + SPAN),
      text: tree.text[tree.ident[i + 1]!]!,
      raw: tree.ident[i + 2] === 1,
      shared: marks.has(tree.ident[i]!),
    });
  }
  return out;
}

/** What one expansion did with the names it was given. */
function expansionRecord(
  request: {
    env: [string, string][];
    macro_body: TokenTree;
    span_data_table: number[];
  },
  response: { tree: TokenTree; span_data_table: number[] },
  attribute: boolean,
): ExpansionRecord | undefined {
  const dir = request.env.find(([name]) => name === "CARGO_MANIFEST_DIR")?.[1];
  if (!dir) return undefined;
  const place = (span: readonly number[]) => span.slice(0, 4).join();
  const out = new Map<string, { context: number; text: string }[]>();
  for (const { span, text } of names(response.tree, response.span_data_table)) {
    const same = out.get(place(span));
    const name = { context: span[4]!, text };
    if (same) same.push(name);
    else out.set(place(span), [name]);
  }
  const kept: WrittenName[] = [];
  const lost: WrittenName[] = [];
  for (const { span, text, raw, shared } of names(
    request.macro_body,
    request.span_data_table,
  )) {
    const [file, anchor, start, end, context] = span as [
      number,
      number,
      number,
      number,
      number,
    ];
    // A lifetime, a doc comment and a name a macro replaced stand where
    // something else is written.
    if (
      context <= LAST_INTERNED ||
      shared ||
      end - start !== Buffer.byteLength(text)
    )
      continue;
    const found = out.get(place(span)) ?? [];
    const once =
      !raw &&
      found.length === 1 &&
      found[0]!.text === text &&
      found[0]!.context === context;
    (once ? kept : lost).push([file, anchor, start, text]);
  }
  // The outermost group's delimiter carries the written attribute's span.
  const at = request.macro_body.subtree[0]! * SPAN;
  const [file, anchor, start] = request.span_data_table.slice(at) as [
    number,
    number,
    number,
  ];
  return {
    dir,
    ...(attribute ? { attribute: [file, anchor, start] } : {}),
    // A function-like macro inside an item only ever takes proof away.
    kept: attribute ? kept : [],
    lost,
  };
}

/** Reads the exchange, one request and its answer at a time. */
export function macroRecorder(
  project: string,
  record: (entry: ExpansionRecord) => void,
) {
  let supported = false;
  /** Each macro's kind, by its library and name as the messages write them. */
  const kinds = new Map<string, string>();
  const requests: string[] = [];
  const library = (line: string, field: string) => {
    const start = line.indexOf(`"${field}":"`) + field.length + 4;
    return line.slice(start, line.indexOf('"', start));
  };
  const answer = (request: string, line: string) => {
    if (request.startsWith('{"ApiVersionCheck"')) {
      const protocol = (JSON.parse(line) as { ApiVersionCheck: number })
        .ApiVersionCheck;
      supported = protocol === MACRO_PROTOCOL;
      record({ protocol });
    } else if (!supported) return;
    else if (request.startsWith('{"ListMacros"')) {
      const listed = (
        JSON.parse(line) as { ListMacros: { Ok?: [string, string][] } }
      ).ListMacros.Ok;
      const from = library(request, "dylib_path");
      for (const [name, kind] of listed ?? [])
        kinds.set(`${from}\0${name}`, kind);
    } else if (request.startsWith('{"ExpandMacro"')) {
      // Derives add items beside the written one and are most of the
      // traffic: told apart before anything is parsed.
      const name = library(
        request.slice(request.lastIndexOf('"macro_name":"')),
        "macro_name",
      );
      const kind = kinds.get(`${library(request, "lib")}\0${name}`);
      if (kind !== "Attr" && kind !== "Bang") return;
      const message = (
        JSON.parse(request) as {
          ExpandMacro: Parameters<typeof expansionRecord>[0] & {
            current_dir?: string;
          };
        }
      ).ExpandMacro;
      const expanded = (
        JSON.parse(line) as {
          ExpandMacroExtended?: { Ok?: Parameters<typeof expansionRecord>[1] };
        }
      ).ExpandMacroExtended?.Ok;
      const entry =
        expanded && expansionRecord(message, expanded, kind === "Attr");
      if (
        entry &&
        "dir" in entry &&
        (entry.dir === project || entry.dir.startsWith(project + sep))
      )
        record(entry);
    }
  };
  return {
    request: (line: string) => void requests.push(line),
    /** Called before the answer is passed on, so no record can be missed. */
    answer: (line: string) => {
      const request = requests.shift();
      if (request === undefined) return;
      try {
        answer(request, line);
      } catch {
        // A message this layout does not fit proves nothing.
      }
    },
  };
}

/** Whole lines of a stream, as text. */
function lines(take: (line: string) => void) {
  let open: Buffer[] = [];
  return (chunk: Buffer) => {
    let from = 0;
    for (
      let end = chunk.indexOf(10);
      end >= 0;
      end = chunk.indexOf(10, (from = end + 1))
    ) {
      take(Buffer.concat([...open, chunk.subarray(from, end)]).toString());
      open = [];
    }
    if (from < chunk.length) open.push(chunk.subarray(from));
  };
}

/** The process rust-analyzer starts: SERVER LOG PROJECT, then its arguments. */
function main([server, log, project, ...args]: string[]) {
  const child = spawn(server!, args, { stdio: ["pipe", "pipe", "inherit"] });
  const recorder = macroRecorder(project!, (entry) =>
    appendFileSync(log!, JSON.stringify(entry) + "\n"),
  );
  process.stdin.on("data", lines(recorder.request));
  process.stdin.pipe(child.stdin);
  child.stdout.on("data", lines(recorder.answer));
  child.stdout.pipe(process.stdout);
  child.stdin.on("error", () => {});
  child.on("error", () => process.exit(1));
  child.on("close", (code) => process.exit(code ?? 1));
}

if (process.argv[1] === import.meta.filename) main(process.argv.slice(2));
