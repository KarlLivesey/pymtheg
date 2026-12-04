// SPDX-License-Identifier: MIT
// M0: what a cold index keeps alive, at 50 and at 500 generated files with
// the same largest file and the same largest unit (memory-scaling-projects.mjs).
// Peak memory must scale with the largest unit, never with the project. At
// stage checkpoints the test counts live objects after a full garbage
// collection with v8.queryObjects: each object of interest is tagged by a
// marker held in a WeakMap, so a marker lives exactly as long as its object.
// Counts only, never timing or heap sizes. Each count that holds today is
// asserted; each that grows with the project is a todo test naming the chunk
// planned to bound it, so that chunk turns it into a plain test.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queryObjects } from "node:v8";
import ts from "typescript";
import {
  discoverLanguages,
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import { typescriptModule } from "../dist/graph/languages/typescript/index.js";
import { generate, UNIT } from "./memory-scaling-projects.mjs";

const SMALL = 50;
const LARGE = 500;

// One marker class per kind of object counted. Every marker is a Mark, so
// one query (one full collection and heap walk) counts every kind.
class Mark {}
const kinds = {
  parsed: class ParsedResult extends Mark {},
  analysisInput: class AnalysisInputFile extends Mark {},
  analysisResult: class AnalysisResult extends Mark {},
  resolveFile: class ResolveInputFile extends Mark {},
  resolveSymbol: class ResolveInputSymbol extends Mark {},
  resolveLink: class ResolveInputLink extends Mark {},
  resolution: class ResolutionDecision extends Mark {},
  storedFile: class StoredFileRecord extends Mark {},
  storedSymbol: class StoredSymbolRecord extends Mark {},
  storedLink: class StoredLinkRecord extends Mark {},
};
const SourceFile = ts.createSourceFile(
  "marker.ts",
  "",
  ts.ScriptTarget.Latest,
).constructor;

/** One index run's tags and samples; a sample keeps each count's maximum. */
class Run {
  marks = new Map(
    Object.values(kinds).map((Marker) => [Marker, new WeakMap()]),
  );
  samples = new Map();
  constructor(typescript) {
    this.typescript = typescript;
  }
  tag(Marker, items) {
    const marks = this.marks.get(Marker);
    for (const item of items ?? [])
      if (item !== null && typeof item === "object")
        marks.set(item, new Marker());
  }
  sample(point) {
    // A summary names each live marker's class ("ParsedResult {}").
    const live = new Map();
    for (const summary of queryObjects(Mark, { format: "summary" }))
      live.set(summary, (live.get(summary) ?? 0) + 1);
    const counts = {};
    for (const [name, Marker] of Object.entries(kinds))
      counts[name] = live.get(`${Marker.name} {}`) ?? 0;
    if (this.typescript)
      counts.tsSourceFiles = queryObjects(SourceFile, { format: "count" });
    const previous = this.samples.get(point) ?? {};
    for (const [name, value] of Object.entries(counts))
      counts[name] = Math.max(value, previous[name] ?? 0);
    this.samples.set(point, counts);
  }
}

/** The language's module with its stages observed; behaviour unchanged. */
function observed(module, run) {
  return {
    ...module,
    ...(module.parse && {
      async parse(input) {
        const result = await module.parse(input);
        run.tag(kinds.parsed, [result]);
        return result;
      },
    }),
    async analyze(context) {
      run.tag(kinds.analysisInput, context.files);
      run.sample("analyze input");
      const output = await module.analyze(context);
      run.tag(
        kinds.analysisResult,
        "resolutionFiles" in output ? output.files : output,
      );
      run.sample("analyze returned");
      return output;
    },
    async resolve(context) {
      run.tag(kinds.resolveFile, context.files);
      run.tag(kinds.resolveSymbol, context.symbols);
      run.tag(kinds.resolveLink, context.links);
      run.sample("resolve input");
      const result = await module.resolve(context);
      run.tag(kinds.resolution, [
        ...(Array.isArray(result) ? result : result.resolutions),
        ...(Array.isArray(result) ? [] : result.links),
      ]);
      return result;
    },
  };
}

/** Tags every record the store hands out, and samples around its writes. */
function observeStore(store, run) {
  const reads = {
    storedFile: ["files", "filesAt", "resolutionFiles"],
    storedSymbol: ["findSymbols", "symbolsOfFiles", "symbolReferences"],
    storedLink: [
      "links",
      "moduleLinks",
      "moduleInputLinks",
      "moduleInputLinksAt",
      "analysisLinks",
      "analysisLinksAt",
    ],
  };
  for (const [kind, methods] of Object.entries(reads))
    for (const method of methods) {
      const read = store[method];
      if (typeof read !== "function") continue;
      store[method] = function (...args) {
        const value = read.apply(this, args);
        const tag = (list) => (run.tag(kinds[kind], list), list);
        return typeof value?.then === "function" ? value.then(tag) : tag(value);
      };
    }
  // All parse results exist and none is written yet: the first context write
  // opens the parse write.
  const replaceContexts = store.replaceContexts;
  let parsed = false;
  store.replaceContexts = function (...args) {
    if (!parsed) run.sample("parsed, before write");
    parsed = true;
    return replaceContexts.apply(this, args);
  };
  const replaceAnalysis = store.replaceAnalysis;
  store.replaceAnalysis = function (...args) {
    run.sample("resolution write");
    return replaceAnalysis.apply(this, args);
  };
}

/** One cold index of a generated project; the samples it took. */
async function measure(language, files) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-memory-scaling-"));
  const run = new Run(language === "typescript");
  let store;
  try {
    const root = join(scratch, "project");
    await generate(language, root, files);
    // A tsconfig group's program is alive while its files' syntax is
    // checked, and every program checks the library file p0/src/f0.ts once:
    // sample in the first program and in the last.
    let programs = 0;
    const base =
      language === "typescript"
        ? typescriptModule({
            syntaxFault(path) {
              if (path !== "packages/p0/src/f0.ts") return;
              programs++;
              if (programs === 1) run.sample("first typescript program");
              if (programs === files / UNIT)
                run.sample("last typescript program");
            },
          })
        : undefined;
    const registry = await discoverLanguages();
    const modules = registry.modules.map((module) =>
      module.id === language ? observed(base ?? module, run) : module,
    );
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "memory");
    observeStore(store, run);
    const report = await indexProject(
      root,
      new LanguageRegistry(modules),
      store,
    );
    assert.equal(report.claimed, files);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    assert.deepEqual(report.failed, []);
    if (language === "typescript") assert.equal(programs, files / UNIT);
    run.sample("indexed");
    return { report, samples: Object.fromEntries(run.samples) };
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Per language, the counts that hold today (`zero`: none alive; `bounded`:
 * the same at both sizes) and those that grow with the project, each with
 * the chunk planned to bound it.
 */
const languages = {
  typescript: {
    zero: [
      ["resolve input", "analysisInput"],
      ["resolve input", "analysisResult"],
      ["resolve input", "resolveFile"],
      ["resolve input", "tsSourceFiles"],
      ["resolution write", "resolveSymbol"],
      ["resolution write", "resolveLink"],
    ],
    bounded: [],
    grows: [
      ["analyze input", "analysisInput", "C4: analysis input reader"],
      // One more per tsconfig group, alive before the first program is
      // built: the project model's parsed config of every group.
      [
        "first typescript program",
        "tsSourceFiles",
        "T5b: the project model holds every group's parsed config",
      ],
      ["last typescript program", "analysisInput", "C4: analysis input reader"],
      [
        "analyze returned",
        "analysisResult",
        "T1/T2: TypeScript results staged in the store",
      ],
      ["resolve input", "resolveSymbol", "C1: own-module resolve input"],
      ["resolve input", "resolveLink", "C1: own-module resolve input"],
      ["resolution write", "resolution", "T1/T2: results staged in the store"],
      ["resolution write", "storedSymbol", "C2: validation by id"],
      ["resolution write", "storedLink", "C2: validation by id"],
    ],
  },
  go: {
    zero: [
      ["resolve input", "analysisInput"],
      ["resolve input", "analysisResult"],
      ["resolution write", "resolveFile"],
      ["resolution write", "resolveSymbol"],
      ["resolution write", "resolveLink"],
    ],
    bounded: [["analyze input", "parsed"]],
    grows: [
      ["parsed, before write", "parsed", "C3: parse staging"],
      ["analyze input", "analysisInput", "C4: analysis input reader"],
      ["analyze returned", "analysisResult", "C5: per-file result sink"],
      ["resolve input", "resolveFile", "G2b: Go resolution per package"],
      ["resolve input", "resolveSymbol", "C1: own-module resolve input"],
      ["resolve input", "resolveLink", "C1: own-module resolve input"],
      ["resolution write", "resolution", "G2b: Go resolution per package"],
      ["resolution write", "storedFile", "C2: validation by id"],
      ["resolution write", "storedSymbol", "C2: validation by id"],
      ["resolution write", "storedLink", "C2: validation by id"],
    ],
  },
  rust: {
    zero: [
      ["resolve input", "analysisInput"],
      ["resolve input", "analysisResult"],
      ["resolution write", "resolveFile"],
      ["resolution write", "resolveSymbol"],
      ["resolution write", "resolveLink"],
    ],
    bounded: [["analyze input", "parsed"]],
    grows: [
      ["parsed, before write", "parsed", "C3: parse staging"],
      ["analyze input", "analysisInput", "C4: analysis input reader"],
      ["analyze returned", "analysisResult", "C5: per-file result sink"],
      ["resolve input", "resolveFile", "R3: Rust resolution per crate"],
      ["resolve input", "resolveSymbol", "C1: own-module resolve input"],
      ["resolve input", "resolveLink", "C1: own-module resolve input"],
      ["resolution write", "resolution", "R3: Rust resolution per crate"],
      ["resolution write", "storedSymbol", "C2: validation by id"],
      ["resolution write", "storedLink", "C2: validation by id"],
    ],
  },
};

for (const [language, expected] of Object.entries(languages))
  describe(`${language} index memory at ${SMALL} and ${LARGE} files`, () => {
    let small;
    let large;
    before(async () => {
      small = await measure(language, SMALL);
      large = await measure(language, LARGE);
    });
    after(() => {
      // PYM_MEMORY_TABLE=1: the table the plan's chunks are measured by.
      if (!process.env.PYM_MEMORY_TABLE || !large) return;
      for (const [point, counts] of Object.entries(large.samples))
        for (const [name, value] of Object.entries(counts))
          if (value || small.samples[point]?.[name])
            console.log(
              `| ${language} | ${point} | ${name} | ${small.samples[point]?.[name] ?? 0} | ${value} |`,
            );
    });
    const count = (run, point, name) => {
      const counts = run.samples[point];
      assert.ok(counts, `checkpoint "${point}" was reached`);
      return counts[name];
    };
    test("every file is indexed, with symbols and links, at both sizes", () => {
      assert.equal(small.report.claimed, SMALL);
      assert.equal(large.report.claimed, LARGE);
      for (const run of [small, large]) {
        assert.ok(run.report.symbols >= 2 * run.report.claimed);
        assert.ok(run.report.links >= run.report.claimed);
      }
    });
    test("nothing counted is alive once the index returns", () => {
      for (const run of [small, large])
        for (const [name, value] of Object.entries(run.samples.indexed))
          assert.equal(value, 0, name);
    });
    for (const [point, name] of expected.zero)
      test(`no ${name} is alive at ${point}`, () => {
        assert.equal(count(small, point, name), 0);
        assert.equal(count(large, point, name), 0);
      });
    if (language === "typescript")
      test("each tsconfig group's program is released before the next is built", () => {
        const added = (run) =>
          count(run, "last typescript program", "tsSourceFiles") -
          count(run, "first typescript program", "tsSourceFiles");
        assert.equal(added(large), added(small));
      });
    for (const [point, name] of expected.bounded)
      test(`${name} at ${point} does not grow with the project`, () => {
        assert.ok(count(small, point, name) > 0);
        assert.equal(count(large, point, name), count(small, point, name));
      });
    for (const [point, name, chunk] of expected.grows)
      test(
        `${name} at ${point} does not grow with the project`,
        { todo: chunk },
        () => {
          assert.equal(count(large, point, name), count(small, point, name));
        },
      );
  });
