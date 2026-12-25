import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../../../dist/graph/index.js";
import go from "../../../dist/graph/languages/go/index.js";
import * as graphStore from "../../../dist/graph/store.js";

/** Indexes a small project and returns readable link facts. */
export async function project(files, steps = []) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-graph-go-"));
  const root = join(scratch, "project");
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "go-test");
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  try {
    await mkdir(root);
    for (const [path, text] of Object.entries(files)) await write(path, text);
    const snapshots = [];
    for (const step of [null, ...steps]) {
      if (step)
        for (const [path, text] of Object.entries(step))
          await write(path, text);
      const report = await indexProject(
        root,
        languageRegistry([go]),
        graphStore.graphStorage(store),
      );
      assert.deepEqual(report.errors, []);
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.resolutionErrors, []);
      const symbols = graphStore.findSymbols(store);
      const name = (id) => {
        const symbol = symbols.find((item) => item.id === id);
        return symbol
          ? `${symbol.file}:${symbol.kind}:${symbol.identity}`
          : null;
      };
      // One read per file (a file's record can be large).
      const texts = new Map();
      const text = (path) => {
        if (!texts.has(path))
          texts.set(path, graphStore.getFile(store, path).text);
        return texts.get(path);
      };
      const links = graphStore
        .links(store)
        .sort(
          (a, b) =>
            (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
            a.range.start - b.range.start,
        )
        .map((link) => ({
          file: link.file,
          kind: link.kind,
          targetName: link.targetName,
          at: text(link.file).slice(link.range.start, link.range.end),
          target: name(link.targetId),
          resolution: link.resolution,
          // A resolved set's targets, or an unresolved link's would-be
          // targets (`data.targets`): never links.
          candidates: (link.candidates.length
            ? link.candidates.map((item) => name(item.id))
            : (link.data?.targets ?? []).map(name)
          ).sort(),
          data: link.data,
          // Library targets (C-14), without their content-derived ids.
          ...(link.libraries
            ? {
                libraries: link.libraries.map(({ ...rest }) => {
                  delete rest.id;
                  return rest;
                }),
              }
            : {}),
        }));
      snapshots.push({ report, symbols, links });
    }
    return steps.length ? snapshots : snapshots[0];
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
export const one = (links, predicate, label) => {
  const found = links.filter(predicate);
  assert.equal(found.length, 1, `${label}: ${JSON.stringify(found)}`);
  return found[0];
};
export const call = (links, file, at) =>
  one(
    links,
    (link) =>
      /^(local-)?calls$/.test(link.kind) &&
      link.file === file &&
      link.at === at,
    `${file} ${at}`,
  );
