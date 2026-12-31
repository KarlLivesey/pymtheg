// SPDX-License-Identifier: MIT
import { sqlitePrimaryCode } from "../storage/sqlite-errors.js";
import { printLegacyNotice } from "../storage/legacy.js";
import {
  findProjectRoot,
  layout,
  openDatabase,
  storagePath,
} from "../storage/local.js";
import { errorMessage } from "../shared/error-message.js";
import { designLeftOut } from "../architecture/left-out.js";
import type { LeftOut } from "../shared/left-out.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  type ArchitectureStore,
} from "../architecture/store.js";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { identity } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { rustRouteCheck } from "./doctor-rust-route.js";
import { checkDesignText } from "../architecture/design-refuse.js";
import { privateDesignCheck } from "./doctor-private-design.js";
import { analyseFile } from "../analysis/index.js";
import { runBackend, type BackendOptions } from "../backends/adapter.js";
import { discoverLanguages, type LanguageRegistry } from "../graph/registry.js";
import { indexProject } from "../graph/indexer.js";
import { openSqliteGraphStore } from "../graph/store.js";
import { graphDamageError } from "../graph/store-errors.js";
import { readGraphProject } from "../graph/numbered/store.js";
import * as graphStore from "../graph/store.js";
export type Check = {
  name: string;
  status: "ready" | "missing" | "incompatible" | "failed";
  detail: string;
};
/**
 * The supported Node releases, as package.json `engines` states them: 24.15
 * or later in 24, 25.7 or later in 25, and every later major. Earlier 24 and
 * 25 releases print an ExperimentalWarning when node:sqlite loads.
 */
const SUPPORTED_NODE = "24.15+, 25.7+ or 26+";
export function nodeCheck(version: string = process.version): Check {
  const [, major, minor] = (/^v?(\d+)\.(\d+)\./.exec(version) ?? []).map(
    Number,
  );
  const supported =
    major !== undefined &&
    minor !== undefined &&
    ((major === 24 && minor >= 15) ||
      (major === 25 && minor >= 7) ||
      major >= 26);
  return supported
    ? {
        name: "Node",
        status: "ready",
        detail: `${version} (supported: ${SUPPORTED_NODE})`,
      }
    : {
        name: "Node",
        status: "incompatible",
        detail: `${version} is not supported: Pymtheg needs Node ${SUPPORTED_NODE}`,
      };
}
/** A machine with one failing and one holding invariant; never written to disk. */
const probe = `machine DoctorProbe {
  state n: Nat in 0..2 = 0;
  event advance when n < 2 { n = n + 1; }
  invariant small = n < 2;
  invariant bounded = n <= 2;
}
`;
/** Runs the real built-in engines (lowering and search workers) on the probe. */
async function engines(signal: AbortSignal): Promise<Check[]> {
  const file = join(tmpdir(), `pymtheg-doctor-probe${identity.extension}`);
  let ir;
  try {
    ir = analyseFile(file, () => {}, { buffers: { [file]: probe } }).ir;
  } catch (e) {
    const detail = "Probe analysis failed: " + String(e);
    return [
      { name: "Verifier", status: "failed", detail },
      { name: "Simulator", status: "failed", detail },
    ];
  }
  const options: BackendOptions = {
    entry: "DoctorProbe",
    seed: "42",
    maxSteps: 6,
    maxSamples: 20,
    scopeFile: null,
  };
  const run = async (
    name: string,
    method: "exhaustive" | "sample",
  ): Promise<Check> => {
    try {
      const records = await runBackend(ir, { ...options, method }, signal);
      const outcome = (property: string) =>
        records.find((r) => r.propertyId.endsWith("/invariant/" + property))
          ?.outcome;
      const expected =
        outcome("small") === "counterexample" &&
        (method === "sample" || outcome("bounded") === "no_counterexample");
      return expected
        ? {
            name,
            status: "ready",
            detail:
              method === "sample"
                ? "Built-in seeded sampler found the probe's known counterexample"
                : "Built-in breadth-first search gave the probe's known verdicts",
          }
        : records.some((r) => r.completion === "failed")
          ? {
              name,
              status: "failed",
              detail:
                "The built-in engine worker failed: " +
                [
                  ...new Set(
                    records
                      .filter((r) => r.completion === "failed")
                      .flatMap((r) => r.diagnostics.map((d) => d.message)),
                  ),
                ].join("; "),
            }
          : {
              name,
              status: "failed",
              detail:
                "Probe verdicts were wrong: " +
                records
                  .map((r) => `${r.propertyId}=${r.outcome}/${r.completion}`)
                  .join(", "),
            };
    } catch (e) {
      return { name, status: "failed", detail: String(e) };
    }
  };
  return [
    await run("Verifier", "exhaustive"),
    await run("Simulator", "sample"),
  ];
}
function storage(): Check {
  try {
    const db = openDatabase(":memory:");
    try {
      db.exec("CREATE TABLE probe (x INTEGER); INSERT INTO probe VALUES (1);");
      const row = db.prepare("SELECT x FROM probe").get() as { x: number };
      if (row.x !== 1) throw Error("SQLite round trip returned wrong value");
    } finally {
      db.close();
    }
    return {
      name: "Storage",
      status: "ready",
      detail: "Built-in node:sqlite available",
    };
  } catch (e) {
    return { name: "Storage", status: "missing", detail: String(e) };
  }
}
// Diagnostics must return even if another process keeps an exclusive lock.
const lockWaitMs = 1000;

function busyDetail(error: unknown, path: string) {
  const code = sqlitePrimaryCode(error);
  // SQLITE_BUSY or SQLITE_LOCKED
  if (code === 5 || code === 6)
    return `${path} is busy (${errorMessage(error)}). Wait for the other operation to finish, then run pymtheg doctor again.`;
}

/**
 * The project's planning store: it opens with this Pymtheg (a supported
 * storage version, readable project files) and SQLite finds no damage.
 * Absent before the first planning write.
 */
async function planningStore(
  root: string,
): Promise<{ project: Check; privateDesign?: Check | undefined } | undefined> {
  if (!existsSync(storagePath(root, "planning"))) return undefined;
  const name = "Project store";
  let store: ArchitectureStore | undefined;
  try {
    store = await openArchitectureStore(root, {
      readOnly: true,
      readLockWaitMs: lockWaitMs,
    });
    // Keep the same read lock through the source registry check. Closing
    // the store releases it, including on a failed check.
    store.db.exec("BEGIN");
    const problems = store.db
      .prepare("PRAGMA quick_check")
      .all()
      .map((row) => String(Object.values(row)[0]))
      .filter((result) => result !== "ok");
    if (problems.length)
      return {
        project: {
          name,
          status: "failed",
          detail: `SQLite reports damage in ${storagePath(root, "planning")}: ${problems.slice(0, 3).join("; ")}. Restore it from a backup or a history archive.`,
        },
      };
    return {
      project: {
        name,
        status: "ready",
        detail: `Planning store readable (storage version ${store.storageVersion})`,
      },
      privateDesign: privateDesignCheck(root, store),
    };
  } catch (error) {
    return {
      project: {
        name,
        status: "failed",
        detail:
          busyDetail(error, layout.planning) ??
          `${storagePath(root, "planning")} cannot be read: ${errorMessage(error)}`,
      },
    };
  } finally {
    if (store) closeArchitectureStore(store);
  }
}
/** Check the same metadata a graph reader needs, without scanning the index. */
function projectGraph(root: string): Check | undefined {
  const name = "Project code graph";
  try {
    const path = storagePath(root, "graph");
    if (!existsSync(path)) return undefined;
    const db = openDatabase(path, { readOnly: true, timeout: lockWaitMs });
    try {
      readGraphProject(db);
      return { name, status: "ready", detail: "Graph metadata readable" };
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof graphStore.GraphIndexUnborn) return undefined;
    return {
      name,
      status: "failed",
      detail:
        busyDetail(error, layout.graph) ??
        graphDamageError(error, layout.graph)?.message ??
        `${layout.graph} cannot be read: ${errorMessage(error)}`,
    };
  }
}
/**
 * The project's design folder: readable, and loadable as a command loads
 * it (no merge conflicts, a consistent plan, whole records). Absent while
 * the folder holds no design.
 */
function designFolder(root: string): Check | undefined {
  const name = "Project design";
  try {
    const files = checkDesignText(root);
    if (!files) return undefined;
    const leftOut = designLeftOut(root);
    return {
      name,
      status: "ready",
      detail: `.pymtheg/design loads (${files} file${files === 1 ? "" : "s"})${leftOut ? leftOutLine(leftOut) : ""}`,
    };
  } catch (error) {
    return {
      name,
      status: "failed",
      detail: `.pymtheg/design cannot be loaded: ${errorMessage(error)}`,
    };
  }
}
const leftOutLine = ({ all, parts }: LeftOut) =>
  `. Git's ignore rules leave out ${
    all === undefined
      ? `a part of it: ${parts.join(", ")}. Others do not get all of the design`
      : `${all}, so it stays on this machine`
  }: remove that from the rules to share it`;
/** One small source per production language module; each must index clean. */
const graphProbes: Record<
  string,
  { label: string; file: string; text: string }
> = {
  go: {
    label: "Go",
    file: "probe.go",
    text: "package probe\nfunc Probe() {}\n",
  },
  rust: { label: "Rust", file: "probe.rs", text: "pub fn probe() {}\n" },
  typescript: {
    label: "TypeScript",
    file: "probe.ts",
    text: "export function probe() {}\n",
  },
};
/**
 * Indexes one probe file for each language through the production language
 * registry, indexer and graph store, so each module loads exactly the files
 * the code graph uses; nothing here names one of them. Each in a project of
 * its own: a damaged file of one language ends its run, not the others'.
 */
async function codeGraph(): Promise<Check[]> {
  let registry;
  try {
    registry = await discoverLanguages();
  } catch (e) {
    return [
      {
        name: "Code graph",
        status: "failed",
        detail: "Language modules unavailable: " + String(e),
      },
    ];
  }
  const checks: Check[] = [];
  for (const { id } of registry.modules)
    checks.push({
      name: `${graphProbes[id]?.label ?? id} code graph`,
      ...(await probeGraph(id, registry)),
    });
  return checks;
}

async function probeGraph(
  id: string,
  registry: LanguageRegistry,
): Promise<Pick<Check, "status" | "detail">> {
  const source = graphProbes[id];
  if (!source)
    return {
      status: "failed",
      detail: "doctor has no probe for this language module",
    };
  const path = source.file;
  const root = await mkdtemp(join(tmpdir(), "pymtheg-doctor-graph-"));
  const store = openSqliteGraphStore(":memory:", "doctor-probe");
  try {
    await writeFile(join(root, path), source.text);
    const report = await indexProject(
      root,
      registry,
      graphStore.graphStorage(store),
    );
    const failed = graphStore.failedFiles(store)?.find((f) => f.path === path);
    const file = graphStore.getFile(store, path);
    const count = graphStore
      .findSymbols(store)
      .filter((s) => s.file === path).length;
    const problem =
      failed?.reason ??
      report.errors.find((e) => e.path === path)?.message ??
      report.analysisErrors.find((e) => e.module === id)?.message ??
      (!file
        ? "probe file was not indexed"
        : file.module !== id
          ? `probe file was claimed by ${file.module}`
          : file.result.status !== "clean"
            ? `probe parsed ${file.result.status}: ${file.result.diagnostics[0]?.message ?? ""}`
            : count === 0
              ? "probe produced no symbols"
              : null);
    return problem
      ? { status: "failed", detail: problem }
      : {
          status: "ready",
          detail: `Indexed a one-line ${path} (${count} symbol${count === 1 ? "" : "s"})`,
        };
  } catch (e) {
    return { status: "failed", detail: "Indexing failed: " + errorMessage(e) };
  } finally {
    graphStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
}
/**
 * Optional: whether the Cargo dependencies the project names have their
 * source in Cargo's cache, which the Rust graph reads. Missing packages are
 * fetched as an index run fetches them; a failed fetch is reported.
 */
/** The remembered answers to "Do you want me to download them?". */
async function dependencyDownloads(): Promise<Check> {
  const { loadConfig } = await import("./config.js");
  const how =
    'Change it in .pymtheg/settings.json, graph.dependencies: {"rust" | "go" | "typescript": "yes" | "temp" | "no"}; remove an entry to be asked again.';
  try {
    const { config } = await loadConfig(findProjectRoot(process.cwd()));
    const kept = Object.entries(config.graph?.dependencies ?? {});
    return {
      name: "Dependency downloads",
      status: "ready",
      detail: kept.length
        ? `Always: ${kept.map(([language, answer]) => `${language} ${answer}`).join(", ")}. ${how}`
        : `Asked when packages aren't downloaded (graph index or init on a terminal); otherwise the temp copy where there is one. ${how}`,
    };
  } catch (error) {
    return {
      name: "Dependency downloads",
      status: "failed",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
async function rustDependencySource(): Promise<Check | undefined> {
  const { checkDependencySources } = await import(
    "../graph/languages/rust/dependency-check.js"
  );
  const { walkedFiles } = await import("./dependencies.js");
  const root = findProjectRoot(process.cwd());
  const { checkoutOf } = await import("../graph/commands-settings.js");
  const result = await checkDependencySources(
    await checkoutOf(root),
    await walkedFiles(root),
  );
  return result && { name: "Rust dependency source", ...result };
}
export async function doctor(
  signal: AbortSignal,
  options: { nodeVersion?: string } = {},
) {
  const root = findProjectRoot(process.cwd());
  printLegacyNotice(root);
  const checks: Check[] = [nodeCheck(options.nodeVersion)];
  // Both probes use their own fixtures. Keep their results in report order.
  const [engineChecks, languageChecks] = await Promise.all([
    engines(signal),
    codeGraph(),
  ]);
  checks.push(...engineChecks);
  checks.push(storage());
  const planning = await planningStore(root);
  if (planning) checks.push(planning.project);
  const graph = projectGraph(root);
  if (graph) checks.push(graph);
  const design = designFolder(root);
  if (design) checks.push(design);
  if (planning?.privateDesign) checks.push(planning.privateDesign);
  checks.push(...languageChecks);
  const dependencySource = await rustDependencySource();
  if (dependencySource) checks.push(dependencySource);
  const route = await rustRouteCheck(root, signal);
  if (route) checks.push(route);
  checks.push(await dependencyDownloads());
  try {
    await stat(
      fileURLToPath(new URL("../../dist-web/index.html", import.meta.url)),
    );
    checks.push({
      name: "Studio",
      status: "ready",
      detail: "Built GUI available",
    });
  } catch {
    // A source checkout has src/ and tsconfig.json beside dist/; an installed
    // package does not (package.json `files` ships neither).
    const checkout = ["../../tsconfig.json", "../../src/cli/main.ts"].every(
      (path) => existsSync(fileURLToPath(new URL(path, import.meta.url))),
    );
    checks.push({
      name: "Studio",
      status: "missing",
      detail: checkout
        ? "The Studio build (dist-web) is missing: run npm run build in this source checkout"
        : "The Studio build (dist-web) is missing from the installed package: reinstall Pymtheg",
    });
  }
  return {
    schema: "pymtheg.doctor/v1",
    version: packageVersion,
    /**
     * Every required check ready; the CLI exits 3 otherwise. The Studio build is
     * reported but optional: check, verify, simulate, MCP and the graph work
     * without it, and a source checkout has it only after `npm run build`.
     * Missing Rust dependency source only withholds links into it; without
     * the Rust toolchain route, Rust links are source-only.
     */
    ready: checks.every(
      (c) =>
        c.status === "ready" ||
        c.name === "Studio" ||
        c.name === "Rust dependency source" ||
        c.name === "Rust toolchain route",
    ),
    checks,
  };
}
