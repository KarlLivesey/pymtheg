// SPDX-License-Identifier: MIT
// Pymtheg adapter: runs the released package (`pymtheg init`, then
// `pymtheg graph index --json`) and reads `.pymtheg/rebuildable/graph.sqlite`
// (schema 4: library targets are external) read-only.
//
// Certainty wording kept from Pymtheg:
//   definite                  a resolved link (one target)
//   definite+unverified       resolved, computed without a failed file (`assumes`)
//   candidate                 one member of a candidate set; `set` says which set,
//                             its size and whether it is open or closed. A set is
//                             never turned into a definite link.
//   unresolved / failed       no target; the written name is kept in `to.symbol`
// Source ranges in the store are UTF-16 offsets, converted to lines here.

import "../../isolated-home.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  coarseKind,
  edgeClass,
  lineIndex,
  normContainer,
  normName,
  sortEdges,
  sortSymbols,
} from "../lib/common.ts";
import type { CandidateSet, End, NormEdge, NormSymbol } from "../lib/common.ts";

/** A symbol body's fields this adapter reads. */
type Body = {
  data?: Record<string, unknown>;
  identity?: unknown;
  range?: { start?: number };
  targetName?: string;
};
/** Link data fields this adapter reads. */
type LinkData = {
  assumes?: unknown;
  decidedBy?: string;
  reason?: string;
  uncertainty?: { reason?: string };
  open?: { reason?: string };
};
type SymbolRecord = NormSymbol & { fileLevel: boolean };

export const id = "pymtheg";

export function commands({ bin, repoDir }: { bin: string; repoDir: string }) {
  return [
    { args: [bin, "init", repoDir, "--name", "compare"], label: "init" },
    {
      args: [bin, "graph", "index", "--root", repoDir, "--json"],
      label: "index",
      stdoutFile: "index.json",
    },
  ];
}

/** Exit 2 is Pymtheg's "incomplete": indexing finished with partial or failed files. */
export const exitMeaning: Record<number, string> = { 0: "ok", 2: "incomplete" };

/**
 * The name a written target expression calls: bracketed groups (arguments,
 * generic arguments, indexes) removed, then the last path or member segment.
 * `parse_class("one").unwrap` is `unwrap`; `Foo::<T>::new` is `new`.
 */
export function writtenName(raw: string | null | undefined) {
  let s = String(raw ?? "").trim();
  for (let before = ""; before !== s; ) {
    before = s;
    s = s.replace(/\([^()]*\)|<[^<>()]*>|\[[^[\]]*\]/g, "");
  }
  return normName(s.replace(/[?!\s]+/g, ""));
}

export const dbPath = (repoDir: string) =>
  join(repoDir, ".pymtheg", "rebuildable", "graph.sqlite");

/** Container of a Pymtheg symbol from its recorded data or identity. */
export function containerOf(body: Body) {
  const data = body.data ?? {};
  if (typeof data.receiver === "string") return normContainer(data.receiver);
  for (const key of ["container", "owner", "parent", "impl", "self", "class"]) {
    if (typeof data[key] === "string") return normContainer(data[key]);
  }
  const identity = typeof body.identity === "string" ? body.identity : "";
  const m = /^(.*?)(?:\.|::|#)([^.:#]+)$/.exec(identity);
  return m ? normContainer(m[1]) : undefined;
}

function certaintyOf(row: { resolution: string }, data: LinkData) {
  const extra = [];
  if (Array.isArray(data.assumes) && data.assumes.length)
    extra.push("unverified");
  if (data.decidedBy) extra.push(String(data.decidedBy));
  if (row.resolution === "resolved") return ["definite", ...extra].join("+");
  if (row.resolution === "ambiguous") return ["candidate", ...extra].join("+");
  if (row.resolution === "library") return ["library", ...extra].join("+");
  return data.reason === "invalid-code" ? "failed" : "unresolved";
}

/**
 * Read a Pymtheg graph store and return the normalised shape.
 * `readText(file)` returns a source file's text (the repository checkout).
 */
export function normalise({
  db: path,
  readText,
}: {
  db: string;
  readText: (file: string) => string;
}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const lines = new Map<string, (offset: number) => number>();
    const lineOf = (file: string, offset: number | undefined) => {
      if (offset == null) return undefined;
      let f = lines.get(file);
      if (!f) {
        let text: string;
        try {
          text = readText(file);
        } catch {
          text = "";
        }
        f = lineIndex(text);
        lines.set(file, f);
      }
      return f(offset);
    };

    const files = db
      .prepare("SELECT path, status FROM graph_files ORDER BY path")
      .all() as { path: string; status: string }[];
    const failed = db
      .prepare("SELECT path FROM graph_parse_failures ORDER BY path")
      .all()
      .map((r) => r.path as string);
    const symRows = db
      .prepare("SELECT id, file, name, kind, body FROM graph_symbols")
      .all() as {
      id: string;
      file: string;
      name: string;
      kind: string;
      body: string;
    }[];
    const sym = new Map<string, SymbolRecord>();
    const symbols: NormSymbol[] = [];
    for (const r of symRows) {
      const body = JSON.parse(r.body) as Body;
      const fileLevel =
        r.kind === "file" ||
        r.kind === "package" ||
        r.kind === "module" ||
        r.kind === "crate";
      const s: NormSymbol = {
        file: r.file,
        line: lineOf(r.file, body.range?.start) ?? 1,
        kind: r.kind,
        name: fileLevel ? r.name : normName(r.name),
      };
      const container = fileLevel ? undefined : containerOf(body);
      if (container && container !== s.name) s.container = container;
      sym.set(r.id, { ...s, fileLevel });
      symbols.push(s);
    }

    const candidates = new Map<string, string[]>();
    for (const c of db
      .prepare(
        "SELECT link, symbol FROM graph_candidates ORDER BY link, symbol",
      )
      .all() as { link: string; symbol: string }[]) {
      if (!candidates.has(c.link)) candidates.set(c.link, []);
      candidates.get(c.link)!.push(c.symbol);
    }

    const endpoint = (s: SymbolRecord | undefined) => {
      if (!s) return undefined;
      const e: End & { file: string; line: number } = {
        file: s.file,
        line: s.line,
        symbol: s.fileLevel ? "" : s.name,
        kind: coarseKind(s.kind),
      };
      if (s.container) e.container = s.container;
      return e;
    };

    const edges: NormEdge[] = [];
    const unresolvedReasons: Record<string, number> = {};
    // Schema 3 (0.1.0) stores have no library-target table.
    const libraries = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='graph_library_targets'",
      )
      .get();
    for (const r of db
      .prepare(
        libraries
          ? `SELECT l.id, l.file, l.source, l.target, l.kind, l.body, l.resolution, t.unit, t.symbol AS libsym
         FROM graph_links l LEFT JOIN graph_library_targets t ON l.resolution='library' AND t.link=l.id AND t.role='target'`
          : `SELECT id, file, source, target, kind, body, resolution, NULL AS unit, NULL AS libsym FROM graph_links`,
      )
      .all() as {
      id: string;
      file: string;
      source: string;
      target: string | null;
      kind: string;
      body: string;
      resolution: string;
      unit: string | null;
      libsym: string | null;
    }[]) {
      const body = JSON.parse(r.body) as Body;
      const data = (body.data ?? {}) as LinkData;
      const src = sym.get(r.source);
      const fromBase = endpoint(src) ?? { file: r.file, line: 1, symbol: "" };
      const from = {
        ...fromBase,
        line: lineOf(r.file, body.range?.start) ?? fromBase.line,
        declLine: fromBase.line,
      };
      if (from.file !== r.file) from.file = r.file;
      const kind = r.kind;
      const cls = edgeClass(kind);
      const certainty = certaintyOf(r, data);
      if (r.resolution === "resolved" && r.target && sym.has(r.target)) {
        edges.push({
          id: r.id,
          kind,
          class: cls,
          from,
          to: endpoint(sym.get(r.target))!,
          certainty,
        });
      } else if (r.resolution === "library") {
        // A library target: external, named by unit and symbol when known.
        edges.push({
          id: r.id,
          kind,
          class: cls,
          from,
          to: {
            symbol: r.libsym
              ? normName(r.libsym)
              : writtenName(body.targetName),
            unit: r.unit ?? "",
            external: true,
          },
          certainty,
        });
      } else if (
        // A set of several targets: resolved from graph schema 5, a
        // candidate set (`ambiguous`) before it.
        (r.resolution === "ambiguous" ||
          (r.resolution === "resolved" && !r.target)) &&
        candidates.has(r.id)
      ) {
        const members = candidates.get(r.id)!.filter((m) => sym.has(m));
        const set: CandidateSet = {
          id: r.id.slice(5, 17),
          size: members.length,
          open: Boolean(data.open),
        };
        if (data.open?.reason) set.reason = String(data.open.reason);
        for (const m of members)
          edges.push({
            id: r.id,
            kind,
            class: cls,
            from,
            to: endpoint(sym.get(m))!,
            certainty,
            set,
          });
      } else {
        const reason = String(
          // A reason recorded as an object prints as such, as it always has.
          // eslint-disable-next-line @typescript-eslint/no-base-to-string
          data.reason ??
            data.uncertainty?.reason ??
            data.uncertainty ??
            data.open?.reason ??
            "-",
        );
        unresolvedReasons[reason] = (unresolvedReasons[reason] ?? 0) + 1;
        edges.push({
          id: r.id,
          kind,
          class: cls,
          from,
          to: {
            symbol: writtenName(body.targetName),
            written: body.targetName ?? "",
            unresolved: true,
          },
          certainty,
          reason,
        });
      }
    }
    return {
      tool: id,
      files: files.map((f) => f.path),
      fileStatus: Object.fromEntries(files.map((f) => [f.path, f.status])),
      failedFiles: failed,
      symbols: sortSymbols(symbols),
      edges: sortEdges(edges),
      notes: { unresolvedReasons },
    };
  } finally {
    db.close();
  }
}

export const readFrom = (repoDir: string) => (file: string) =>
  readFileSync(join(repoDir, file), "utf8");
