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
 * gives another context is not kept, nor is one it puts where the name may
 * still be dropped or rewritten: under a condition or in a macro call. Only
 * `#[cfg(test)]` changes nothing: rust-analyzer reads the project with `test`
 * on, and a name that comes out once has nothing in its place without it, but
 * where the macro gives other code for a build without tests.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import { toolMessage } from "../../tool-message.js";
import { attributeRules } from "./parse-attribute-rules.js";

/** The message layout read here; any other version is passed through unread. */
export const MACRO_PROTOCOL = 6;

/** A written name: its file, anchor item, start from the anchor, and text. */
export type WrittenName = [
  file: number,
  anchor: number,
  start: number,
  text: string,
];
/** A token's whole span; its context tells one expansion from another. */
export type Span = [
  file: number,
  anchor: number,
  start: number,
  end: number,
  context: number,
];
export type ExpansionRecord =
  | { protocol: number }
  /** Nothing more is recorded: the record is incomplete. */
  | { over: string }
  /** A macro that gave no expansion, or a library that could not be read. */
  | {
      failed: string;
      /** Where it was called: the package's folder and names in its input. */
      dir?: string;
      names?: WrittenName[];
    }
  | {
      /** The package's folder. */
      dir: string;
      /** The attribute's first token; absent for a function-like macro. */
      attribute?: Span;
      kept: WrittenName[];
      lost: WrittenName[];
      /**
       * Kept names now under an attribute the macro added, which may be a
       * macro itself: kept only if that one's own expansion keeps them too.
       * One of a single name that the language does not have can also be a
       * derive's helper (`#[serde(...)]`), which changes nothing: with a name.
       */
      awaits?: [attribute: Span, names: WrittenName[], helper?: string][];
      /** The first names of written attributes that the macro took away, so
       * that no macro of theirs runs (`#[case(...)]` under `#[rstest]`). */
      taken?: WrittenName[];
    };

interface TokenTree {
  /** Per subtree: open and close span, delimiter kind, first and last token. */
  subtree: number[];
  /** Per token: its place in the table of its kind, and the kind. */
  token_tree: number[];
  /** Per name: span, text, raw or not. */
  ident: number[];
  /** Per mark: span, character, spacing. */
  punct: number[];
  /** Per literal: span, text, kind, suffix. */
  literal: number[];
  text: string[];
}
const SPAN = 5;
/** Fields of one group in `subtree`. */
const GROUP_SIZE = 5;
/** The kinds of token (a literal is 1), and the marks and group told apart. */
const GROUP = 0;
const MARK = 2;
const NAME = 3;
const NO_DELIMITER = 0;
const BANG = "!".charCodeAt(0);
const COLON = ":".charCodeAt(0);
const HASH = "#".charCodeAt(0);
/**
 * The contexts from here up are roots, one per edition: the name is written
 * in a file. A lower one is some macro's output, whatever its span.
 */
export const FIRST_ROOT = 0xffff_ff00;

/** An attribute or a macro call with the tokens it reaches. */
interface Enclosure {
  kind: "attribute" | "call";
  /** The path's names. */
  path: string[];
  /** The path's first token. */
  span: Span;
  /**
   * For a condition, the first token of what it is written on, past other
   * attributes: moved onto something else, it is another condition.
   */
  on?: string;
  /** It is `#[cfg(test)]`. */
  forTests?: boolean;
}

const ITEM = /^(?:fn|struct|enum|union|trait|type|const|static|mod)$/;
/**
 * What stands over each name of a tree, and which names an item is declared
 * by. An attribute reaches from its `#` to
 * the end of the group it stands in: more than the item it is written on,
 * never less. A group without delimiters is no group to the parser.
 */
function enclosures(tree: TokenTree, spans: readonly number[]) {
  const spanAt = (id: number) =>
    spans.slice(id * SPAN, id * SPAN + SPAN) as Span;
  const over: (readonly Enclosure[])[] = [];
  const declared = new Set<number>();
  const wordAt = (name: number) => tree.text[tree.ident[name * 3 + 1]!]!;
  const token = (at: number) =>
    [tree.token_tree[at]! & 3, tree.token_tree[at]! >> 2] as const;
  const inside = (group: number) =>
    [
      tree.subtree[group * GROUP_SIZE + 3]!,
      tree.subtree[group * GROUP_SIZE + 4]!,
    ] as const;
  /** An attribute's path: its names, and its first token. */
  const pathOf = (group: number) => {
    const path: string[] = [];
    let span: Span | undefined;
    const read = (from: number): boolean => {
      const [first, last] = inside(from);
      for (let at = first; at < last; at++) {
        const [kind, i] = token(at);
        if (kind === GROUP) {
          if (tree.subtree[i * GROUP_SIZE + 2] !== NO_DELIMITER || !read(i))
            return false;
        } else if (kind === NAME) {
          span ??= spanAt(tree.ident[i * 3]!);
          path.push(tree.text[tree.ident[i * 3 + 1]!]!);
        } else if (kind === MARK && tree.punct[i * 3 + 1] === COLON)
          span ??= spanAt(tree.punct[i * 3]!);
        else return false;
      }
      return true;
    };
    read(group);
    return {
      path,
      forTests: forTests(group),
      span: span ?? spanAt(tree.subtree[group * GROUP_SIZE]!),
    };
  };
  /** Whether an attribute reads `cfg(test)` and nothing else. */
  const forTests = (group: number): boolean => {
    const [first, last] = inside(group);
    if (last - first !== 2 || token(first)[0] !== NAME) return false;
    const [kind, i] = token(first + 1);
    if (kind !== GROUP) return false;
    const [from, to] = inside(i);
    const said = [first, from].map((at) => {
      const [what, name] = token(at);
      return what === NAME ? tree.text[tree.ident[name * 3 + 1]!] : "";
    });
    return to - from === 1 && said.join() === "cfg,test";
  };
  type State = {
    over: readonly Enclosure[];
    /** The tokens just read: `#` or `#!`, a name, or a name and `!`. */
    last?: "#" | "name" | "call" | undefined;
    name?: number;
    /** Conditions whose item has not started yet. */
    waiting?: Enclosure[];
  };
  /** A token that is no part of an attribute starts what is conditional. */
  const starts = (state: State, kind: number, id: number, what: string) => {
    for (const condition of state.waiting ?? [])
      condition.on = `${kind} ${spanAt(id).join()} ${what}`;
    delete state.waiting;
  };
  const walk = (group: number, state: State) => {
    const [first, last] = inside(group);
    for (let at = first; at < last; at++) {
      const [kind, i] = token(at);
      if (kind === NAME) {
        over[i] = state.over;
        const text = tree.text[tree.ident[i * 3 + 1]!]!;
        if (state.last === "name" && ITEM.test(wordAt(state.name!)))
          declared.add(i);
        starts(state, kind, tree.ident[i * 3]!, text);
        // `macro_rules! name { ... }` stays a call.
        if (state.last !== "call") {
          state.last = "name";
          state.name = i;
        }
      } else if (kind === MARK) {
        const mark = tree.punct[i * 3 + 1];
        if (mark !== HASH && (mark !== BANG || state.last !== "#"))
          starts(state, kind, tree.punct[i * 3]!, `${mark}`);
        if (mark === HASH) state.last = "#";
        else if (mark === BANG && state.last === "name") state.last = "call";
        else if (mark !== BANG || state.last !== "#") state.last = undefined;
      } else if (kind !== GROUP) {
        starts(state, kind, tree.literal[i * 4]!, "");
        state.last = undefined;
      } else if (tree.subtree[i * GROUP_SIZE + 2] === NO_DELIMITER)
        walk(i, state);
      else {
        let within = state.over;
        if (state.last === "#") {
          const attribute: Enclosure = { kind: "attribute", ...pathOf(i) };
          within = [...within, attribute];
          state.over = within;
          if (isCondition(attribute.path))
            (state.waiting ??= []).push(attribute);
        } else if (state.last === "call") {
          const name = state.name! * 3;
          within = [
            ...within,
            {
              kind: "call",
              path: [tree.text[tree.ident[name + 1]!]!],
              span: spanAt(tree.ident[name]!),
            },
          ];
        }
        if (state.last !== "#") {
          const open = i * GROUP_SIZE;
          starts(state, kind, tree.subtree[open]!, `${tree.subtree[open + 2]}`);
        }
        state.last = undefined;
        walk(i, { over: within });
      }
    }
  };
  walk(0, { over: [] });
  return { over, declared };
}

const keyOf = ({ kind, path, span, on = "" }: Enclosure) =>
  `${kind} ${path.join("::")} ${span.join()} ${on}`;

/**
 * Whether an attribute is the language's own and leaves its item in place.
 * A project may give a macro such a name; that macro then has its own
 * record, which takes its lost names away.
 */
function leavesItem(path: readonly string[]): boolean {
  const prelude =
    (path[0] === "std" || path[0] === "core") && path[1] === "prelude";
  const rule = attributeRules.get(prelude ? path.at(-1)! : path[0]!);
  return (
    !!rule &&
    rule.effect !== "opaque" &&
    !isCondition(path) &&
    (prelude || path.length === 1 || rule.category === "tool")
  );
}
const isCondition = (path: readonly string[]) =>
  path.at(-1) === "cfg" || path.at(-1) === "cfg_attr";

function names(tree: TokenTree, spans: readonly number[]) {
  // A doc comment arrives as `#[doc = "..."]`, every token at its span.
  const marks = new Set(tree.punct.filter((_, i) => i % 3 === 0));
  const out: {
    span: readonly number[];
    text: string;
    raw: boolean;
    shared: boolean;
    over: readonly Enclosure[];
    /** It stands after the word that declares an item. */
    declared: boolean;
  }[] = [];
  const { over, declared } = enclosures(tree, spans);
  for (let i = 0; i < tree.ident.length; i += 3) {
    const at = tree.ident[i]! * SPAN;
    out.push({
      span: spans.slice(at, at + SPAN),
      text: tree.text[tree.ident[i + 1]!]!,
      raw: tree.ident[i + 2] === 1,
      shared: marks.has(tree.ident[i]!),
      over: over[i / 3] ?? [],
      declared: declared.has(i / 3),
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
  // rust-analyzer's index gives an item in a function the symbol of one
  // outside it by that name: which of the two is meant is not told.
  const made = new Set<string>();
  /** The words of each condition. */
  const said = new Map<Enclosure, string[]>();
  const out = new Map<
    string,
    { context: number; text: string; over: readonly Enclosure[] }[]
  >();
  for (const { span, text, over, declared } of names(
    response.tree,
    response.span_data_table,
  )) {
    const condition = over.at(-1);
    if (condition && isCondition(condition.path))
      said.set(condition, [...(said.get(condition) ?? []), text]);
    const same = out.get(place(span));
    const name = { context: span[4]!, text, over };
    if (declared && span[4]! < FIRST_ROOT) made.add(text);
    if (same) same.push(name);
    else out.set(place(span), [name]);
  }
  // Code for a build without `test`, beside that for one with it.
  const without = [...said.values()].some(
    (words) => words.includes("not") && words.includes("test"),
  );
  const kept: WrittenName[] = [];
  const lost: WrittenName[] = [];
  const taken: WrittenName[] = [];
  const awaits = new Map<string, [Span, WrittenName[], helper?: string]>();
  for (const { span, text, raw, shared, over } of names(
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
      context < FIRST_ROOT ||
      shared ||
      end - start !== Buffer.byteLength(text)
    )
      continue;
    // A token a macro makes can borrow the place of a written one.
    const found = (out.get(place(span)) ?? []).filter(
      (each) => each.text === text,
    );
    const once =
      !made.has(text) &&
      !raw &&
      found.length === 1 &&
      found[0]!.context === context;
    const written = new Set(over.map(keyOf));
    const added = (once ? found[0]!.over : []).filter(
      (enclosure) =>
        !written.has(keyOf(enclosure)) && (without || !enclosure.forTests),
    );
    const unknown = added.filter(
      ({ kind, path }) => kind === "attribute" && !leavesItem(path),
    );
    const name: WrittenName = [file, anchor, start, text];
    const within = over.at(-1);
    if (
      !found.length &&
      within?.kind === "attribute" &&
      within.span.join() === span.join()
    )
      taken.push(name);
    const helper = ({ path }: Enclosure) =>
      path.length === 1 && !attributeRules.has(path[0]!) ? path[0] : undefined;
    const macros = unknown.filter((each) => !helper(each));
    // Two added attributes with one span could not be told apart.
    const keeps =
      once &&
      (attribute || !unknown.length) &&
      !added.some(({ kind, path }) => kind === "call" || isCondition(path)) &&
      new Set(macros.map((each) => each.span.join())).size === macros.length;
    (keeps ? kept : lost).push(name);
    if (keeps)
      for (const each of unknown) {
        const may = helper(each);
        const key = [...each.span, may].join();
        const known = awaits.get(key);
        if (known) {
          if (known[1].at(-1) !== name) known[1].push(name);
        } else
          awaits.set(key, may ? [each.span, [name], may] : [each.span, [name]]);
      }
  }
  // The outermost group's delimiter carries the written attribute's span.
  const at = request.macro_body.subtree[0]! * SPAN;
  const called = request.span_data_table.slice(at, at + SPAN) as Span;
  return {
    dir,
    ...(attribute ? { attribute: called } : {}),
    // A function-like macro inside an item only ever takes proof away.
    kept: attribute ? kept : [],
    lost,
    ...(attribute && awaits.size ? { awaits: [...awaits.values()] } : {}),
    ...(attribute && taken.length ? { taken } : {}),
  };
}

/** The first names of a macro's input that a file holds as written. */
function writtenNames(tree: TokenTree, spans: readonly number[]) {
  const found: WrittenName[] = [];
  for (const { span, text, shared } of names(tree, spans)) {
    const [file, anchor, start, end, context] = span as Span;
    if (
      context >= FIRST_ROOT &&
      !shared &&
      end - start === Buffer.byteLength(text) &&
      found.push([file, anchor, start, text]) >= 100
    )
      break;
  }
  return found;
}

/** What the server said instead of an expansion. */
function refusal(line: string): string {
  const { ExpandMacroExtended, Error: failure } = JSON.parse(line) as {
    ExpandMacroExtended?: { Err?: unknown };
    Error?: { message?: unknown };
  };
  const said = ExpandMacroExtended?.Err ?? failure?.message;
  return typeof said === "string" ? said.slice(0, 300) : "no expansion";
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
  const failed = new Set<string>();
  const fail = (what: string, call?: { dir: string; names: WrittenName[] }) => {
    const key = `${what} ${call?.names.join() ?? ""}`;
    if (!failed.has(key)) record({ failed: toolMessage(what), ...call });
    failed.add(key);
  };
  const inProject = (dir: string | undefined): dir is string =>
    dir === project || !!dir?.startsWith(project + sep);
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
        JSON.parse(line) as { ListMacros?: { Ok?: [string, string][] } }
      ).ListMacros?.Ok;
      const from = library(request, "dylib_path");
      if (!listed) fail(`${basename(from)} could not be read`);
      for (const [name, kind] of listed ?? [])
        kinds.set(`${from}\0${name}`, kind);
    } else if (request.startsWith('{"ExpandMacro"')) {
      // Derives add items beside the written one and are most of the
      // traffic: told apart before anything is parsed.
      const name = library(
        request.slice(request.lastIndexOf('"macro_name":"')),
        "macro_name",
      );
      if (!line.startsWith('{"ExpandMacroExtended":{"Ok":')) {
        const { env, macro_body, span_data_table } = (
          JSON.parse(request) as {
            ExpandMacro: Parameters<typeof expansionRecord>[0];
          }
        ).ExpandMacro;
        const dir = env.find(([key]) => key === "CARGO_MANIFEST_DIR")?.[1];
        if (inProject(dir))
          fail(
            `${name} in ${relative(project, dir) || "."}: ${refusal(line)}`,
            { dir, names: writtenNames(macro_body, span_data_table) },
          );
        return;
      }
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
      if (entry && "dir" in entry && inProject(entry.dir)) record(entry);
    }
  };
  return {
    request: (line: string) => void requests.push(line),
    /** The server ended: a request without an answer was not expanded. */
    ended: () => {
      if (requests.length) fail("the proc-macro server ended early");
    },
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

/** The most a recording holds: far above any real project's. */
export const RECORDING_LIMITS = { records: 200_000, bytes: 128 * 1024 * 1024 };

/** Writes each entry until a limit is met, then says so and stops. */
export function boundedRecord(
  write: (line: string) => void,
  limits = RECORDING_LIMITS,
) {
  let records = 0;
  let bytes = 0;
  let over = false;
  return (entry: ExpansionRecord) => {
    if (over) return;
    const line = JSON.stringify(entry) + "\n";
    records++;
    bytes += Buffer.byteLength(line);
    over = records > limits.records || bytes > limits.bytes;
    if (!over) return write(line);
    const limit =
      records > limits.records
        ? `${limits.records} records`
        : `${limits.bytes} bytes`;
    write(JSON.stringify({ over: limit }) + "\n");
  };
}

/** The process rust-analyzer starts: SERVER LOG PROJECT, then its arguments. */
function main([server, log, project, ...args]: string[]) {
  const child = spawn(server!, args, { stdio: ["pipe", "pipe", "ignore"] });
  const recorder = macroRecorder(
    project!,
    boundedRecord((line) => appendFileSync(log!, line)),
  );
  process.stdin.on("data", lines(recorder.request));
  process.stdin.pipe(child.stdin);
  child.stdout.on("data", lines(recorder.answer));
  child.stdout.pipe(process.stdout);
  child.stdin.on("error", () => {});
  child.on("error", () => process.exit(1));
  child.on("close", (code) => {
    recorder.ended();
    process.exit(code ?? 1);
  });
}

if (process.argv[1] === import.meta.filename) main(process.argv.slice(2));
