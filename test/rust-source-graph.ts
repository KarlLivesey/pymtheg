// SPDX-License-Identifier: MIT
// Source-only Rust graphs in memory: parse, analyse and resolve a few files
// and their manifests, then ask what each written name links to.
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { fileFacts, contentHash, validateResult } from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import type {
  AnalyzedFile,
  ContextFile,
  GraphFile,
  ResolutionResult,
} from "../dist/graph/types.js";

export const pkg = (name: string, edition: string | null = "2024") =>
  `[package]\nname="${name}"\nversion="0.1.0"\n${edition === null ? "" : `edition="${edition}"\n`}`;

export async function graph(
  sources: Record<string, string>,
  manifests: Record<string, string> = { "Cargo.toml": pkg("app") },
) {
  const files: GraphFile[] = [];
  for (const [path, text] of Object.entries(sources)) {
    const result = await rust.parse!({ path, text });
    validateResult(text, result);
    files.push({
      path,
      text,
      result,
      hash: contentHash(text),
      module: "rust",
      version: rust.version,
    });
  }
  const contextFiles = Object.entries(manifests).map(
    ([path, text]): ContextFile => ({
      path,
      text,
      hash: contentHash(text),
      status: "clean",
      diagnostics: [],
    }),
  );
  const analyzed = await rust.analyze!({
    projectId: "rust-test",
    // A root outside any checkout: the toolchain's standard macro facts.
    root: tmpdir(),
    files,
    contextFiles,
    changedFiles: files.map((f) => f.path),
    changedContextFiles: [],
  });
  for (const a of (analyzed as { files?: readonly AnalyzedFile[] }).files ??
    (analyzed as readonly AnalyzedFile[]))
    files.find((f) => f.path === a.path)!.result = a.result;
  const facts = files.map((f) => fileFacts("rust-test", f));
  const symbols = facts.flatMap((f) => f.symbols);
  const links = facts.flatMap((f) => f.links);
  const resolved = await rust.resolve!({
    projectId: "rust-test",
    files,
    contextFiles,
    symbols,
    links,
  });
  const decisions = Array.isArray(resolved)
    ? resolved
    : (resolved as ResolutionResult).resolutions;
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const byLink = new Map(decisions.map((d) => [d.linkId, d]));
  const named = (name: string, kind: string) => {
    const ls = links.filter((l) => l.targetName === name && l.kind === kind);
    assert.ok(ls.length, `no ${kind} link named ${name}`);
    return ls;
  };
  /** Per written link of `name`: its definite or candidate target symbols. */
  function targets(name: string, kind = "calls") {
    return named(name, kind).map((l) => {
      const d = byLink.get(l.id);
      return d?.targetId
        ? [byId.get(d.targetId)]
        : d?.candidateIds
          ? d.candidateIds.map((id: string) => byId.get(id))
          : [];
    });
  }
  /** Every link of `name` has the one definite target `identity`. */
  function one(name: string, identity: string, kind = "calls") {
    for (const t of targets(name, kind)) {
      assert.equal(t.length, 1, `${kind} ${name}: ${t.length} targets`);
      assert.equal(t[0]!.identity, identity, `${kind} ${name}`);
    }
  }
  /** No link of `name` has a target. */
  function unknown(name: string, kind = "calls") {
    for (const t of targets(name, kind))
      assert.equal(t.length, 0, `${kind} ${name} has no target`);
  }
  /** No link of `name` is definite, but each keeps `identity` as possible. */
  function unverified(name: string, identity: string, kind = "calls") {
    unknown(name, kind);
    for (const l of named(name, kind))
      assert.ok(
        ((l.data as { targets?: string[] } | undefined)?.targets ?? []).some(
          (id) => byId.get(id)!.identity === identity,
        ),
        `${kind} ${name} keeps ${identity} possible`,
      );
  }
  /** Per link of `name` in `file`, in source order: identity, or null. */
  function each(file: string, name: string, kind = "calls") {
    return links
      .filter(
        (l) => l.file === file && l.targetName === name && l.kind === kind,
      )
      .sort((a, b) => a.range.start - b.range.start)
      .map((l) => {
        const id = byLink.get(l.id)?.targetId;
        return id ? byId.get(id)!.identity : null;
      });
  }
  return { files, symbols, links, targets, one, unknown, unverified, each };
}
export type SourceGraph = Awaited<ReturnType<typeof graph>>;

/**
 * Runs one table row's checks: ["one", name, identity, kind?],
 * ["unknown", name, kind?], ["unverified", name, identity, kind?],
 * ["each", file, name, [identity | null, ...], kind?] or
 * ["symbols", name, [identity, ...]].
 */
export function check(
  g: SourceGraph,
  checks: readonly (readonly [string, ...unknown[]])[],
) {
  for (const [what, ...a] of checks) {
    // Names, files and kinds are strings; an expected list is only compared.
    const args = a as [string, string, string | undefined, string | undefined];
    if (what === "one") g.one(args[0], args[1], args[2]);
    else if (what === "unknown") g.unknown(args[0], args[1]);
    else if (what === "unverified") g.unverified(args[0], args[1], args[2]);
    else if (what === "each")
      assert.deepEqual(g.each(args[0], args[1], args[3]), args[2], args[1]);
    else if (what === "symbols")
      assert.deepEqual(
        g.symbols
          .filter((s) => s.name === args[0])
          .map((s) => s.identity)
          .sort(),
        args[1],
      );
    else throw Error(`unknown check ${what}`);
  }
}
