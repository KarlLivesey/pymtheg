// SPDX-License-Identifier: MIT
// Shared fixture for the TypeScript graph tests: index a small project once
// and look up its symbols and links by source text.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import * as graphStore from "../dist/graph/store.js";
import type { IndexReport } from "../dist/graph/indexer.js";
import type { SqliteGraphStore } from "../dist/graph/store-connection.js";
import type { GraphLink, GraphSymbol } from "../dist/graph/types.js";

/** The indexed project a test is handed. */
export interface TypeScriptProject {
  root: string;
  database: string;
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  readonly store: SqliteGraphStore;
  reopen(): void;
  reindex(): Promise<IndexReport>;
  links(file: string, at: string, kind?: string): GraphLink[];
  link(file: string, at: string, kind?: string): GraphLink;
  symbol(file: string, identity: string, kind?: string): GraphSymbol;
  target(link: GraphLink): string | null;
  candidates(link: GraphLink): string[];
}

export const registry = () => languageRegistry([typescript]);
export async function project(
  files: Record<string, string>,
  run: (graph: TypeScriptProject, report: IndexReport) => unknown,
): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-graph-typescript-"));
  const root = join(scratch, "project");
  const database = join(scratch, "graph.sqlite");
  let store = openSqliteGraphStore(database, "typescript-rules");
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  try {
    await mkdir(root);
    for (const [path, text] of Object.entries(files)) await write(path, text);
    const report = await indexProject(
      root,
      registry(),
      graphStore.graphStorage(store),
    );
    const graph: TypeScriptProject = {
      root,
      database,
      write,
      remove: (path: string) => rm(join(root, path)),
      get store() {
        return store;
      },
      reopen() {
        graphStore.close(store);
        store = openSqliteGraphStore(database);
      },
      reindex: () =>
        indexProject(root, registry(), graphStore.graphStorage(store)),
      /** Links in `file` whose range text is `at` (optionally of `kind`). */
      links(file, at, kind) {
        const text = graphStore.getFile(store, file)!.text;
        return graphStore
          .links(store)
          .filter(
            (link) =>
              link.file === file &&
              text.slice(link.range.start, link.range.end) === at &&
              (kind === undefined || link.kind === kind),
          );
      },
      link(file, at, kind) {
        const found = graph.links(file, at, kind);
        assert.equal(
          found.length,
          1,
          `one ${kind ?? "link"} at ${at} in ${file}`,
        );
        return found[0]!;
      },
      symbol(file, identity, kind) {
        const found = graphStore
          .findSymbols(store, { file })
          .filter(
            (symbol) =>
              symbol.identity === identity &&
              (kind === undefined || symbol.kind === kind),
          );
        assert.equal(found.length, 1, `one symbol ${identity} in ${file}`);
        return found[0]!;
      },
      /** "file#identity" of a link's definite target or null. */
      target(link) {
        const symbol = graphStore
          .findSymbols(store)
          .find((symbol) => symbol.id === link.targetId);
        return symbol ? `${symbol.file}#${symbol.identity}` : null;
      },
      candidates(link) {
        const all = graphStore.findSymbols(store);
        return link.candidates
          .map(({ id }) => all.find((symbol) => symbol.id === id))
          .map((symbol) => `${symbol!.file}#${symbol!.identity}`)
          .sort();
      },
    };
    await run(graph, report);
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
export const clean = (report: IndexReport): void => {
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.analysisErrors, []);
  assert.deepEqual(report.resolutionErrors, []);
};
