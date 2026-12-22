// SPDX-License-Identifier: MIT
// Whether a graph stored by number (src/graph/numbered) answers every read as
// the store in use does, and what each read costs in either: the same
// questions to both, in turns.
//   node scripts/reindex/numbered.ts <graph.db> <graph by number> [rounds]
// The second is written from the first when it is not there.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as analysed from "../../dist/graph/numbered/analysed.js";
import { writeContexts } from "../../dist/graph/numbered/contexts.js";
import * as decisions from "../../dist/graph/numbered/decisions.js";
import * as run from "../../dist/graph/numbered/run.js";
import * as numbered from "../../dist/graph/numbered/store.js";
import { fileFacts } from "../../dist/graph/identity.js";
import {
  openGraphReads,
  type GraphReads,
  type OpenGraph,
} from "../../dist/graph/reads.js";
import {
  folderChildren,
  folderLinkCounts,
} from "../../dist/graph/store-folders.js";
import type { GraphFile, GraphLink } from "../../dist/graph/types.js";

/** One file as an index hands it over: analysed, decided, and its failure. */
export interface RecordedFile {
  file: GraphFile;
  decided: decisions.DecidedLink[];
  added: GraphLink[];
  parseFailed: boolean;
}
/** The files of an open graph, or those at `paths`, with what was decided. */
export function recordedFiles(
  { reads, projectId }: OpenGraph,
  paths?: readonly string[],
): RecordedFile[] {
  const byFile = new Map<string, GraphLink[]>();
  for (const link of paths
    ? paths.flatMap((path) => reads.linksForFile(path))
    : reads.links()) {
    const links = byFile.get(link.file);
    if (links) links.push(link);
    else byFile.set(link.file, [link]);
  }
  return (paths ? reads.filesAt(paths) : reads.files()).map((file) => {
    const links = byFile.get(file.path) ?? [];
    const drafts = fileFacts(projectId, file).links;
    const positions = new Map(drafts.map(({ id }, i) => [id, i]));
    const decided = links
      .filter((link) => link.origin === "parse")
      .map((link) => {
        const position = positions.get(link.id)!;
        const changed =
          JSON.stringify(link.data) !== JSON.stringify(drafts[position]!.data);
        const { targetId, candidates, resolution, data } = link;
        const libraries = link.libraries ?? [];
        const targets = { targetId, candidates, libraries, resolution };
        return { position, ...targets, ...(changed ? { data } : {}) };
      });
    return {
      file,
      decided,
      added: links.filter((link) => link.origin === "analysis"),
      parseFailed: reads.isParseFailure(file.path),
    };
  });
}
/** Writes an open graph by number, as a first index does. */
export function writeNumbered(from: OpenGraph, path: string): void {
  const store = numbered.openNumberedStore(path, from.projectId);
  run.claimFirstIndex(store);
  const files = recordedFiles(from);
  writeContexts(store, from.reads.contexts());
  for (const { file, parseFailed } of files)
    analysed.writeAnalysedFile(store, file, parseFailed);
  analysed.finishAnalysedFiles(store);
  for (const { file, decided, added } of files)
    decisions.writeDecisions(store, file.path, decided, added);
  run.finishFirstIndex(store);
  numbered.closeNumberedStore(store);
}

/** What names a link whatever its file's number is, `l` with its file `f`. */
const LINK =
  "f.path,CASE WHEN l.public IS NULL THEN l.id&16777215 END,l.public";
const LINK_FILE = "LEFT JOIN @.file f ON f.id=l.id>>24";
/** Every row of a graph by number, naming by path and public id what it
 * holds by number; one that names nothing shows as null. */
const ROWS = {
  files: `f.path,m.text,f.hash,f.version,t.text,r.status,r.failure,r.parse_failed,r.symbols,r.diagnostics,r.facts
    FROM @.file f LEFT JOIN @.word m ON m.id=f.module LEFT JOIN @.source t ON t.id=f.id LEFT JOIN @.result r ON r.id=f.id`,
  symbols: `f.path,s.public,s.name,s.identity,k.text,s.start,s.stop,s.ordinal,s.key,s.data,s.place,n.rowid IS NULL
    FROM @.symbol s LEFT JOIN @.file f ON f.id=s.id>>24 LEFT JOIN @.word k ON k.id=s.kind LEFT JOIN @.note n ON n.rowid=s.id`,
  links: `${LINK},s.public,l.source IS NULL,t.public,l.target IS NULL,k.text,l.state,l.start,l.stop,l.name,l.data,d.link IS NULL,d.data
    FROM @.link l ${LINK_FILE} LEFT JOIN @.symbol s ON s.id=l.source LEFT JOIN @.symbol t ON t.id=l.target
    LEFT JOIN @.word k ON k.id=l.kind LEFT JOIN @.link_data d ON d.link=l.id`,
  members: `${LINK},s.public FROM @.candidate c LEFT JOIN @.link l ON l.id=c.link ${LINK_FILE} LEFT JOIN @.symbol s ON s.id=c.symbol`,
  uses: `${LINK},y.public,y.evidence,y.version_source FROM @.library_use u LEFT JOIN @.link l ON l.id=u.link ${LINK_FILE} LEFT JOIN @.library y ON y.id=u.library`,
  libraries:
    "public,ecosystem,unit,symbol,version,version_source,evidence FROM @.library",
  pairs: `a.path,b.path,p.dst IS NULL,k.text,p.state,p.links
    FROM @.file_pair p LEFT JOIN @.file a ON a.id=p.src LEFT JOIN @.file b ON b.id=p.dst LEFT JOIN @.word k ON k.id=p.kind`,
  notes: "s.public FROM @.note n LEFT JOIN @.symbol s ON s.id=n.rowid",
  decided:
    "f.path FROM @.link_data d LEFT JOIN @.link l ON l.id=d.link LEFT JOIN @.file f ON f.id=l.id>>24",
  texts: "f.path FROM @.source t LEFT JOIN @.file f ON f.id=t.id",
  contexts: "path,body FROM @.graph_contexts",
};
/** The tables in which two graphs by number differ, whatever numbers each
 * gave: an edited one and a fresh one of the same files must not. */
export function numberedDifferences(path: string, other: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS other").run(other);
    return Object.entries(ROWS).flatMap(([table, rows]) => {
      const of = (graph: string) => `SELECT ${rows.replaceAll("@", graph)}`;
      const [a, b] = [of("main"), of("other")];
      const { n, only, missing } = db
        .prepare(
          `SELECT (SELECT count(*) FROM (${a}))-(SELECT count(*) FROM (${b})) AS n,
             (SELECT count(*) FROM (${a} EXCEPT ${b})) AS only,(SELECT count(*) FROM (${b} EXCEPT ${a})) AS missing`,
        )
        .get()! as Record<string, number>;
      return n || only || missing
        ? [`${table}: ${only} of its own, ${missing} missing, ${n} more rows`]
        : [];
    });
  } finally {
    db.close();
  }
}

/** What to ask of each read; a question about a folder's range is made by the
 * reads asked. A read without an entry does not compile. */
type Questions = {
  [Name in keyof GraphReads]: (
    | Parameters<GraphReads[Name]>
    | ((reads: GraphReads) => Parameters<GraphReads[Name]>)
  )[];
};
const some = <T>(all: readonly T[], n: number): T[] =>
  all.length <= n
    ? [...all]
    : Array.from(
        { length: n },
        (_, i) => all[Math.floor((i * all.length) / n)]!,
      );
function busiest(values: Iterable<string | null>, n: number): string[] {
  const counts = new Map<string, number>();
  for (const value of values)
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .slice(0, n)
    .map(([value]) => value);
}
const NOTES = 21;
const NO_SYMBOL = `symbol:${"0".repeat(64)}`;

/** Questions about the busiest, the failed and a spread of the rest. */
function questionsFor(
  { reads }: OpenGraph,
  otherUnits: readonly string[],
): Questions {
  const links = reads.links();
  const symbols = reads.findSymbols();
  const all = reads.fileSummaries();
  const problems = all.filter((file) => file.status !== "clean");
  const paths = [
    ...new Set([
      ...busiest(
        links.map((link) => link.file),
        8,
      ),
      ...some(problems, 6).map((file) => file.path),
      ...some(all, 20).map((file) => file.path),
      "no/such.ts",
    ]),
  ];
  const ids = [
    ...new Set([
      ...busiest(
        links.map((link) => link.targetId),
        8,
      ),
      ...busiest(
        links.map((link) => link.sourceId),
        8,
      ),
      ...busiest(
        links.flatMap((link) => link.candidates.map((c) => c.id)),
        6,
      ),
      ...some(symbols, 20).map((symbol) => symbol.id),
      NO_SYMBOL,
      "missing",
    ]),
  ];
  const asked = ids.flatMap((id) => reads.getSymbol(id) ?? []);
  const kinds = [...new Set(links.map((link) => link.kind))];
  const modules = [...new Set(all.map((file) => file.module)), "none"];
  const libraries = links.flatMap((link) => link.libraries ?? []);
  const units = [
    ...otherUnits,
    ...busiest(
      libraries.map((l) => l.unit),
      5,
    ),
    "none",
  ];
  const names = [
    ...some(asked, 10).map((symbol) => symbol.name),
    ...some(asked, 5).map((symbol) => symbol.identity),
    "nosuchname",
  ];
  const texts = ["a", "new", "Config", "parse", "is a", "the ", "%", "_x"];
  texts.push(...names.slice(0, 4), "é", 'say "', "nosuchthing");
  const folders = [
    ...new Set(
      paths.flatMap((path) =>
        path.split("/").map((_, i, parts) => parts.slice(0, i).join("/")),
      ),
    ),
  ];
  const inside = some(folders.filter(Boolean), 4);
  const each = <T>(values: readonly T[]) => values.map((value): [T] => [value]);
  const nodes = [
    ...paths.map((path) => ({ type: "file" as const, path })),
    ...ids.map((id) => ({ type: "symbol" as const, id })),
  ];
  const unit = libraries.find((l) => l.symbol !== undefined);
  const limits = [1, 7, 200];
  const byModule = modules.map((m): [string, Set<string>] => [
    m,
    new Set(paths),
  ]);
  const searched = [
    ...texts.flatMap((text): [string, string][] => [
      [text, ""],
      [text, "src"],
    ]),
  ];
  return {
    analysisLinks: each(modules),
    analysisLinksAt: byModule,
    moduleLinks: each(modules),
    moduleInputLinks: each(modules),
    moduleInputLinksAt: byModule,
    toolchainLinkCounts: each(modules),
    hasRustToolchainLinks: [[]],
    links: [[]],
    unresolved: [[]],
    counts: [[]],
    countsWithFirstProblem: [[]],
    outgoing: ids.flatMap((id): [string, string?][] => [[id], [id, "calls"]]),
    incoming: ids.flatMap((id): [string, string?][] => [[id], [id, "calls"]]),
    incomingLinks: ids.flatMap((id) =>
      limits.flatMap((limit): [string, string[] | undefined, number][] => [
        [id, undefined, limit],
        [id, kinds.slice(0, 2), limit],
      ]),
    ),
    incomingLinkCounts: ids.flatMap((id): [string, string[]?][] => [
      [id],
      [id, kinds.slice(0, 2)],
    ]),
    incomingCallCount: each(ids),
    callLinks: ids.flatMap((id) =>
      (["incoming", "outgoing", "first-per-target"] as const).flatMap((way) =>
        limits.map((limit): [string, typeof way, number] => [id, way, limit]),
      ),
    ),
    linksForFile: paths.flatMap((path): [string, number?][] => [
      [path],
      [path, 10],
    ]),
    libraryUses: [
      ...units.map((u): [string, undefined, number] => [u, undefined, 50]),
      ...(unit
        ? [[unit.unit, unit.symbol, 50] as [string, string, number]]
        : []),
    ],
    libraryUseCount: [
      ...units.map((u): [string, undefined] => [u, undefined]),
      ...(unit ? [[unit.unit, unit.symbol] as [string, string]] : []),
    ],
    hasLibraryUnit: units.flatMap((u): [string, string][] => [
      [u, "npm"],
      [u, libraries[0]?.ecosystem ?? "go"],
    ]),
    neighbourhood: some(ids, 12).flatMap((id): [string, number, string?][] => [
      [id, 1],
      [id, 2, "calls"],
    ]),
    unresolvedCallHints: [
      ...some(asked, 6).map((s): [(typeof asked)[0][]] => [[s]]),
      [some(asked, 4), undefined],
      [[], ["calls"]],
    ],
    files: [[]],
    getFile: each(paths),
    filesAt: [[paths]],
    lightFilesAt: [[paths]],
    factsTextAt: [[paths]],
    resolutionFiles: [[kinds.slice(0, 2)], [kinds, paths]],
    fileInventory: [[], ...each(paths)],
    fileSummaries: [[]],
    isParseFailure: each(paths),
    failedFiles: [[]],
    fileSnapshot: each(paths),
    hasFile: each(paths),
    hasFilesUnder: each([...folders, "no/such"]),
    contexts: [[]],
    selectedContexts: [[reads.contexts().map((file) => file.path)]],
    contextInventory: [[]],
    findSymbols: [
      [],
      ...names.map((name): [{ name: string }] => [{ name }]),
      ...paths.map((file): [{ file: string }] => [{ file }]),
      [{ kind: "function", file: paths[0]! }],
    ],
    getSymbol: each(ids),
    symbolReferences: [[new Set(ids)]],
    symbolsOfFiles: [[paths]],
    symbolsAt: asked.flatMap(
      ({ file, range }): [string, number, number, boolean][] => [
        [file, range.start, range.start, true],
        [file, range.start, range.end, false],
      ],
    ),
    symbolsForFile: paths.flatMap((path): [string, number][] => [
      [path, 5],
      [path, 500],
    ]),
    searchSymbols: texts.flatMap((text): [string, number, boolean?][] => [
      [text, 20],
      [text, 20, true],
    ]),
    symbolWordRows: [[]],
    namedSymbols: names.flatMap((name): [string, number, string?][] => [
      [name, 10],
      [name, 10, inside[0] ?? ""],
    ]),
    namedSymbolsWith: asked.map((s): [string, string, number] => [
      s.name,
      s.identity.slice(0, 3),
      10,
    ]),
    fileState: each(paths),
    adjacentProblems: each(paths),
    fileDeclarations: each(paths),
    fileNote: each(paths),
    declarationLabels: [[ids]],
    linksFromFile: each(paths),
    filesLinkingTo: paths.map((path): [string, number] => [path, 5]),
    linksIntoFile: paths.map((path): [string, string[]] => [
      path,
      paths.slice(0, 5),
    ]),
    openLinksOfFile: each(paths),
    linkFan: each(nodes),
    linkedDeclarations: ids.flatMap((id): [string, "in" | "out", number][] => [
      [id, "in", 200],
      [id, "out", 5],
    ]),
    missingCrateSource: each(nodes),
    unresolvedExample: nodes.flatMap(
      (node): [typeof node, "go" | "typescript"][] => [
        [node, "go"],
        [node, "typescript"],
      ],
    ),
    folderSearch: each(inside),
    nameTiers: [
      ...searched.map(([text, path]): [string, number, string] => [
        text,
        41,
        path,
      ]),
      ...texts.flatMap((text) => [
        (): [string, number, { file: string }] => [
          text,
          41,
          { file: paths[0]! },
        ],
        ...inside.map(
          (dir) =>
            (own: GraphReads): Parameters<GraphReads["nameTiers"]> => [
              text,
              41,
              own.folderSearch(dir),
            ],
        ),
      ]),
    ],
    matchingFiles: [
      ...texts.map((text): [string, number] => [text, 41]),
      ...paths.map((path): [string, number] => [path, 3]),
      ...["", "e"].flatMap((text) => [
        ...(["problems", "messages", "failed"] as const).map(
          (scope): [string, number, { problems: typeof scope }] => [
            text,
            41,
            { problems: scope },
          ],
        ),
        ...inside.map((folder): [string, number, { folder: string }] => [
          text,
          41,
          { folder },
        ]),
      ]),
    ],
    matchingNotes: [
      ...searched.map(([text, path]): [string, number, string[], string] => [
        text,
        NOTES,
        ids.slice(0, 5),
        path,
      ]),
      ...texts.flatMap((text) => [
        (): Parameters<GraphReads["matchingNotes"]> => [
          text,
          NOTES,
          [],
          { file: paths[0]! },
        ],
        ...inside.map(
          (dir) =>
            (own: GraphReads): Parameters<GraphReads["matchingNotes"]> => [
              text,
              NOTES,
              [],
              own.folderSearch(dir),
            ],
        ),
      ]),
    ],
    currentRollup: folders.map((): [] => []),
  };
}

/** Notes come in the order their rows were written in the store in use, which
 * an edit changes; by number they come by declaration. A page that is not full
 * must hold the same notes, a full one as many. */
function comparableNotes(answer: unknown): unknown {
  const notes = answer as ReturnType<GraphReads["matchingNotes"]>;
  return notes.length < NOTES
    ? notes.sort((a, b) => (a.id < b.id ? -1 : 1))
    : notes.length;
}
/** An answer as text, with every object's keys in order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (key, item: unknown): unknown => {
    if (item instanceof Map) return [...item];
    // The text of a result (factsTextAt) is compared as the result.
    if (key === "result" && typeof item === "string") return JSON.parse(item);
    return item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item;
  }) ?? "undefined";
const isWalk = (answer: unknown): answer is Iterable<unknown> =>
  typeof answer === "object" &&
  answer !== null &&
  Symbol.iterator in answer &&
  !(answer instanceof Map);

/** Asks every question of one read and returns the answers, walked to the end. */
function ask(
  { reads }: OpenGraph,
  name: keyof GraphReads,
  questions: Questions,
  folders: readonly string[],
): unknown[] {
  if (name === "currentRollup") {
    const rollup = reads.currentRollup();
    return folders.map(
      (dir) =>
        rollup && [
          folderChildren(rollup, dir, 20, { offset: 0 }),
          [...folderLinkCounts(rollup, dir)],
        ],
    );
  }
  const read = reads[name] as (...asked: unknown[]) => unknown;
  return questions[name].map((question) => {
    const answer = read(
      ...(typeof question === "function" ? question(reads) : question),
    );
    return isWalk(answer) ? [...answer] : answer;
  });
}

export interface ReadComparison {
  read: string;
  questions: number;
  /** Questions with an answer that holds something. */
  answered: number;
  different: { question: string; stored: string; numbered: string }[];
  /** Median processor milliseconds per question. */
  ms: [stored: number, numbered: number];
}
/** Asks both graphs everything. Without `rounds` nothing is measured. */
export function compareReads(
  stored: OpenGraph,
  numbered: OpenGraph,
  {
    rounds = 1,
    only,
    units = [],
  }: {
    rounds?: number;
    only?: RegExp | undefined;
    /** Library units to ask for that `stored` may not use. */
    units?: readonly string[];
  } = {},
): ReadComparison[] {
  const questions = questionsFor(stored, units);
  const folders = questions.hasFilesUnder.flatMap((question) =>
    typeof question === "function" ? [] : question[0],
  );
  const names = (Object.keys(questions) as (keyof GraphReads)[]).filter(
    (name) => !only || only.test(name),
  );
  return names.map((name) => {
    const graphs = [stored, numbered];
    const times: [number[], number[]] = [[], []];
    const answers: unknown[][] = [];
    let spent = 0;
    for (let round = 0; round < rounds; round++) {
      // Three rounds are enough for a read that takes seconds.
      if (round >= 3 && spent > 5_000) break;
      for (const i of round % 2 ? [1, 0] : [0, 1]) {
        const start = process.cpuUsage();
        answers[i] = ask(graphs[i]!, name, questions, folders);
        const { user, system } = process.cpuUsage(start);
        times[i]!.push((user + system) / 1000 / questions[name].length);
        spent += (user + system) / 1000;
      }
    }
    const [a, b] = answers.map((all) =>
      all.map((answer) =>
        canonical(name === "matchingNotes" ? comparableNotes(answer) : answer),
      ),
    );
    const median = (all: number[]) =>
      all.sort((x, y) => x - y)[Math.floor(all.length / 2)]!;
    return {
      read: name,
      questions: a!.length,
      answered: a!.filter(
        (answer) =>
          !["undefined", "null", "[]", "{}", "false", "0"].includes(answer),
      ).length,
      different: a!.flatMap((answer, i) =>
        answer === b![i]
          ? []
          : {
              question: canonical(questions[name][i]),
              stored: answer,
              numbered: b![i]!,
            },
      ),
      ms: [median(times[0]), median(times[1])],
    };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [from, to, rounds, only] = process.argv.slice(2);
  const stored = openGraphReads(from!);
  if (!existsSync(to!)) writeNumbered(stored, to!);
  const numbered = openGraphReads(to!);
  console.log(JSON.stringify(stored.reads.counts()));
  console.log(
    "read | questions | answered | different | stored ms | numbered ms | ratio",
  );
  const all = compareReads(stored, numbered, {
    rounds: Number(rounds ?? 3),
    only: only === undefined ? undefined : RegExp(only),
  });
  for (const { read, questions, answered, different, ms } of all) {
    const [a, b] = ms;
    console.log(
      `${read} | ${questions} | ${answered} | ${different.length} | ${a.toFixed(3)} | ${b.toFixed(3)} | ${(b / a).toFixed(2)}`,
    );
    for (const { question, ...answers } of different.slice(0, 2)) {
      const at = [...answers.stored].findIndex(
        (c, i) => c !== answers.numbered[i],
      );
      const near = (text: string) => text.slice(Math.max(0, at - 80), at + 160);
      console.log(`  ${question.slice(0, 160)}`);
      console.log(`  - ${near(answers.stored)}\n  + ${near(answers.numbered)}`);
    }
  }
  stored.close();
  numbered.close();
  process.exitCode = all.some(({ different }) => different.length) ? 1 : 0;
}
