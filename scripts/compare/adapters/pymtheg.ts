// SPDX-License-Identifier: MIT
// Pymtheg adapter: runs the released package (`pymtheg init`, then
// `pymtheg graph index --json`) and reads `.pymtheg/rebuildable/code-graph.sqlite`
// through the graph store, read-only (library targets are external).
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
import * as graphStore from "../../../dist/graph/store.js";
import type { GraphLink, GraphSymbol } from "../../../dist/graph/types.js";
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
  join(repoDir, ".pymtheg", "rebuildable", "code-graph.sqlite");

/** Container of a Pymtheg symbol from its recorded data or identity. */
export function containerOf(symbol: GraphSymbol) {
  const data = (symbol.data ?? {}) as Record<string, unknown>;
  if (typeof data.receiver === "string") return normContainer(data.receiver);
  for (const key of ["container", "owner", "parent", "impl", "self", "class"]) {
    if (typeof data[key] === "string") return normContainer(data[key]);
  }
  const m = /^(.*?)(?:\.|::|#)([^.:#]+)$/.exec(symbol.identity);
  return m ? normContainer(m[1]) : undefined;
}

function certaintyOf(link: GraphLink, data: LinkData) {
  const extra = [];
  if (Array.isArray(data.assumes) && data.assumes.length)
    extra.push("unverified");
  if (data.decidedBy) extra.push(String(data.decidedBy));
  if (link.targetId) return ["definite", ...extra].join("+");
  if (link.candidates.length) return ["candidate", ...extra].join("+");
  if (link.resolution === "library") return ["library", ...extra].join("+");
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
  const store = graphStore.openSqliteGraphStore(path, undefined, {
    readOnly: true,
  });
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

    const files = graphStore.fileSummaries(store);
    const failed = graphStore
      .failedFiles(store)
      .filter(({ path }) => graphStore.isParseFailure(store, path))
      .map(({ path }) => path);
    const sym = new Map<string, SymbolRecord>();
    const symbols: NormSymbol[] = [];
    for (const r of graphStore.findSymbols(store)) {
      const fileLevel =
        r.kind === "file" ||
        r.kind === "package" ||
        r.kind === "module" ||
        r.kind === "crate";
      const s: NormSymbol = {
        file: r.file,
        line: lineOf(r.file, r.range.start) ?? 1,
        kind: r.kind,
        name: fileLevel ? r.name : normName(r.name),
      };
      const container = fileLevel ? undefined : containerOf(r);
      if (container && container !== s.name) s.container = container;
      sym.set(r.id, { ...s, fileLevel });
      symbols.push(s);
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
    for (const r of graphStore.links(store)) {
      const data = (r.data ?? {}) as LinkData;
      const src = sym.get(r.sourceId ?? "");
      const fromBase = endpoint(src) ?? { file: r.file, line: 1, symbol: "" };
      const from = {
        ...fromBase,
        line: lineOf(r.file, r.range.start) ?? fromBase.line,
        declLine: fromBase.line,
      };
      if (from.file !== r.file) from.file = r.file;
      const kind = r.kind;
      const cls = edgeClass(kind);
      const certainty = certaintyOf(r, data);
      if (r.targetId && sym.has(r.targetId)) {
        edges.push({
          id: r.id,
          kind,
          class: cls,
          from,
          to: endpoint(sym.get(r.targetId))!,
          certainty,
        });
      } else if (r.resolution === "library") {
        // A library target: external, named by unit and symbol when known.
        const library = r.libraries?.[0];
        edges.push({
          id: r.id,
          kind,
          class: cls,
          from,
          to: {
            symbol: library?.symbol
              ? normName(library.symbol)
              : writtenName(r.targetName),
            unit: library?.unit ?? "",
            external: true,
          },
          certainty,
        });
      } else if (r.candidates.length) {
        // A set of several targets.
        const members = r.candidates
          .map((candidate) => candidate.id)
          .filter((m) => sym.has(m));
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
            symbol: writtenName(r.targetName),
            written: r.targetName,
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
    graphStore.close(store);
  }
}

export const readFrom = (repoDir: string) => (file: string) =>
  readFileSync(join(repoDir, file), "utf8");
