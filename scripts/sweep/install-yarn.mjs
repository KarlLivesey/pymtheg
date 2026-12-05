// SPDX-License-Identifier: MIT
// Yarn settings: the registry ranges and catalogs a Yarn project's .yarnrc.yml
// and package.json declare, read without a YAML dependency.

/**
 * C-71: the catalogs (`catalog`, `catalogs`) and `compressionLevel` of a
 * .yarnrc.yml, read as data and serialized afresh. Catalogs map `catalog:`
 * dependency ranges to registry ranges; the compression level sets the
 * lockfile's cache key, which an immutable install must reproduce.
 *
 * The reader accepts a narrow YAML subset and refuses everything else. Every
 * line must stand alone: quotes and flow brackets close on their line, and
 * block scalars, anchors, aliases, tags, directives, document markers, merge
 * and complex keys, tabs in indentation and control characters other than
 * the YAML line breaks (LF, CR, CRLF) are refused. Under those rules a line
 * at column 0 is always a top-level key, so the three settings are found
 * without reading the rest. Each must then be a block mapping of plain or
 * quoted scalars with fixed indentation: package names to npm ranges (or
 * `npm:` aliases), catalog names to such mappings, and `mixed` or 0–9.
 *
 * Returns the configuration text ("" when there is nothing to copy) or
 * undefined to refuse: when a document that mentions these settings falls
 * outside the subset, or a value fails validation. A document outside the
 * subset that never mentions them yields "" as before C-71.
 */
const packageName = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/;
const catalogName = /^[A-Za-z0-9._~-]+$/;
const registryRange = /^(?:npm:(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+@)?[A-Za-z0-9^~<>=|*.+ -]+$/;

export function yarnSettings(text) {
  const mentioned = /catalog|compressionLevel/.test(text);
  const refuse = () => (mentioned ? undefined : "");
  const source = text.replace(/^\uFEFF/, "");
  // Control characters other than tab, line feed and carriage return (of the
  // C1 range only NEL), and the Unicode line, paragraph and BOM marks.
  if (/[[\p{Cc}--[\t\n\r\x80-\x84\x86-\x9f]]\u2028\u2029\uFEFF]/v.test(source)) return refuse();
  const lines = [];
  for (const raw of source.split(/\r\n|\r|\n/)) {
    const line = scanYamlLine(raw);
    if (line === undefined) return refuse();
    if (line) lines.push(line);
  }
  const found = {};
  for (let i = 0; i < lines.length; i++) {
    const { indent, key, value } = lines[i];
    // A sequence may sit at its parent key's indentation (`plugins:` then
    // `- path: …` at column 0).
    if (indent > 0 || lines[i].sequence) continue;
    if (key === undefined) return refuse();
    if (!["catalog", "catalogs", "compressionLevel"].includes(key)) continue;
    if (key in found) return undefined;
    const block = [];
    while (i + 1 < lines.length && (lines[i + 1].indent > 0 || lines[i + 1].sequence)) block.push(lines[++i]);
    if (key === "compressionLevel") {
      if (block.length || value === undefined || !/^(?:mixed|[0-9])$/.test(value)) return undefined;
      found[key] = value;
    } else {
      if (value !== undefined) return undefined;
      const map = blockMapping(block, 0);
      if (!map) return undefined;
      if (key === "catalog") {
        if (!ranges(map)) return undefined;
        found.catalog = map.entries;
      } else {
        const groups = [];
        for (const [name, , children] of map.entries) {
          if (!catalogName.test(name) || !children) return undefined;
          const inner = blockMapping(children, map.indent);
          if (!inner || !ranges(inner)) return undefined;
          groups.push([name, inner.entries]);
        }
        found.catalogs = groups;
      }
    }
  }
  const out = [];
  const pairs = (entries, pad) => entries.map(([name, range]) =>
    `${pad}${JSON.stringify(name)}: ${JSON.stringify(range)}`);
  if (found.catalog?.length) out.push("catalog:", ...pairs(found.catalog, "  "));
  if (found.catalogs?.length) {
    out.push("catalogs:");
    for (const [name, entries] of found.catalogs)
      if (entries.length) out.push(`  ${JSON.stringify(name)}:`, ...pairs(entries, "    "));
  }
  if (found.compressionLevel !== undefined) out.push(`compressionLevel: ${found.compressionLevel}`);
  return out.length ? `${out.join("\n")}\n` : "";
}

// A block mapping deeper than `parent`: every entry at one indentation, with
// its value on the line or (value-less) its deeper lines as children.
function blockMapping(lines, parent) {
  if (!lines.length) return { indent: parent + 2, entries: [] };
  const indent = lines[0].indent;
  if (indent <= parent) return undefined;
  const entries = [];
  const names = new Set();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.indent !== indent || line.key === undefined || names.has(line.key)) return undefined;
    names.add(line.key);
    const children = [];
    while (i + 1 < lines.length && lines[i + 1].indent > indent) children.push(lines[++i]);
    if (line.value !== undefined && children.length) return undefined;
    entries.push([line.key, line.value, line.value === undefined ? children : undefined]);
  }
  return { indent, entries };
}

function ranges(map) {
  for (const entry of map.entries) {
    const [name, range, children] = entry;
    if (children || typeof range !== "string" || !packageName.test(name) ||
        !registryRange.test(range) || range !== range.trim() || /^(?:null|true|false|~)$/i.test(range))
      return false;
    entry.length = 2;
  }
  return true;
}

// One line of the subset: undefined to refuse, null for a blank or comment
// line, or its indentation and (for a `key: value` line) the key and the
// scalar value (undefined when empty). Lines that are not `key: value`
// (sequence entries, one-line flow collections) are kept without a key.
function scanYamlLine(raw) {
  const indent = /^ */.exec(raw)[0].length;
  const body = raw.slice(indent);
  if (body === "" || body.startsWith("#")) return null;
  if (body.startsWith("\t")) return undefined;
  if (indent === 0 && /^(?:---|\.\.\.|%)/.test(body)) return undefined;
  // Tokenize: quoted scalars must close; flow brackets must balance; a
  // comment starts at `#` after whitespace outside quotes.
  let depth = 0;
  let start = true;
  let content = body.length;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "#" && (i === 0 || body[i - 1] === " ")) {
      content = i;
      break;
    }
    if (start && (c === "\"" || c === "'")) {
      let j = i + 1;
      for (; j < body.length; j++) {
        if (c === "\"" && body[j] === "\\") j++;
        else if (body[j] === c) {
          if (c === "'" && body[j + 1] === "'") j++;
          else break;
        }
      }
      if (j >= body.length) return undefined;
      i = j;
      start = false;
      continue;
    }
    if (start && /[|>&*!%@`?]/.test(c)) return undefined;
    if (c === "[" || c === "{") {
      if (!start && depth === 0) {
        start = false;
        continue;
      }
      depth++;
      start = true;
      continue;
    }
    if ((c === "]" || c === "}") && depth > 0) {
      depth--;
      start = false;
      continue;
    }
    if (c === "," && depth > 0) {
      start = true;
      continue;
    }
    if ((c === ":" || c === "-") && (body[i + 1] === " " || i + 1 === body.length) &&
        (c === ":" || start)) {
      start = true;
      continue;
    }
    if (c !== " ") start = false;
  }
  if (depth !== 0) return undefined;
  const text = body.slice(0, content).trimEnd();
  if (/^<<\s*:/.test(text)) return undefined;
  const pair = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#:[\]{},-][^:#]*?|-[^\s:#][^:#]*?)\s*:(?:\s+(.*))?$/.exec(text);
  if (!pair) return { indent, sequence: /^-(?: |$)/.test(text) };
  const key = scalar(pair[1]);
  if (key === undefined) return undefined;
  if (pair[2] === undefined || pair[2] === "") return { indent, key, value: undefined };
  const value = /^[[{]/.test(pair[2]) ? null : scalar(pair[2]);
  if (value === undefined) return undefined;
  return { indent, key, value };
}

function scalar(text) {
  if (text.startsWith("\"")) {
    try {
      const value = JSON.parse(text);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (text.startsWith("'")) return /^'(?:[^']|'')*'$/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : undefined;
  return /:\s|\s#/.test(text) ? undefined : text.trim();
}
