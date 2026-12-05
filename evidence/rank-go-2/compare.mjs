// SPDX-License-Identifier: MIT
// Usage: node evidence/rank-go-2/compare.mjs BEFORE.sqlite AFTER.sqlite [TOOLCHAIN.sqlite] [SAMPLE=30]
// Go links of one pin before and after a rule: outcome counts, links that
// were resolved and changed (lost or retargeted), and a fixed-seed sample of
// newly resolved links with their source line, target and, when a
// toolchain-mode store of the same pin is given, go/types' checkout target
// for the same site (`agrees`: the target's file and line hold go/types'
// declaration position).
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const [beforePath, afterPath, toolchainPath, size = "30"] = process.argv.slice(2);
const open = (path) => new DatabaseSync(path, { readOnly: true });
const rank = (text) => createHash("sha256").update(`rank-go-2\0${text}`).digest("hex");
const site = (row) => `${row.file}\0${row.kind}\0${row.start}\0${row.end}\0${row.name ?? ""}`;
const read = (db) => {
  const links = new Map();
  for (const row of db.prepare(`SELECT l.id, l.file, l.kind, l.resolution, l.target, json_extract(l.body,'$.targetName') AS name,
      json_extract(l.body,'$.range.start') AS start, json_extract(l.body,'$.range.end') AS end,
      (SELECT group_concat(name, ' ') FROM (SELECT cs.file || ':' || json_extract(cs.body,'$.identity') AS name
        FROM graph_candidates c JOIN graph_symbols cs ON cs.id=c.symbol WHERE c.link=l.id ORDER BY name)) AS several,
      s.file AS tfile, json_extract(s.body,'$.range.start') AS tstart, json_extract(s.body,'$.identity') AS tname
      FROM graph_links l LEFT JOIN graph_symbols s ON s.id=l.target WHERE l.module='go'`).iterate())
    // A site holding several links of one kind and name (a type's
    // implements links) is skipped: it cannot be paired across stores.
    links.set(site(row), links.has(site(row)) ? null : row);
  for (const [key, row] of links) if (!row) links.delete(key);
  return links;
};
const before = read(open(beforePath));
const afterDb = open(afterPath);
const after = read(afterDb);
const facts = new Map();
if (toolchainPath && toolchainPath !== "-") {
  for (const row of open(toolchainPath).prepare(`SELECT file, kind, json_extract(body,'$.targetName') AS name, json_extract(body,'$.range.start') AS start,
      json_extract(body,'$.range.end') AS end, json_extract(body,'$.data.tc') AS tc FROM graph_links
      WHERE module='go' AND json_extract(body,'$.data.tc') IS NOT NULL`).iterate())
    facts.set(site(row), JSON.parse(row.tc));
}
const count = (links) => {
  const out = {};
  for (const row of links.values()) out[row.resolution] = (out[row.resolution] ?? 0) + 1;
  return out;
};
const targetOf = (row) => row?.resolution === "resolved" ? `${row.tfile ?? ""}:${row.tname ?? ""}|${row.several ?? ""}` : undefined;
const changed = [];
const gained = [];
for (const [key, row] of after) {
  const old = before.get(key);
  if (old && targetOf(old) && targetOf(old) !== targetOf(row)) changed.push({ old, row });
  if (row.resolution === "resolved" && old?.resolution !== "resolved") gained.push(row);
}
for (const [key, old] of before) if (!after.has(key) && old.resolution === "resolved") changed.push({ old, row: null });
const text = afterDb.prepare("SELECT json_extract(body,'$.text') AS text FROM graph_files WHERE path=?");
const lineOf = (file, offset) => {
  const source = text.get(file)?.text ?? "";
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  const end = source.indexOf("\n", offset);
  return { line: source.slice(0, offset).split("\n").length, code: source.slice(start, end < 0 ? undefined : end).trim().slice(0, 120) };
};
// Every gained link with a go/types fact: does the target agree?
const checked = { agree: 0, differ: 0, differSample: [] };
for (const row of gained) {
  const fact = facts.get(site(row));
  if (!fact || (!fact.at && fact.dir === undefined)) continue;
  const ok = fact.at ? row.tfile === fact.at[0] && row.tname?.split(".").at(-1) === fact.at[2]
    : row.tfile?.replace(/\/[^/]*$/, "") === fact.dir;
  if (ok) checked.agree++;
  else { checked.differ++; if (checked.differSample.length < 10) checked.differSample.push({ site: `${row.file}@${row.start}`, kind: row.kind, target: `${row.tfile}:${row.tname}`, fact }); }
}
const sample = gained.map((row) => ({ row, key: rank(site(row)) })).sort((a, b) => a.key < b.key ? -1 : 1)
  .slice(0, Number(size)).map(({ row }) => {
    const at = lineOf(row.file, row.start);
    const fact = facts.get(site(row));
    const target = row.tfile ? `${row.tfile}:${lineOf(row.tfile, row.tstart).line} ${row.tname}` : `several: ${row.several}`;
    const goTypes = fact?.at ? `${fact.at[0]} ${fact.at[2]}` : fact?.dir !== undefined ? `dir ${fact.dir}`
      : fact ? JSON.stringify(fact).slice(0, 80) : undefined;
    const agrees = fact?.at ? row.tfile === fact.at[0] && row.tname?.split(".").at(-1) === fact.at[2]
      : fact?.dir !== undefined ? row.tfile?.replace(/\/[^/]*$/, "") === fact.dir : false;
    return { site: `${row.file}:${at.line}`, kind: row.kind, code: at.code, target,
      ...(goTypes !== undefined && { goTypes, agrees }) };
  });
process.stdout.write(`${JSON.stringify({ before: count(before), after: count(after), gained: gained.length,
  goTypes: checked, changed: changed.length, changedSample: changed.slice(0, 10).map(({ old, row }) => ({ site: `${old.file}@${old.start}`, kind: old.kind,
    before: targetOf(old), after: row ? `${row.resolution} ${targetOf(row) ?? ""}` : "gone" })), sample }, null, 1)}\n`);
