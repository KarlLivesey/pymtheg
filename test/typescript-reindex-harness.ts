// SPDX-License-Identifier: MIT
// The TypeScript re-index equality harness shared by graph-typescript-reindex
// and graph-typescript-reindex-modules: a re-index that extracts only the
// edited file must leave the store identical, row for row, to a cold index
// of the edited tree.
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript, {
  statistics,
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphStore from "../dist/graph/store.js";
import type { IndexReport } from "../dist/graph/indexer.js";
import type { LanguageModule } from "../dist/graph/types.js";
import type { LanguageRegistry } from "../dist/graph/registry.js";
import type { SqliteGraphStore } from "../dist/graph/store.js";

/** One round of edits (path → text, null: removed) and what its re-index must show. */
export interface EditStep {
  name: string;
  edit: Record<string, string | null>;
  scoped?: boolean;
  reused?: boolean;
  /** How many files the re-index extracts. */
  extracted?: number;
  /** Whether the re-index compares the edited file in programs built over
   * its previous and current text. */
  compared?: boolean;
  check?(store: SqliteGraphStore, report: IndexReport): void;
  /** The signal of an index of the edit before the one that is compared:
   * it is cancelled. */
  cancelled?(): AbortSignal;
}
/** A project shape: its files, the edited file and its visible edit. */
export interface Shape {
  name: string;
  files: Record<string, string>;
  file: string;
  edit: string;
  include?: string[];
  scoped?: boolean;
  bodyScoped?: boolean;
  /** Whether the visible edit is scoped (with the files that can see it). */
  visibleScoped?: boolean;
  /** How many files the visible edit extracts. */
  visibleExtracted?: number;
}

const cold = languageRegistry([typescript]);

/**
 * Indexes `files`, then applies each step's edits (path → text) and indexes
 * again with `module`, comparing with a cold index after every index. A step
 * with `scoped` set asserts whether the module took the scoped path, and
 * with `reused` whether it reused every stored result without a program.
 */
export async function equalAfterEdits(
  files: Record<string, string>,
  steps: readonly EditStep[],
  module: LanguageModule,
  coldRegistry: LanguageRegistry = cold,
): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), "c38-equality-"));
  const root = join(base, "tree");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  const incrementalPath = join(base, "incremental.sqlite");
  const incremental = openSqliteGraphStore(incrementalPath);
  const registry = languageRegistry([module]);
  let n = 0;
  try {
    const compare = async (
      name: string,
      scoped: boolean | undefined,
      reused: boolean | undefined,
      extracted: number | undefined,
      compared: boolean | undefined,
    ) => {
      const before = statistics.scoped;
      const extractedBefore = statistics.extracted;
      const reusedBefore = statistics.reused;
      const surfacesBefore = statistics.surfacePrograms;
      const report = await indexProject(
        root,
        registry,
        graphStore.graphStorage(incremental),
      );
      if (scoped !== undefined)
        assert.equal(
          statistics.scoped - before,
          scoped ? 1 : 0,
          `${name}: ${scoped ? "scoped" : "full"} path expected`,
        );
      if (extracted !== undefined)
        assert.equal(
          statistics.extracted - extractedBefore,
          extracted,
          `${name}: files extracted`,
        );
      if (compared !== undefined)
        assert.equal(
          statistics.surfacePrograms > surfacesBefore,
          compared,
          `${name}: programs ${compared ? "" : "not "}compared`,
        );
      if (reused !== undefined)
        assert.equal(
          statistics.reused - reusedBefore,
          reused ? 1 : 0,
          `${name}: stored results ${reused ? "" : "not "}reused`,
        );
      const coldPath = join(base, `cold-${n++}.sqlite`);
      const store = openSqliteGraphStore(coldPath, incremental.projectId);
      try {
        await indexProject(root, coldRegistry, graphStore.graphStorage(store));
      } finally {
        graphStore.close(store);
      }
      assert.deepEqual(
        compareRows(storeRows(incrementalPath), storeRows(coldPath)),
        [],
        `after ${name}`,
      );
      return report;
    };
    // The first index is itself a cold index of the unedited tree: comparing it
    // with another would only test determinism, which the conformance kit
    // checks for every language. Every index after it is compared.
    await indexProject(root, registry, graphStore.graphStorage(incremental));
    for (const step of steps) {
      for (const [path, text] of Object.entries(step.edit))
        if (text === null) rmSync(join(root, path));
        else write(path, text);
      if (step.cancelled)
        await assert.rejects(
          indexProject(root, registry, graphStore.graphStorage(incremental), {
            signal: step.cancelled(),
          }),
          { name: "AbortError" },
        );
      const report = await compare(
        step.name,
        step.scoped,
        step.reused,
        step.extracted,
        step.compared,
      );
      step.check?.(incremental, report);
    }
  } finally {
    graphStore.close(incremental);
    rmSync(base, { recursive: true, force: true });
  }
}

export const tsconfig = (include = ["src"]) =>
  JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      allowJs: true,
      checkJs: true,
      noEmit: true,
      // The fixtures use no browser names: leaving out the DOM library
      // saves parsing it again for every index.
      lib: ["ES2022"],
    },
    include,
  });

/** A function in the edited file whose body the body-only edit changes. */
export const TOUCH = "\nexport function touch(): number {\n  return 0;\n}\n";
export const TOUCH_JS = "\nexport function touch() {\n  return 0;\n}\n";

/**
 * Registers one shape's test: a body-only edit and a comment that moves every
 * declaration, then its visible edit, which extracts again the files that
 * can see the edited file (all may take the scoped path).
 */
export function shapeTest(shape: Shape): void {
  const files = { "tsconfig.json": tsconfig(shape.include), ...shape.files };
  const text = shape.files[shape.file]!;
  const scoped = shape.scoped ?? true;
  // C-41 can read body tokens in files that feed another file's receiver walk.
  const bodyScoped = shape.bodyScoped ?? scoped;
  test(`TypeScript re-index equals cold: ${shape.name}`, async () => {
    await equalAfterEdits(
      files,
      [
        {
          name: "a body-only edit",
          edit: {
            [shape.file]: text.replace("  return 0;", "  void 0;\n  return 0;"),
          },
          scoped: bodyScoped,
        },
        {
          name: "a comment that moves every declaration",
          edit: {
            [shape.file]:
              "// moved\n" +
              text.replace("  return 0;", "  void 0;\n  return 0;"),
          },
          scoped,
          ...(scoped && { compared: false }),
        },
        {
          name: shape.name,
          edit: { [shape.file]: shape.edit },
          scoped: shape.visibleScoped ?? scoped,
          ...(shape.visibleExtracted !== undefined && {
            extracted: shape.visibleExtracted,
          }),
        },
      ],
      typescriptModule(),
    );
  });
}

/** One edit of `files`, in a folder that no other edit of them reaches. */
export interface FolderEdit {
  name: string;
  folder: string;
  path: string;
  text: string;
}

/**
 * Makes the edits one after another, each with an index of its own, and then
 * a cold index of what they come to, which must equal. No folder's files see
 * another's, so that one gives every edit's true answers: a file whose answers
 * are other than at first must be among those the edit was said to touch
 * (touched-files.ts). Returns the edits for which nothing was said, as they
 * are analysed in full before that, and those said to touch every file.
 */
export async function touchedCoversEdits(
  files: Record<string, string>,
  links: Record<string, string>,
  edits: readonly FolderEdit[],
): Promise<{ nothing: string[]; every: string[] }> {
  const base = mkdtempSync(join(tmpdir(), "touched-"));
  const root = join(base, "tree");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  for (const [path, to] of Object.entries(links)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(to, join(root, path), "dir");
  }
  const answers = (store: SqliteGraphStore) =>
    new Map(
      [...graphStore.files(store)].map(({ path, result }) => [
        path,
        JSON.stringify([result.status, result.symbols, result.links]),
      ]),
    );
  let said: ReadonlySet<string> | "every" | undefined;
  const registry = languageRegistry([
    typescriptModule({
      touched: (files) => {
        said = files ?? "every";
      },
    }),
  ]);
  const incrementalPath = join(base, "incremental.sqlite");
  const incremental = openSqliteGraphStore(incrementalPath);
  try {
    const index = () =>
      indexProject(root, registry, graphStore.graphStorage(incremental));
    await index();
    const first = answers(incremental);
    const touched = new Map<string, typeof said>();
    for (const { name, path, text } of edits) {
      assert.notEqual(text, files[path], name);
      said = undefined;
      write(path, text);
      await index();
      touched.set(name, said);
    }
    const coldPath = join(base, "cold.sqlite");
    const store = openSqliteGraphStore(coldPath, incremental.projectId);
    let last: Map<string, string>;
    try {
      await indexProject(root, cold, graphStore.graphStorage(store));
      last = answers(store);
    } finally {
      graphStore.close(store);
    }
    assert.deepEqual(
      compareRows(storeRows(incrementalPath), storeRows(coldPath)),
      [],
    );
    const missed: string[] = [];
    const idle: string[] = [];
    for (const { name, folder } of edits) {
      const among = touched.get(name);
      const changed = [...last].filter(
        ([path, answer]) =>
          path.startsWith(folder) && first.get(path) !== answer,
      );
      if (changed.length < 2) idle.push(name);
      if (among && among !== "every")
        for (const [path] of changed)
          if (!among.has(path)) missed.push(`${name}: ${path}`);
    }
    assert.deepEqual({ missed, idle }, { missed: [], idle: [] });
    const saying = (what: typeof said) =>
      edits
        .map(({ name }) => name)
        .filter((name) => touched.get(name) === what);
    return { nothing: saying(undefined), every: saying("every") };
  } finally {
    graphStore.close(incremental);
    rmSync(base, { recursive: true, force: true });
  }
}
