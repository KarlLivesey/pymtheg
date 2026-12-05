// Indexes a Go project directory and returns its symbols and links as plain
// data with stable order. Run directly to print the Go sample project's dump
// (how sample-baseline.json was made, from the build before body facts).
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../../../dist/graph/index.js";
import go from "../../../dist/graph/languages/go/index.js";
import * as graphStore from "../../../dist/graph/store.js";

export const SAMPLE = fileURLToPath(
  new URL("../graph-go/sample/", import.meta.url),
);

const withoutId = (value) => {
  const copy = { ...value };
  delete copy.id;
  return copy;
};
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export async function dump(directory) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-go-body-"));
  const root = join(scratch, "project");
  await cp(directory, root, { recursive: true });
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "go-test");
  try {
    await indexProject(
      root,
      new LanguageRegistry([go]),
      graphStore.graphStorage(store),
    );
    const symbols = graphStore.findSymbols(store);
    const name = (id) => {
      const symbol = symbols.find((item) => item.id === id);
      return symbol ? `${symbol.file}:${symbol.kind}:${symbol.identity}` : null;
    };
    return {
      // The module version is left out: it changes whenever stored graphs
      // must refresh.
      files: graphStore
        .files(store)
        .map((file) => ({
          path: file.path,
          status: file.result.status,
          diagnostics: file.result.diagnostics,
          data: file.result.data ?? null,
        }))
        .sort((a, b) => order(a.path, b.path)),
      symbols: symbols
        .map((symbol) => ({
          file: symbol.file,
          key: symbol.key,
          kind: symbol.kind,
          identity: symbol.identity,
          ordinal: symbol.ordinal,
          range: symbol.range,
          status: symbol.status,
          data: symbol.data ?? null,
        }))
        .sort(
          (a, b) =>
            order(a.file, b.file) ||
            a.range.start - b.range.start ||
            order(a.kind, b.kind),
        ),
      links: graphStore
        .links(store)
        .map((link) => ({
          file: link.file,
          kind: link.kind,
          targetName: link.targetName,
          range: link.range,
          source: name(link.sourceId),
          target: name(link.targetId),
          resolution: link.resolution,
          candidates: link.candidates.map((item) => name(item.id)).sort(),
          // Library targets without their content-derived ids.
          libraries: (link.libraries ?? []).map(withoutId),
          data: link.data ?? null,
        }))
        .sort(
          (a, b) =>
            order(a.file, b.file) ||
            a.range.start - b.range.start ||
            a.range.end - b.range.end ||
            order(a.kind, b.kind) ||
            order(a.targetName, b.targetName),
        ),
    };
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.stdout.write(`${JSON.stringify(await dump(SAMPLE), null, 1)}\n`);
