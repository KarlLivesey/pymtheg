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
import * as graphStore from "../dist/graph/store.js";

export const rust = (
  await import(
    process.env.RUST_TEST_MODULE ?? "../dist/graph/languages/rust/index.js"
  )
).default;

export const app = (edition = "2024") =>
  `[package]\nname="app"\nedition="${edition}"\n`;
export const pkg = (name, edition = "2024") =>
  `[package]\nname="${name}"\nversion="0.1.0"\n${edition === null ? "" : `edition="${edition}"\n`}`;
export const lib = (text) => ({ "src/lib.rs": text });

/**
 * sources: path -> text; manifests: path -> text; replacements: path -> a
 * parse result used instead of parsing (to model an unreadable file).
 */
export async function graph(
  sources,
  manifests = { "Cargo.toml": app() },
  replacements = {},
  { clean = false } = {},
) {
  const files = [];
  for (const [path, text] of Object.entries(sources)) {
    const result = replacements[path] ?? (await rust.parse({ path, text }));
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
  const contextFiles = Object.entries(manifests).map(([path, text]) => ({
    path,
    text,
    hash: contentHash(text),
    status: "clean",
    diagnostics: [],
  }));
  // A whole-project analysis also returns its resolution ({ files, resolution }).
  const analyzed = await rust.analyze({
    projectId: "review",
    files,
    // A root outside any checkout: the toolchain's standard macro facts.
    root: tmpdir(),
    contextFiles,
    changedFiles: files.map((f) => f.path),
    changedContextFiles: [],
  });
  for (const a of analyzed.files ?? analyzed)
    files.find((f) => f.path === a.path).result = a.result;
  const facts = files.map((f) => fileFacts("review", f));
  const symbols = facts.flatMap((f) => f.symbols);
  const links = facts.flatMap((f) => f.links);
  const output = await rust.resolve({
    projectId: "review",
    files,
    contextFiles,
    symbols,
    links,
  });
  const decisions = Array.isArray(output) ? output : output.resolutions;
  const derived = Array.isArray(output) ? [] : output.links;
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const byLink = new Map(decisions.map((d) => [d.linkId, d]));
  const named = (name, kind) =>
    links.filter(
      (l) =>
        l.kind === kind &&
        (l.targetName === name || l.targetName.replace(/\s+/g, "") === name),
    );
  const found = (name, kind) => {
    const ls = named(name, kind);
    assert.ok(ls.length, `${kind}: ${name} has a link`);
    return ls;
  };
  const targetsOf = (l) => {
    const d = byLink.get(l.id);
    return d?.targetId
      ? [byId.get(d.targetId)]
      : d?.candidateIds
        ? d.candidateIds.map((id) => byId.get(id))
        : [];
  };
  const targets = (name, kind = "calls") => found(name, kind).map(targetsOf);
  const would = (name, kind = "calls") =>
    named(name, kind).map((l) =>
      (l.data?.targets ?? []).map((id) => byId.get(id)),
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
    one(name, identity, kind = "calls") {
      for (const t of targets(name, kind)) {
        assert.equal(t.length, 1, `${name} definite`);
        assert.equal(t[0].identity, identity, name);
      }
    },
    /** No link of this name has a target or candidates. */
    unknown(name, kind = "calls") {
      for (const t of targets(name, kind)) assert.equal(t.length, 0, name);
    },
    /** Unresolved, yet the possible target is still reported. */
    unverified(name, identity, kind = "calls") {
      g.unknown(name, kind);
      for (const ts of would(name, kind))
        assert.ok(
          ts.some((s) => s.identity === identity),
          `${name} retains ${identity}`,
        );
    },
    unresolved(name, kind = "calls", reason) {
      for (const l of found(name, kind)) {
        assert.equal(targetsOf(l).length, 0, `${name} not definite`);
        if (reason)
          assert.match(String(l.data?.uncertainty ?? ""), reason, name);
      }
    },
    notDefinite(name, kind = "calls") {
      for (const l of found(name, kind))
        assert.notEqual(targetsOf(l).length, 1, `${name} not definite`);
    },
    targetFiles(name, kind = "calls") {
      return found(name, kind)
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) => targetsOf(l).map((t) => `${t.identity}@${t.range.start}`));
    },
    none(name, kind = "calls") {
      assert.equal(named(name, kind).length, 0, `${name} has no ${kind} link`);
    },
    /** Each site's library answer, project target identity, or null. */
    library(kind, name) {
      return found(name, kind).map((l) => {
        const d = byLink.get(l.id);
        return d?.library ?? byId.get(d?.targetId)?.identity ?? null;
      });
    },
    derivedTo(name) {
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

/** The link carries no invalid-code cause. */
export function noCause(g, name, kind = "calls") {
  const links = g.links.filter((l) => l.targetName === name && l.kind === kind);
  assert.ok(links.length, `${kind} ${name}`);
  for (const l of links) {
    assert.equal(l.data?.cause, undefined, name);
    assert.notEqual(l.data?.uncertainty, "invalid-code", name);
  }
}

/** Every link of this name resolves to one symbol of this kind. */
export function picked(g, name, kind, symbolKind, identity) {
  for (const xs of g.targets(name, kind)) {
    assert.equal(xs.length, 1, name);
    assert.equal(xs[0].kind, symbolKind, name);
    assert.equal(xs[0].identity, identity, name);
  }
}

/** Index files written to a scratch checkout; returns the in-memory store. */
export async function indexed(t, files) {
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
export function observe(g, path) {
  const text = g.files.find((f) => f.path === path).text;
  const byId = new Map(g.symbols.map((s) => [s.id, s]));
  const byLink = new Map(g.decisions.map((d) => [d.linkId, d]));
  return (kind, target, marker) => {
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
    return {
      target: d?.library?.symbol ?? byId.get(d?.targetId)?.identity ?? null,
      assumes: link.data?.assumes ?? [],
    };
  };
}
