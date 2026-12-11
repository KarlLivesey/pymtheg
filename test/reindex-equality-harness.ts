// SPDX-License-Identifier: MIT
// C-22's harness, shared by the per-language re-index equality tests: after
// every edit an incremental re-index must leave the store identical, row for
// row, to a cold index of the edited tree.
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";
import * as graphStore from "../dist/graph/store.js";
import type { SqliteGraphStore } from "../dist/graph/store-connection.js";

/** What a step's edit may do to the tree, by relative path. */
export interface Tree {
  write(path: string, text: string): void;
  remove(path: string): void;
  rename(from: string, to: string): void;
  chmod(path: string, mode: number): void;
  link(from: string, to: string): void;
}
/** One edit, the route its re-index must take, and a check of the store. */
export interface Step {
  name: string;
  edit(tree: Tree): void;
  route?: "scoped";
  check?(store: SqliteGraphStore): void;
}

export const registry = await discoverLanguages();

/**
 * Runs `steps` (each: a name, an edit of the tree, and an optional check of
 * the incremental store) over `files`, comparing with a cold index after the
 * re-index after every step. Returns the step names compared.
 */
/**
 * The incremental index just run took a language's scoped path, not its
 * full pass: an edit that cannot change other files must not cost a full
 * pass (a fingerprint that counts too much makes every edit one).
 */
export function assertScoped(name: string): void {
  const paths = Object.keys(graphWork.counts).filter((key) =>
    /^analyze\.\w+\.(scoped|fullPass)/.test(key),
  );
  assert.ok(
    paths.some((key) => /\.scoped/.test(key)) &&
      !paths.some((key) => /\.fullPass/.test(key)),
    `${name} took ${JSON.stringify(paths)}, not the scoped path`,
  );
}

export async function equalAfterEveryStep(
  files: Record<string, string>,
  steps: readonly Step[],
): Promise<string[]> {
  const base = mkdtempSync(join(tmpdir(), "c22-equality-"));
  const root = join(base, "tree");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  const incremental = openSqliteGraphStore(join(base, "incremental.sqlite"));
  const compared: string[] = [];
  try {
    const compare = async (name: string, route: Step["route"]) => {
      resetGraphWork();
      await indexProject(root, registry, graphStore.graphStorage(incremental));
      if (route === "scoped") assertScoped(name);
      const cold = join(base, `cold-${compared.length}.sqlite`);
      const store = openSqliteGraphStore(cold, incremental.projectId);
      try {
        await indexProject(root, registry, graphStore.graphStorage(store));
      } finally {
        graphStore.close(store);
      }
      assert.deepEqual(
        compareRows(
          storeRows(join(base, "incremental.sqlite")),
          storeRows(cold),
        ),
        [],
        `after ${name}`,
      );
      compared.push(name);
    };
    // The first index is itself a cold index of the unedited tree: comparing it
    // with another would only test determinism, which the conformance kit
    // checks for every language. Every index after it is compared.
    await indexProject(root, registry, graphStore.graphStorage(incremental));
    const tree: Tree = {
      write,
      remove: (path) => rmSync(join(root, path)),
      rename: (from, to) => renameSync(join(root, from), join(root, to)),
      chmod: (path, mode) => chmodSync(join(root, path), mode),
      link: (from, to) => linkSync(join(root, from), join(root, to)),
    };
    // The first case of every sequence: a re-index with no edit at all.
    for (const step of [
      { name: "re-index with no edit", edit: () => {} } as Step,
      ...steps,
    ]) {
      step.edit(tree);
      await compare(step.name, step.route);
      step.check?.(incremental);
    }
  } finally {
    graphStore.close(incremental);
    rmSync(base, { recursive: true, force: true });
  }
  return compared;
}

/** The file of the definite target of the link named `name` from `file`. */
export function targetFile(
  store: SqliteGraphStore,
  file: string,
  name: string,
): string | null | undefined {
  const links = graphStore
    .links(store)
    .filter((link) => link.file === file && link.targetName === name);
  assert.ok(links.length > 0, `a link to ${name} from ${file}`);
  const targets = new Set(
    links.map((link) =>
      link.targetId === null
        ? null
        : graphStore.getSymbol(store, link.targetId)?.file,
    ),
  );
  assert.equal(targets.size, 1, `one outcome for ${name} from ${file}`);
  return [...targets][0];
}
