// SPDX-License-Identifier: MIT
// Index small in-memory Rust fixtures through the production parse, analyze
// and resolve phases, then ask what each written name links to.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  contentHash,
  fileFacts,
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
  validateResult,
} from "../dist/graph/index.js";
import { LOCAL_CALLS } from "../dist/graph/link-kinds.js";
import * as graphStore from "../dist/graph/store.js";
import type { TestContext } from "node:test";
import type {
  AnalyzedFile,
  ContextFile,
  GraphFile,
  GraphLink,
  GraphSymbol,
  LanguageModule,
  ParseResult,
  ResolutionResult,
} from "../dist/graph/types.js";

/** What a link's data may say about it, as these checks read it. */
interface LinkData {
  targets?: string[];
  uncertainty?: unknown;
  cause?: unknown;
  assumes?: unknown[];
}

export const rust: LanguageModule = (
  await import(
    process.env.RUST_TEST_MODULE ?? "../dist/graph/languages/rust/index.js"
  )
).default;

export const app = (edition = "2024") =>
  `[package]\nname="app"\nedition="${edition}"\n`;
export const pkg = (name: string, edition: string | null = "2024") =>
  `[package]\nname="${name}"\nversion="0.1.0"\n${edition === null ? "" : `edition="${edition}"\n`}`;
export const lib = (text: string) => ({ "src/lib.rs": text });

/**
 * sources: path -> text; manifests: path -> text; replacements: path -> a
 * parse result used instead of parsing (to model an unreadable file).
 */
export async function graph(
  sources: Record<string, string>,
  manifests: Record<string, string> = { "Cargo.toml": app() },
  replacements: Record<string, ParseResult> = {},
  { clean = false }: { clean?: boolean } = {},
) {
  const files: GraphFile[] = [];
  for (const [path, text] of Object.entries(sources)) {
    const result = replacements[path] ?? (await rust.parse!({ path, text }));
    validateResult(text, result);
    if (clean) assert.equal(result.status, "clean", path);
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
  // A whole-project analysis also returns its resolution ({ files, resolution }).
  const analyzed = await rust.analyze!({
    projectId: "review",
    files,
    // A root outside any checkout: the toolchain's standard macro facts.
    root: tmpdir(),
    contextFiles,
    changedFiles: files.map((f) => f.path),
    changedContextFiles: [],
  });
  for (const a of (analyzed as { files?: readonly AnalyzedFile[] }).files ??
    (analyzed as readonly AnalyzedFile[]))
    files.find((f) => f.path === a.path)!.result = a.result;
  const facts = files.map((f) => fileFacts("review", f));
  const symbols = facts.flatMap((f) => f.symbols);
  const links = facts.flatMap((f) => f.links);
  const output = await rust.resolve!({
    projectId: "review",
    files,
    contextFiles,
    symbols,
    links,
  });
  const decisions = Array.isArray(output)
    ? output
    : (output as ResolutionResult).resolutions;
  const derived = Array.isArray(output)
    ? []
    : (output as ResolutionResult).links;
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const byLink = new Map(decisions.map((d) => [d.linkId, d]));
  const named = (name: string, kind: string) =>
    links.filter(
      (l) =>
        // Of a function, or of what a local or parameter holds.
        (l.kind === kind || (kind === "calls" && l.kind === LOCAL_CALLS)) &&
        (l.targetName === name || l.targetName.replace(/\s+/g, "") === name),
    );
  const found = (name: string, kind: string) => {
    const ls = named(name, kind);
    assert.ok(ls.length, `${kind}: ${name} has a link`);
    return ls;
  };
  const targetsOf = (l: GraphLink): (GraphSymbol | undefined)[] => {
    const d = byLink.get(l.id);
    return d?.targetId
      ? [byId.get(d.targetId)]
      : d?.candidateIds
        ? d.candidateIds.map((id: string) => byId.get(id))
        : [];
  };
  const targets = (name: string, kind = "calls") =>
    found(name, kind).map(targetsOf);
  const would = (name: string, kind = "calls") =>
    named(name, kind).map((l) =>
      ((l.data as LinkData | undefined)?.targets ?? []).map((id) =>
        byId.get(id),
      ),
    );
  const g = {
    files,
    contextFiles,
    symbols,
    links,
    decisions,
    derived,
    targets,
    would,
    /** Every link of this name resolves definitely to `identity`. */
    one(name: string, identity: string, kind = "calls") {
      for (const t of targets(name, kind)) {
        assert.equal(t.length, 1, `${name} definite`);
        assert.equal(t[0]!.identity, identity, name);
      }
    },
    /** No link of this name has a target or candidates. */
    unknown(name: string, kind = "calls") {
      for (const t of targets(name, kind)) assert.equal(t.length, 0, name);
    },
    /** Unresolved, yet the possible target is still reported. */
    unverified(name: string, identity: string, kind = "calls") {
      g.unknown(name, kind);
      for (const ts of would(name, kind))
        assert.ok(
          ts.some((s) => s!.identity === identity),
          `${name} retains ${identity}`,
        );
    },
    unresolved(name: string, kind = "calls", reason?: RegExp) {
      for (const l of found(name, kind)) {
        assert.equal(targetsOf(l).length, 0, `${name} not definite`);
        if (reason)
          assert.match(
            String((l.data as LinkData | undefined)?.uncertainty ?? ""),
            reason,
            name,
          );
      }
    },
    notDefinite(name: string, kind = "calls") {
      for (const l of found(name, kind))
        assert.notEqual(targetsOf(l).length, 1, `${name} not definite`);
    },
    targetFiles(name: string, kind = "calls") {
      return found(name, kind)
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) =>
          targetsOf(l).map((t) => `${t!.identity}@${t!.range.start}`),
        );
    },
    none(name: string, kind = "calls") {
      assert.equal(named(name, kind).length, 0, `${name} has no ${kind} link`);
    },
    /** Each site's library answer, project target identity, or null. */
    library(kind: string, name: string) {
      return found(name, kind).map((l) => {
        const d = byLink.get(l.id);
        return d?.library ?? byId.get(d?.targetId as string)?.identity ?? null;
      });
    },
    derivedTo(name: string) {
      return derived
        .filter((l) => l.targetName === name)
        .map((l) => ({
          ...l,
          target: l.targetId ? byId.get(l.targetId) : null,
          source: symbols.find((s) => s.id === l.sourceId),
        }));
    },
  };
  return g;
}
export type RustGraph = Awaited<ReturnType<typeof graph>>;

/** The link carries no invalid-code cause. */
export function noCause(g: RustGraph, name: string, kind = "calls") {
  const links = g.links.filter((l) => l.targetName === name && l.kind === kind);
  assert.ok(links.length, `${kind} ${name}`);
  for (const l of links) {
    const data = l.data as LinkData | undefined;
    assert.equal(data?.cause, undefined, name);
    assert.notEqual(data?.uncertainty, "invalid-code", name);
  }
}

/** Every link of this name resolves to one symbol of this kind. */
export function picked(
  g: RustGraph,
  name: string,
  kind: string,
  symbolKind: string,
  identity: string,
) {
  for (const xs of g.targets(name, kind)) {
    assert.equal(xs.length, 1, name);
    assert.equal(xs[0]!.kind, symbolKind, name);
    assert.equal(xs[0]!.identity, identity, name);
  }
}

/** Index files written to a scratch checkout; returns the in-memory store. */
export async function indexed(t: TestContext, files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-rust-fixture-"));
  const store = openSqliteGraphStore(":memory:", "fixture");
  t.after(async () => {
    graphStore.close(store);
    await rm(root, { recursive: true, force: true });
  });
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const report = await indexProject(
    root,
    languageRegistry([rust]),
    graphStore.graphStorage(store),
  );
  assert.deepEqual(
    [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
    [],
  );
  return store;
}

/**
 * For a graph `g`, the answer of the `kind` link to `target` on the line of
 * `path` holding `marker`: its library symbol or project identity (or null)
 * and the assumptions it rests on.
 */
export function observe(g: RustGraph, path: string) {
  const text = g.files.find((f) => f.path === path)!.text;
  const byId = new Map(g.symbols.map((s) => [s.id, s]));
  const byLink = new Map(g.decisions.map((d) => [d.linkId, d]));
  return (kind: string, target: string, marker: string) => {
    const lineStart = text.lastIndexOf("\n", text.indexOf(marker)) + 1;
    const lineEnd = text.indexOf("\n", text.indexOf(marker));
    const link = g.links.find(
      (l) =>
        l.file === path &&
        l.kind === kind &&
        l.targetName === target &&
        l.range.start >= lineStart &&
        l.range.start < lineEnd,
    );
    assert.ok(link, `${kind} ${target} at ${marker}`);
    const d = byLink.get(link.id);
    const data = link.data as LinkData | undefined;
    return {
      target:
        d?.library?.symbol ?? byId.get(d?.targetId as string)?.identity ?? null,
      assumes: data?.assumes ?? [],
    };
  };
}
