// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { executeGraph } from "../dist/graph/commands.js";
import { formatGraph } from "../dist/cli/graph.js";
import toy from "../dist/graph/languages/toy/index.js";
import * as graphStore from "../dist/graph/store.js";
import * as graphView from "../dist/mcp/graph-view.js";

const fixture = new URL("./fixtures/graph-library-targets/", import.meta.url);
const registry = new LanguageRegistry([toy]);
async function project(run) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-library-targets-"));
  const root = join(scratch, "project");
  await cp(fixture, root, { recursive: true });
  try {
    await run(root, scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
const graph = (root, command, ...args) =>
  executeGraph({ command, args, root }, { registry });
const ids = (text) => text.replace(/symbol:[a-f0-9]{64}/g, "symbol:ID");
const zodString =
  "library:e238bc0bfc0620108b21fe4ed43154516d67b90d35ba24f3e0b9fb31385a539d";
const lodashMap =
  "library:844c979480a71108c5e6e42bd3fe8c520b85ab2ce83f304fb40d4753934e0c50";

test("CLI and MCP show library targets as outside the project and answer uses", async () => {
  await project(async (root) => {
    const index = await graph(root, "index");
    assert.deepEqual(index.counts, {
      files: 2,
      symbols: 5,
      links: 6,
      failed: 0,
      partial: 0,
      unresolved: 1,
      ambiguous: 1,
      library: 3,
    });
    assert.equal(index.sync.report.library, 3);

    const unit = await graph(root, "uses", "zod");
    assert.equal(unit.status, "ok");
    assert.deepEqual(unit.data.classCounts, { library: 2, candidateSet: 0 });
    // Link order follows link ids, which depend on the project id.
    assert.deepEqual(
      unit.data.links
        .map((link) => [link.certainty, link.targetName, link.libraries])
        .sort((a, b) => (a[1] < b[1] ? -1 : 1)),
      [
        [
          "library",
          "zod",
          [
            {
              id: "library:91067ac286c2964801b10009b40334c7c2abda63ced247c6c20a916628210f2e",
              ecosystem: "npm",
              unit: "zod",
              evidence: "import-path",
              place: "outside-project",
            },
          ],
        ],
        [
          "library",
          "zod.string",
          [
            {
              id: zodString,
              ecosystem: "npm",
              unit: "zod",
              symbol: "string",
              evidence: "import-binding",
              place: "outside-project",
            },
          ],
        ],
      ],
    );
    assert.deepEqual(
      ids(formatGraph(await graph(root, "uses", "zod", "string")))
        .split("\n")
        .slice(1),
      [
        "2 files, 5 symbols, 6 links; 1 unresolved, 1 candidate sets, 3 to libraries outside the project",
        "Sync: unchanged",
        "Failed files (0):",
        "Warning [unresolved-coverage]: Unresolved links may hide additional callers or paths; returned routes are observations, not a completeness proof.",
        'Uses of library "zod" symbol "string" (outside this project): {"library":1,"candidateSet":0}',
        '  library calls: "main" (function) a.toy:3:1-3:9 [UTF-16 29..37] symbol:ID -> library npm "zod" symbol "string" (outside this project; import-binding) at a.toy:4:1-4:16 [UTF-16 38..53]',
        "",
      ],
    );

    const mixed = await graph(root, "uses", "lodash", "map");
    assert.deepEqual(mixed.data.classCounts, { library: 0, candidateSet: 1 });
    assert.match(
      ids(formatGraph(mixed)),
      /candidate-set calls: "main" .* -> one of \["map" \(function\) a\.toy:7:1-7:8 \[UTF-16 82\.\.89\] symbol:ID; library npm "lodash" symbol "map" \(outside this project; glob-import\)\]/,
    );
    const none = await graph(root, "uses", "nothere");
    assert.deepEqual(
      [none.status, none.data.links, none.data.classCounts],
      ["ok", [], { library: 0, candidateSet: 0 }],
    );

    // MCP projection: link rows name the library; candidates mix both kinds.
    const view = graphView.createGraphView(
      await graph(root, "callees", "main"),
    );
    assert.deepEqual(
      graphView
        .page(view, "links", 0, 20)
        .items.map((row) => [
          row.certainty,
          row.targetName,
          row.target,
          row.candidateCount,
          row.library ?? null,
        ])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      [
        ["candidate-set", "map", null, 2, null],
        [
          "library",
          "zod.string",
          null,
          0,
          {
            ref: zodString,
            ecosystem: "npm",
            unit: "zod",
            symbol: "string",
            evidence: "import-binding",
            place: "outside-project",
          },
        ],
        ["unresolved", "nothere.thing", null, 0, null],
      ],
    );
    assert.deepEqual(
      graphView
        .page(view, "candidates", 0, 20)
        .items.map((row) => row.library ?? "symbol"),
      [
        "symbol",
        {
          ref: lodashMap,
          ecosystem: "npm",
          unit: "lodash",
          symbol: "map",
          evidence: "glob-import",
          place: "outside-project",
        },
      ],
    );
    assert.deepEqual(
      graphView.page(graphView.createGraphView(mixed), "answer", 0, 5).items,
      [
        {
          type: "library",
          unit: "lodash",
          symbol: "map",
          place: "outside-project",
        },
      ],
    );
    await assert.rejects(
      graph(root, "uses", "zod", "string", "extra"),
      /argument count/,
    );
  });
});

/** The schema-3 (0.1.0) triggers, as that release created them. */
const schema3Triggers = `CREATE TRIGGER graph_target_changed AFTER UPDATE OF target ON graph_links
  WHEN OLD.target IS NOT NEW.target BEGIN
    UPDATE graph_links SET resolution=CASE WHEN NEW.target IS NOT NULL THEN 'resolved'
      WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=NEW.id) THEN 'ambiguous' ELSE 'unresolved' END WHERE id=NEW.id;
  END;
  CREATE TRIGGER graph_candidate_removed AFTER DELETE ON graph_candidates BEGIN
    UPDATE graph_links SET resolution=CASE WHEN target IS NOT NULL THEN 'resolved'
      WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=OLD.link) THEN 'ambiguous' ELSE 'unresolved' END
      WHERE id=OLD.link AND resolution IS NOT CASE WHEN target IS NOT NULL THEN 'resolved'
      WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=OLD.link) THEN 'ambiguous' ELSE 'unresolved' END;
  END;`;

test("a 0.1.0 (schema 3) graph reads as having no library targets and migrates in place", async () => {
  await project(async (root, scratch) => {
    await writeFile(join(root, "a.toy"), "def main\ncall helper\n");
    await mkdir(join(root, "lib"));
    const database = join(scratch, "g.sqlite");
    let store = openSqliteGraphStore(database, "p");
    await indexProject(root, registry, graphStore.graphStorage(store));
    const before = graphStore.links(store);
    graphStore.close(store);
    const raw = new DatabaseSync(database);
    raw.exec(`DROP TABLE graph_library_targets;
      DROP TRIGGER graph_target_changed; DROP TRIGGER graph_candidate_removed;
      ${schema3Triggers}
      UPDATE graph_meta SET value='3' WHERE key='schema';`);
    raw.close();
    store = openSqliteGraphStore(database, undefined, { readOnly: true });
    assert.deepEqual(graphStore.links(store), before);
    assert.deepEqual(graphStore.libraryUses(store, "zod", undefined, 10), []);
    assert.equal(graphStore.counts(store).library, 0);
    graphStore.close(store);
    store = openSqliteGraphStore(database, "p");
    assert.deepEqual(graphStore.links(store), before);
    await writeFile(
      join(root, "a.toy"),
      "use npm:zod\ndef main\ncall zod.parse\n",
    );
    await indexProject(root, registry, graphStore.graphStorage(store));
    assert.deepEqual(
      graphStore
        .libraryUses(store, "zod", "parse", 10)
        .map((link) => link.resolution),
      ["library"],
    );
    graphStore.close(store);
    const check = new DatabaseSync(database, { readOnly: true });
    assert.equal(
      check.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()
        .value,
      "4",
    );
    check.close();
  });
});
