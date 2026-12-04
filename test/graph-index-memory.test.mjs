// SPDX-License-Identifier: MIT
// C-2: indexing must not keep decoded graph records alive or deep-copy the
// graph per module. Behaviour proxies, not memory sizes: v8.queryObjects
// counts live objects after a full garbage collection, so the counts below are
// exact and independent of machine speed or heap limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queryObjects } from "node:v8";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import { module as synthetic } from "./fixtures/graph-core/synthetic.mjs";
import ts from "typescript";
import typescriptModule, {
  statistics,
  typescriptModule as typescriptModuleFactory,
} from "../dist/graph/languages/typescript/index.js";
import {
  isNameRestorer,
  nameRestorer,
} from "../dist/graph/languages/typescript/rename.js";
import { projectModel } from "../dist/graph/languages/typescript/project.js";
import { storedKeyNames } from "../dist/graph/languages/typescript/symbols.js";

/** Marks every decoded stored file record so live ones can be counted. */
class DecodedFile {}
const isFileRecord = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  typeof value.text === "string" &&
  typeof value.result === "object";

async function observe(counts, run) {
  const parse = JSON.parse;
  const clone = globalThis.structuredClone;
  JSON.parse = function (...args) {
    const value = parse.apply(this, args);
    if (isFileRecord(value))
      Object.setPrototypeOf(value, DecodedFile.prototype);
    return value;
  };
  // Count stored file records handed to structuredClone, at any depth.
  globalThis.structuredClone = (value, ...rest) => {
    const seen = new Set();
    const walk = (item) => {
      if (item === null || typeof item !== "object" || seen.has(item)) return;
      seen.add(item);
      if (isFileRecord(item) && "module" in item) counts.clonedFiles++;
      for (const child of Object.values(item)) walk(child);
    };
    walk(value);
    return clone(value, ...rest);
  };
  try {
    await run();
  } finally {
    JSON.parse = parse;
    globalThis.structuredClone = clone;
  }
}
const live = () => queryObjects(DecodedFile, { format: "count" });

test("graph resolution reads decode SQLite rows as they are fetched", async () => {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-graph-row-read-"));
  const store = new SqliteGraphStore(":memory:", "row-read");
  try {
    await writeFile(join(root, "sample.syn"), "sample");
    const report = await indexProject(
      root,
      new LanguageRegistry([synthetic]),
      store,
    );
    assert.deepEqual(report.resolutionErrors, []);
    const methods = [
      () => store.findSymbols(),
      () => store.moduleInputLinks(synthetic.id),
      () => store.analysisLinks(synthetic.id),
    ];
    const before = methods.map((read) => read());
    assert.ok(before.every((rows) => rows.length));
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = (sql) => {
      const statement = prepare(sql);
      if (/^\s*SELECT (?:l\.body|body FROM graph_symbols)\b/.test(sql))
        statement.all = () =>
          assert.fail("graph rows must be read incrementally");
      return statement;
    };
    assert.deepEqual(
      methods.map((read) => read()),
      before,
    );
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a full TypeScript re-index releases stored results before opening the compiler program", async () => {
  class PreviousResult {}
  let reopening = false;
  let liveDuringAnalysis;
  class ObservedStore extends SqliteGraphStore {
    filesAt(paths) {
      const files = super.filesAt(paths);
      if (reopening)
        for (const file of files)
          Object.setPrototypeOf(file.result, PreviousResult.prototype);
      return files;
    }
  }
  const registry = new LanguageRegistry([
    typescriptModuleFactory({
      syntaxFault() {
        if (reopening && liveDuringAnalysis === undefined)
          liveDuringAnalysis = queryObjects(PreviousResult, {
            format: "count",
          });
      },
    }),
  ]);
  const root = await mkdtemp(join(tmpdir(), "pymtheg-ts-results-"));
  const store = new ObservedStore(":memory:", "stored-results");
  try {
    const config = join(root, "tsconfig.json");
    await writeFile(config, '{"compilerOptions":{"strict":false}}');
    await writeFile(join(root, "a.ts"), "export function f() { return 1; }");
    await writeFile(join(root, "b.ts"), 'import { f } from "./a";\nf();');
    const before = await indexProject(root, registry, store);
    assert.deepEqual(before.analysisErrors, []);
    const links = store.links();
    await writeFile(config, '{"compilerOptions":{"strict":true}}');
    reopening = true;
    const after = await indexProject(root, registry, store);
    assert.deepEqual(after.analysisErrors, []);
    assert.deepEqual(
      after.analysisPaths?.map(({ path }) => path),
      ["full"],
    );
    assert.equal(liveDuringAnalysis, 0);
    assert.deepEqual(store.links(), links);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("indexing keeps no decoded file alive and deep-copies no file record, at any project size", async () => {
  for (const count of [20, 80]) {
    const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-memory-"));
    let store;
    try {
      const root = join(scratch, "project");
      await mkdir(root);
      // The last file belongs to the second module: a module that owns no
      // file is not handed the graph at all (C-22).
      for (let i = 0; i < count; i++)
        await writeFile(
          join(root, `${i}.${i === count - 1 ? "syn2" : "syn"}`),
          `source ${i}`,
        );
      store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "memory");
      let counts;
      // Two modules over the same files: the second must not see the first's
      // resolver input still alive, and nothing may outlive the run.
      const second = {
        ...synthetic,
        id: "second",
        extensions: [".syn2"],
        resolve(context) {
          counts.liveDuringResolve.push(live());
          // It resolves nothing, but it still gets the graph.
          return synthetic.resolve({ ...context, symbols: [], links: [] });
        },
      };
      const first = {
        ...synthetic,
        // A project phase over every file: its input and results must be
        // gone before resolution starts.
        analyze({ files }) {
          return files.map((file) => ({
            path: file.path,
            result: file.result,
          }));
        },
        resolve(context) {
          counts.liveDuringResolve.push(live());
          // Derived links on its own files only.
          return synthetic.resolve({
            ...context,
            symbols: context.symbols.filter(
              (symbol) => symbol.module === synthetic.id,
            ),
          });
        },
      };
      const registry = new LanguageRegistry([first, second]);
      for (const run of ["cold", "unchanged", "edited"]) {
        if (run === "edited")
          await writeFile(join(root, "0.syn"), "edited source");
        counts = { clonedFiles: 0, liveDuringResolve: [] };
        await observe(counts, async () => {
          const report = await indexProject(root, registry, store);
          assert.equal(report.symbols, count * 10, run);
          assert.deepEqual(report.resolutionErrors, [], run);
        });
        assert.equal(counts.clonedFiles, 0, `${run}: no file record cloned`);
        // While a module resolves, only its own input (one record per file)
        // is alive: no store cache, no earlier module's copy.
        assert.deepEqual(counts.liveDuringResolve, [count, count], run);
        assert.equal(live(), 0, `${run}: no decoded record outlives the run`);
      }
    } finally {
      store?.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }
});

test("a module's analysis write prepares each statement once, however many links it writes", async () => {
  const prepared = [];
  for (const count of [20, 80]) {
    const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-statements-"));
    let store;
    try {
      const root = join(scratch, "project");
      await mkdir(root);
      for (let i = 0; i < count; i++)
        await writeFile(join(root, `${i}.syn`), `source ${i}`);
      store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "statements");
      // Count statements prepared while the store writes a module's
      // resolution: ten resolved links, ten definite and ten candidate
      // derived links per file.
      let writing = false;
      let calls = 0;
      const prepare = store.db.prepare.bind(store.db);
      store.db.prepare = (sql) => {
        if (writing) calls++;
        return prepare(sql);
      };
      const replace = store.replaceAnalysis.bind(store);
      store.replaceAnalysis = (...args) => {
        writing = true;
        try {
          return replace(...args);
        } finally {
          writing = false;
        }
      };
      const report = await indexProject(
        root,
        new LanguageRegistry([synthetic]),
        store,
      );
      assert.equal(report.links, count * 30);
      assert.equal(report.ambiguous, count * 10);
      prepared.push(calls);
    } finally {
      store?.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }
  // The reads before the write prepare a fixed few as well.
  assert.equal(prepared[0], prepared[1], JSON.stringify(prepared));
  assert.ok(prepared[0] <= 12, JSON.stringify(prepared));
});

/**
 * A storage backend that does not declare independent reads: it caches its
 * symbol list and returns the same records to every caller, and it lacks the
 * optional light reads.
 */
function cachingAdapter(store) {
  let symbols;
  return {
    projectId: store.projectId,
    files: () => store.files(),
    getFile: (path) => store.getFile(path),
    contexts: () => store.contexts(),
    replaceContexts: (files) => store.replaceContexts(files),
    isParseFailure: (path) => store.isParseFailure(path),
    replaceFile(file, parseFailure) {
      symbols = undefined;
      return store.replaceFile(file, parseFailure);
    },
    removeFile(path) {
      symbols = undefined;
      return store.removeFile(path);
    },
    findSymbols: (query) =>
      query && Object.keys(query).length
        ? store.findSymbols(query)
        : (symbols ??= store.findSymbols()),
    links: () => store.links(),
    outgoing: (id, kind) => store.outgoing(id, kind),
    incoming: (id, kind) => store.incoming(id, kind),
    unresolved: () => store.unresolved(),
    ambiguous: () => store.ambiguous(),
    resolveLinks: (resolutions) => store.resolveLinks(resolutions),
    replaceAnalysis: (module, result) => store.replaceAnalysis(module, result),
    neighbourhood: (id, depth, kind) => store.neighbourhood(id, depth, kind),
    close: () => store.close(),
  };
}

test("a store that does not declare independent reads still gives each resolver its own input", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-shared-"));
  let store;
  try {
    const root = join(scratch, "project");
    await mkdir(root);
    for (let i = 0; i < 5; i++)
      await writeFile(join(root, `${i}.syn`), `source ${i}`);
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "shared");
    // Runs first and scribbles over the symbols it was given.
    const mutator = {
      id: "mutator",
      version: "1",
      extensions: [".mut"],
      parse: () => ({
        status: "clean",
        diagnostics: [],
        symbols: [],
        links: [],
      }),
      resolve({ symbols }) {
        for (const symbol of symbols) {
          symbol.name = "changed";
          symbol.key = "changed";
        }
        return [];
      },
    };
    const report = await indexProject(
      root,
      new LanguageRegistry([mutator, synthetic]),
      cachingAdapter(store),
    );
    assert.deepEqual(report.resolutionErrors, []);
    // Every parsed call resolves to its own symbol, as with an unshared store.
    assert.equal(report.links, 5 * 30);
    assert.equal(report.unresolved, 0);
    assert.equal(report.ambiguous, 5 * 10);
    assert.ok(store.findSymbols().every((symbol) => symbol.name !== "changed"));
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("validating added links decodes only the files that receive them", async () => {
  const { default: toy } = await import("../dist/graph/languages/toy/index.js");
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-validate-"));
  let store;
  try {
    const root = join(scratch, "project");
    await mkdir(root);
    await writeFile(join(root, "a.syn"), "source");
    await writeFile(join(root, "z.toy"), "def z\ncall z\n");
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "validate");
    // From the moment the synthetic resolver returns until the store writes
    // its result, record which stored files are decoded.
    let validating = false;
    const decoded = [];
    const resolveThenValidate = {
      ...synthetic,
      resolve(context) {
        const result = synthetic.resolve({
          ...context,
          symbols: context.symbols.filter((s) => s.module === synthetic.id),
        });
        validating = true;
        return result;
      },
    };
    const replace = store.replaceAnalysis.bind(store);
    store.replaceAnalysis = (...args) => {
      validating = false;
      return replace(...args);
    };
    const parse = JSON.parse;
    JSON.parse = function (...args) {
      const value = parse.apply(this, args);
      if (validating && isFileRecord(value)) decoded.push(value.path);
      return value;
    };
    let report;
    try {
      report = await indexProject(
        root,
        new LanguageRegistry([resolveThenValidate, toy]),
        store,
      );
    } finally {
      JSON.parse = parse;
    }
    assert.deepEqual(report.resolutionErrors, []);
    // The synthetic resolver adds links to a.syn only.
    assert.equal(store.linksForFile("a.syn").length, 30);
    assert.deepEqual(decoded, ["a.syn"]);
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("an added link without a file is a resolution error, not a crash", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-nofile-"));
  let store;
  try {
    const root = join(scratch, "project");
    await mkdir(root);
    await writeFile(join(root, "a.syn"), "source");
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "nofile");
    const malformed = {
      ...synthetic,
      resolve: ({ symbols }) => ({
        resolutions: [],
        links: [
          {
            key: "no-file",
            sourceId: symbols[0].id,
            kind: "calls",
            targetName: "x",
            range: { start: 0, end: 1 },
          },
        ],
      }),
    };
    const report = await indexProject(
      root,
      new LanguageRegistry([malformed]),
      store,
    );
    assert.deepEqual(report.resolutionErrors, [
      {
        module: "synthetic",
        message: "Invalid or duplicate added link origin/key",
      },
    ]);
    // Parsed facts stay; no link is resolved by the rejected result.
    assert.equal(report.symbols, 10);
    assert.equal(report.links, 10);
    assert.equal(report.unresolved, 10);
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

// C-40: the TypeScript module's programs share the parsed library files, and
// each checker records its facts on their symbols, so a cache of those files
// kept the last program and its checker alive after the analysis (2.7 GB on
// microsoft/TypeScript, through every later write and resolution). Counted:
// after the run no compiler source file and no checker type is alive.
test("after a TypeScript analysis no compiler program or checker stays alive", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-memory-"));
  let store;
  try {
    const root = join(scratch, "project");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
    );
    for (let i = 0; i < 6; i++)
      await writeFile(
        join(root, "src", `m${i}.ts`),
        `import { f${(i + 1) % 6} } from "./m${(i + 1) % 6}";\n` +
          `export function f${i}(): number {\n  return [1, 2].map((x) => x + 1).length;\n}\n` +
          `export const v${i} = f${(i + 1) % 6};\n`,
      );
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "memory");
    const report = await indexProject(
      root,
      new LanguageRegistry([typescriptModule]),
      store,
    );
    assert.equal(report.analysisErrors.length, 0);
    assert.ok(report.links > 0, `${report.links} links`);
    const SourceFile = ts.objectAllocator.getSourceFileConstructor();
    const Type = ts.objectAllocator.getTypeConstructor();
    assert.equal(queryObjects(SourceFile, { format: "count" }), 0);
    assert.equal(queryObjects(Type, { format: "count" }), 0);
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

// C-69: the cached library files carry each checker's facts on their
// symbols. Reusing them kept a finished project's whole program alive while
// the next project's program was built; on Effect's installed checkout the
// next program then exhausted the default heap. Counted once, at the first
// checker call of project b: with a type-heavy project a analysed before
// it, no more checker types are alive than with b analysed alone.
test("a finished project's program is not kept alive while the next project is analysed", async () => {
  const Type = ts.objectAllocator.getTypeConstructor();
  const firstInB = async (withA) => {
    const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-memory-"));
    let store;
    try {
      const root = join(scratch, "project");
      // Project a loads library files that project b does not.
      const libs = { a: ["es2022", "dom"], b: ["es5"] };
      for (const name of withA ? ["a", "b"] : ["b"]) {
        await mkdir(join(root, name), { recursive: true });
        await writeFile(
          join(root, name, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: { strict: true, lib: libs[name] },
          }),
        );
      }
      // Project a creates many checker types, several over library symbols.
      if (withA)
        await writeFile(
          join(root, "a", "heavy.ts"),
          Array.from(
            { length: 200 },
            (_, i) =>
              `export const v${i} = { k${i}: [${i}].map((x) => ({ x, y${i}: document.createElement("a").toString() + x })) };\n`,
          ).join(""),
        );
      await writeFile(
        join(root, "b", "light.ts"),
        "export const w = [1].map((x) => x + 1);\n",
      );
      let count;
      const module = typescriptModuleFactory({
        checkerFault(_method, node) {
          if (
            count === undefined &&
            node?.getSourceFile()?.fileName.startsWith("/b/")
          )
            count = queryObjects(Type, { format: "count" });
        },
      });
      store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "memory");
      const report = await indexProject(
        root,
        new LanguageRegistry([module]),
        store,
      );
      assert.equal(report.analysisErrors.length, 0);
      assert.ok(count !== undefined);
      return count;
    } finally {
      store?.close();
      await rm(scratch, { recursive: true, force: true });
    }
  };
  const alone = await firstInB(false);
  const after = await firstInB(true);
  assert.ok(
    after <= alone + 50,
    `checker types alive at b's first call: ${alone} alone, ${after} after a`,
  );
});

// C-64: each program's extraction stored, beside every one of its source
// files (lib files included), a closure made inside the extraction, which
// held the program and its checker. Lib files are shared by every program
// and outlive them, so programs built and replaced during one analysis
// stayed alive (six at once on microsoft/TypeScript). Counted, without
// timing: at the first checker call of each rebuilt program, the checker
// types alive do not grow with the number of programs built before it.
test("a program replaced during an analysis does not stay alive through what is stored beside its files", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-index-memory-"));
  let store;
  try {
    const root = join(scratch, "project");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
    );
    const REBUILDS = 6;
    for (let i = 0; i < REBUILDS; i++)
      await writeFile(
        join(root, "src", `m${i}.ts`),
        `import { f${(i + 1) % REBUILDS} } from "./m${(i + 1) % REBUILDS}";\n` +
          `export function f${i}(): number {\n  return [1, 2].map((x) => x + 1).length;\n}\n` +
          `export const v${i} = f${(i + 1) % REBUILDS};\n`,
      );
    const Type = ts.objectAllocator.getTypeConstructor();
    // The extraction is deeper than the default ten frames below the hook.
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 100;
    let faults = 0;
    const faulted = new Set();
    let measureNext = false;
    const alive = [];
    const files = new Set();
    const module = typescriptModuleFactory({
      checkerFault(method, node) {
        const source = node?.getSourceFile();
        if (source) files.add(source);
        if (measureNext) {
          measureNext = false;
          alive.push(queryObjects(Type, { format: "count" }));
        }
        // One stack overflow during each file's extraction (not the
        // warm-up): the session rebuilds its program and extracts the file
        // again.
        if (
          faults < REBUILDS &&
          method === "getSymbolAtLocation" &&
          /\/src\/m\d\.ts$/.test(source?.fileName ?? "") &&
          !faulted.has(source.fileName) &&
          new Error().stack.includes("extractFile")
        ) {
          faults++;
          faulted.add(source.fileName);
          measureNext = true;
          throw new RangeError("Maximum call stack size exceeded");
        }
      },
    });
    store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "memory");
    let report;
    try {
      report = await indexProject(root, new LanguageRegistry([module]), store);
    } finally {
      Error.stackTraceLimit = limit;
    }
    assert.equal(report.analysisErrors.length, 0);
    assert.equal(faults, REBUILDS);
    assert.equal(alive.length, REBUILDS);
    // Programs built and replaced do not accumulate: after the first
    // rebuilds settle (a caller's frame may still hold the one before), the
    // types alive stay the same however many programs were built. Before
    // C-64 every replaced checker stayed alive (+97 types each here).
    const last = alive.slice(-3);
    assert.deepEqual(
      last,
      last.map(() => last[0]),
      `checker types alive after each rebuild: ${alive.join(", ")}`,
    );
    // What is stored beside a file holds only the fresh names' strings.
    assert.ok(files.size > 0);
    for (const file of files)
      assert.ok(isNameRestorer(storedKeyNames(file)), file.fileName);
  } finally {
    store?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("the stored name restorer copies the fresh names and accepts only strings", () => {
  const names = {
    local: { require: "__pym_r1", module: "__pym_m1", exports: "__pym_e1" },
    uncertain: { require: "__pym_r2", module: "__pym_m2", exports: "__pym_e2" },
  };
  const restore = nameRestorer(names);
  assert.ok(isNameRestorer(restore));
  assert.equal(restore("__pym_r1.x"), "require.x");
  names.local.require = "changed";
  assert.equal(restore("__pym_r1.x"), "require.x");
  assert.throws(
    () =>
      nameRestorer({
        local: { ...names.local, require: {} },
        uncertain: names.uncertain,
      }),
    TypeError,
  );
});

test("the TypeScript differential host releases the base program while reusing its parses", () => {
  class BaseProgram {}
  const model = projectModel(
    [
      { path: "changed.ts", text: "export const changed = 1;" },
      { path: "shared.ts", text: "export const shared = 1;" },
    ],
    [{ path: "tsconfig.json", text: '{"compilerOptions":{"noLib":true}}' }],
  );
  const [group] = model.groups;
  const createProgram = (host) =>
    ts.createProgram({ rootNames: group.roots, options: group.options, host });
  // Leave both parses unbound to isolate the host wrapper from checker
  // state TypeScript can store on shared nodes.
  const createDifferentialHost = () => {
    const base = model.host(group);
    const realpath = base.realpath;
    const program = createProgram(base);
    assert.notEqual(base.realpath, realpath, "TypeScript wrapped the host");
    Object.setPrototypeOf(program, BaseProgram.prototype);
    const variant = model.host(group, {
      sharedSources: model.parsedFiles(base),
      texts: new Map([["changed.ts", "export const changed = 2;"]]),
      failures: new Map(),
    });
    const differential = createProgram(variant);
    assert.ok(program.getSourceFile("/shared.ts"));
    assert.equal(
      differential.getSourceFile("/shared.ts"),
      program.getSourceFile("/shared.ts"),
    );
    assert.equal(
      differential.getSourceFile("/changed.ts")?.text,
      "export const changed = 2;",
    );
    return variant;
  };
  const differentialHost = createDifferentialHost();
  assert.equal(
    queryObjects(BaseProgram, { format: "count" }),
    0,
    "the differential host still retains the base program",
  );
  // Keep the differential host live through the collection.
  assert.equal(differentialHost.realpath("/shared.ts"), "/shared.ts");
});

test("TypeScript indexing releases the base checker before neutral extraction", async () => {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-differential-memory-"));
  const allocator = ts.objectAllocator;
  const getTypeConstructor = allocator.getTypeConstructor;
  class BaseType extends getTypeConstructor() {}
  const start = statistics.neutralPrograms;
  let baseTypes;
  let typesDuringNeutral;
  let store;
  try {
    // Let Node emit queryObjects' experimental warning before any checker
    // exists. Its deferred warning would otherwise retain the calling stack.
    assert.equal(queryObjects(BaseType, { format: "count" }), 0);
    await writeFile(
      join(root, "tsconfig.json"),
      '{"compilerOptions":{"noLib":true},"files":["app.mjs"]}',
    );
    await writeFile(
      join(root, "app.mjs"),
      'export const value = require("absent"); export function own() {} own();',
    );
    // This fixture has no libraries, and its only source is replaced for
    // the neutral pass. Mark only types allocated by the original checker.
    allocator.getTypeConstructor = () =>
      statistics.neutralPrograms === start ? BaseType : getTypeConstructor();
    const module = typescriptModuleFactory({
      checkerFault() {
        if (statistics.neutralPrograms === start) {
          baseTypes ??= queryObjects(BaseType, { format: "count" });
        } else {
          typesDuringNeutral ??= queryObjects(BaseType, { format: "count" });
        }
      },
    });
    store = new SqliteGraphStore(join(root, "graph.sqlite"), "differential");
    const report = await indexProject(
      root,
      new LanguageRegistry([module]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.failed, []);
    assert.equal(statistics.neutralPrograms - start, 1);
    assert.ok(baseTypes > 0, "the base checker supplied marked types");
    assert.equal(
      typesDuringNeutral,
      0,
      "the neutral pass still holds base types",
    );
  } finally {
    allocator.getTypeConstructor = getTypeConstructor;
    store?.close();
    await rm(root, { recursive: true, force: true });
  }
});
