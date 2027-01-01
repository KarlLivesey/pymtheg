// SPDX-License-Identifier: MIT
import { identity } from "./identity-values.js";
import { readSourcePolicy, type SourcePolicy } from "./source-policy.js";
export interface Scenario {
  file: string;
  entry: string;
  seed: string;
  maxSteps: number;
  maxSamples: number;
  /** A time budget the user chose; none by default. */
  timeoutMs?: number;
  scope: Record<string, unknown>;
}
/**
 * D22: whether the project's owner trusts the repository. `trusted` lets each
 * language's official tooling run on the project, as building it would run
 * its build scripts and macros; `source-only` runs nothing of the project.
 * The answer is the user's, kept outside every checkout (LocalTrust);
 * nothing committed grants it. No answer is `unanswered` and runs nothing.
 */
export type ProjectTrust = "trusted" | "source-only";
/** The trust that applies: an answer, or none on this machine yet. */
export type TrustState = ProjectTrust | "unanswered";
/** Where a trust answer was given. An agent is told by its kind, for the name
 * is its own to choose. */
export type TrustGivenBy =
  | { kind: "command line" | "Studio" }
  | { kind: "agent"; name: string };
/** An answer to be recorded, with who gives it. */
export interface TrustAnswer {
  trust: ProjectTrust;
  by?: TrustGivenBy;
}
export type TrustAnswered = TrustGivenBy & {
  /** ISO 8601, UTC. */
  at: string;
};
/** This machine's answer for one checkout, and its local tool settings. */
export interface LocalTrust {
  trust: ProjectTrust;
  /** Who gave it and when; an answer from before this was kept has none. */
  answered?: TrustAnswered;
  /** Local-only per-language settings: true, false or an absolute tool path. */
  toolchain?: Record<string, boolean | string>;
  /** C-109: prepared compiler inputs the owner declared for the Rust route. */
  rustInputs?: RustInputs;
}
/**
 * C-109: prepared contents for the Rust route's compiler copy, declared by
 * this machine's owner for one checkout and kept with its trust answer,
 * never in a repository. Each Git link names its exported files and its raw
 * commit object; nested Git links inside it stay empty. `native` names
 * system files the build reads outside Cargo (headers, libraries,
 * pkg-config files) and the pkg-config the route must find on its PATH.
 * Every path is absolute; nothing here is fetched.
 */
export interface RustInputs {
  version: 1;
  gitlinks: {
    path: string;
    files: string;
    commitObject: string;
    nested?: { path: string; commit: string }[];
  }[];
  native?: { paths: string[]; pkgConfig?: string };
}
/** The declared inputs' form (a wrong one is refused, never partly used). */
export function rustInputs(value: unknown): RustInputs {
  const fail = (why: string): never => {
    throw Error(`Rust compiler inputs: ${why}`);
  };
  const absolute = (v: unknown): v is string =>
    typeof v === "string" && v.startsWith("/") && !v.includes("\0");
  const keys = (v: Record<string, unknown>, allowed: string[], at: string) => {
    for (const key of Object.keys(v))
      if (!allowed.includes(key)) fail(`unknown setting ${at}${key}`);
  };
  if (!object(value)) fail("the declaration must be an object");
  const v = value as Record<string, unknown>;
  keys(v, ["version", "gitlinks", "native"], "");
  if (v.version !== 1) fail("version must be 1");
  if (!Array.isArray(v.gitlinks)) fail("gitlinks must be a list");
  const gitlinks = (v.gitlinks as unknown[]).map((entry, i) => {
    if (!object(entry)) fail(`gitlinks[${i}] must be an object`);
    const e = entry as Record<string, unknown>;
    keys(e, ["path", "files", "commitObject", "nested"], `gitlinks[${i}].`);
    if (typeof e.path !== "string" || !e.path)
      fail(`gitlinks[${i}].path must be a checkout-relative path`);
    if (!absolute(e.files) || !absolute(e.commitObject))
      fail(`gitlinks[${i}] needs absolute files and commitObject paths`);
    if (e.nested !== undefined && !Array.isArray(e.nested))
      fail(`gitlinks[${i}].nested must be a list`);
    const nested = ((e.nested as unknown[] | undefined) ?? []).map((n, j) => {
      if (!object(n)) fail(`gitlinks[${i}].nested[${j}] must be an object`);
      const m = n as Record<string, unknown>;
      keys(m, ["path", "commit"], `gitlinks[${i}].nested[${j}].`);
      if (
        typeof m.path !== "string" ||
        !m.path ||
        typeof m.commit !== "string" ||
        !/^[0-9a-f]{40}$/.test(m.commit)
      )
        fail(`gitlinks[${i}].nested[${j}] needs a path and a commit`);
      return { path: m.path as string, commit: m.commit as string };
    });
    return {
      path: e.path as string,
      files: e.files as string,
      commitObject: e.commitObject as string,
      ...(nested.length ? { nested } : {}),
    };
  });
  let native: RustInputs["native"];
  if (v.native !== undefined) {
    if (!object(v.native)) fail("native must be an object");
    const n = v.native as Record<string, unknown>;
    keys(n, ["paths", "pkgConfig"], "native.");
    if (!Array.isArray(n.paths) || !n.paths.every(absolute))
      fail("native.paths must be a list of absolute paths");
    if (n.pkgConfig !== undefined && !absolute(n.pkgConfig))
      fail("native.pkgConfig must be an absolute path");
    native = {
      paths: [...(n.paths as string[])],
      ...(n.pkgConfig === undefined
        ? {}
        : { pkgConfig: n.pkgConfig as string }),
    };
  }
  if (!gitlinks.length && !native) fail("the declaration declares nothing");
  return { version: 1, gitlinks, ...(native ? { native } : {}) };
}
export const projectTrustValues: readonly ProjectTrust[] = [
  "trusted",
  "source-only",
];
/**
 * Code-graph settings. `trust`: the project-wide answer of D22, given at
 * `init`. `toolchain`: per-language overrides (D17), which win over `trust`
 * either way (`go`: true finds `go` on the user's PATH; an absolute path
 * names the trusted `go`; false keeps it off; `rust` likewise names
 * rust-analyzer, C-43). Running a language's toolchain
 * on a project is as trusted as building it. Off when both are absent.
 */
/**
 * A remembered answer to "These packages aren't downloaded. Do you want me
 * to download them?": `yes` runs the project's own command in the project,
 * `temp` downloads from a temporary copy of the manifests into the tool's
 * shared cache, `no` downloads nothing. A committed `yes` runs a program,
 * so it applies only where this machine trusts the checkout (D22).
 */
export type DependencyAnswer = "yes" | "temp" | "no";
export const dependencyAnswers: readonly DependencyAnswer[] = [
  "yes",
  "temp",
  "no",
];
export interface GraphConfig {
  trust?: ProjectTrust;
  /** Remembered download answers, per language. */
  dependencies?: Partial<
    Record<"rust" | "go" | "typescript", DependencyAnswer>
  >;
  toolchain?: { go?: boolean | string; rust?: boolean | string };
  rustManifest?: string;
  /**
   * Rust: a second rust-analyzer pass with every Cargo feature on, for
   * files only a non-default feature compiles (off by default: it costs a
   * second run).
   */
  rustAllFeatures?: boolean;
  /** Paths the graph never reads, in .gitignore syntax, relative to the project root. */
  exclude?: string[];
}
export interface HistoryLimits<Size = number> {
  softBytes?: Size;
  hardBytes?: Size;
}

const historyUnits = new Map([
  ["B", 1],
  ["kB", 1_000],
  ["KB", 1_000],
  ["MB", 1_000_000],
  ["GB", 1_000_000_000],
  ["TB", 1_000_000_000_000],
  ["KiB", 1024],
  ["MiB", 1024 ** 2],
  ["GiB", 1024 ** 3],
  ["TiB", 1024 ** 4],
]);

export function historyLimits(value: unknown): HistoryLimits {
  if (!object(value)) throw Error("history must be an object");
  const limits: HistoryLimits = {};
  for (const [key, size] of Object.entries(value)) {
    if (key !== "softBytes" && key !== "hardBytes")
      throw Error(`Unknown history setting: ${key}`);
    let bytes = size;
    if (typeof size === "string") {
      const match = /^(\d+) *([a-zA-Z]+)$/.exec(size.trim());
      const unit = match && historyUnits.get(match[2]!);
      if (match && unit) bytes = Number(match[1]) * unit;
    }
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0)
      throw Error(
        `history.${key} must be a positive whole byte count or a whole size such as "800 MB" or "1 GiB"`,
      );
    limits[key] = bytes;
  }
  const { softBytes, hardBytes } = limits;
  if (
    softBytes !== undefined &&
    hardBytes !== undefined &&
    softBytes >= hardBytes
  )
    throw Error("history.softBytes must be smaller than history.hardBytes");
  return limits;
}

// Saving an unrelated scenario should keep the user's chosen units.
function historySettings(value: unknown): HistoryLimits<number | string> {
  historyLimits(value);
  return value as HistoryLimits<number | string>;
}

export interface ProjectConfig {
  version: 1;
  defaultFile?: string;
  sources?: SourcePolicy;
  graph?: GraphConfig;
  history?: HistoryLimits<number | string>;
  scenarios: Record<string, Scenario>;
}
export function graphConfig(value: unknown): GraphConfig {
  if (!object(value)) throw Error("graph must be an object");
  for (const key of Object.keys(value))
    if (
      ![
        "toolchain",
        "trust",
        "rustManifest",
        "rustAllFeatures",
        "exclude",
        "dependencies",
      ].includes(key)
    )
      throw Error(`Unknown graph setting: ${key}`);
  const dependencies = value.dependencies;
  if (dependencies !== undefined) {
    if (!object(dependencies))
      throw Error("graph.dependencies must be an object");
    for (const [key, answer] of Object.entries(dependencies)) {
      if (key !== "rust" && key !== "go" && key !== "typescript")
        throw Error(`Unknown graph.dependencies setting: ${key}`);
      if (!dependencyAnswers.includes(answer as DependencyAnswer))
        throw Error(`graph.dependencies.${key} must be "yes", "temp" or "no"`);
    }
  }
  const trust = value.trust;
  if (
    trust !== undefined &&
    !projectTrustValues.includes(trust as ProjectTrust)
  )
    throw Error('graph.trust must be "trusted" or "source-only"');
  const rustManifest = value.rustManifest;
  if (rustManifest !== undefined && typeof rustManifest !== "string")
    throw Error(
      "graph.rustManifest must be a checkout-relative Cargo.toml path",
    );
  const rustAllFeatures = value.rustAllFeatures;
  if (rustAllFeatures !== undefined && typeof rustAllFeatures !== "boolean")
    throw Error("graph.rustAllFeatures must be true or false");
  const exclude = value.exclude;
  if (
    exclude !== undefined &&
    !(
      Array.isArray(exclude) &&
      exclude.every((line) => typeof line === "string")
    )
  )
    throw Error("graph.exclude must be a list of .gitignore-style patterns");
  const answered = {
    ...(trust === undefined ? {} : { trust: trust as ProjectTrust }),
    ...(dependencies === undefined
      ? {}
      : {
          dependencies: dependencies as NonNullable<
            GraphConfig["dependencies"]
          >,
        }),
    ...(rustManifest === undefined ? {} : { rustManifest }),
    ...(rustAllFeatures === undefined ? {} : { rustAllFeatures }),
    ...(exclude === undefined ? {} : { exclude }),
  };
  if (value.toolchain === undefined) return answered;
  const toolchain = value.toolchain;
  if (!object(toolchain)) throw Error("graph.toolchain must be an object");
  for (const key of Object.keys(toolchain))
    if (key !== "go" && key !== "rust")
      throw Error(`Unknown graph.toolchain setting: ${key}`);
  const routes: { go?: boolean | string; rust?: boolean | string } = {};
  for (const [key, tool] of [
    ["go", "go"],
    ["rust", "rust-analyzer"],
  ] as const) {
    const setting = toolchain[key];
    if (setting === undefined) continue;
    if (
      typeof setting !== "boolean" &&
      !(typeof setting === "string" && setting.startsWith("/"))
    )
      throw Error(
        `graph.toolchain.${key} must be true, false or an absolute path to ${tool}`,
      );
    routes[key] = setting;
  }
  return { ...answered, toolchain: routes };
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown, min: number, max: number): v is number =>
  Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
export function scenario(value: unknown): Scenario {
  if (!object(value)) throw Error("Scenario must be an object");
  const allowed = [
    "file",
    "entry",
    "seed",
    "maxSteps",
    "maxSamples",
    "timeoutMs",
    "scope",
  ];
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw Error(`Unknown scenario setting: ${key}`);
  if (
    typeof value.file !== "string" ||
    !value.file.endsWith(identity.extension) ||
    typeof value.entry !== "string" ||
    !value.entry
  )
    throw Error(`Scenario requires a ${identity.extension} file and entry`);
  const result = {
    seed: "42",
    maxSteps: 12,
    maxSamples: 1000,
    scope: {},
    ...value,
  };
  if (
    typeof result.seed !== "string" ||
    !/^0*\d{1,19}$/.test(result.seed) ||
    BigInt(result.seed) > 9223372036854775807n
  )
    throw Error("Seed must be a nonnegative signed 64-bit integer string");
  if (!integer(result.maxSteps, 1, 10000))
    throw Error("Maximum steps must be a whole number from 1 to 10000.");
  if (!integer(result.maxSamples, 1, 100000))
    throw Error("Sampled traces must be a whole number from 1 to 100000.");
  if ("timeoutMs" in result && !integer(result.timeoutMs, 1, 120000))
    throw Error("Time budget must be a whole number from 1 to 120000 ms.");
  if (!object(result.scope)) throw Error("Scope must be an object");
  return result as unknown as Scenario;
}
export function projectConfig(value: unknown): ProjectConfig {
  if (!object(value) || value.version !== 1 || !object(value.scenarios))
    throw Error("Project configuration requires version: 1 and scenarios: {}");
  for (const key of Object.keys(value))
    if (
      ![
        "version",
        "defaultFile",
        "scenarios",
        "sources",
        "graph",
        "history",
      ].includes(key)
    )
      throw Error(`Unknown project setting: ${key}`);
  if (value.defaultFile !== undefined && typeof value.defaultFile !== "string")
    throw Error("defaultFile must be a path");
  const scenarios: Record<string, Scenario> = Object.create(null) as Record<
    string,
    Scenario
  >;
  for (const [name, data] of Object.entries(value.scenarios))
    scenarios[name] = scenario(data);
  return {
    version: 1,
    ...(typeof value.defaultFile === "string"
      ? { defaultFile: value.defaultFile }
      : {}),
    scenarios,
    ...(value.sources === undefined
      ? {}
      : { sources: readSourcePolicy(value.sources) }),
    ...(value.history === undefined
      ? {}
      : { history: historySettings(value.history) }),
    ...(value.graph === undefined ? {} : { graph: graphConfig(value.graph) }),
  };
}
export function machineScope(
  scope: unknown,
  bounds: Record<string, string>,
): string[] {
  if (scope === undefined || (object(scope) && Object.keys(scope).length === 0))
    return [];
  if (
    !object(scope) ||
    !object(scope.domains) ||
    !Array.isArray(scope.assumptions) ||
    !scope.assumptions.every((a): a is string => typeof a === "string")
  )
    throw Error(
      'Scope requires {domains: {state: "min..max" or "Bool"}, assumptions: string[]}',
    );
  for (const key of Object.keys(scope))
    if (!["domains", "assumptions"].includes(key))
      throw Error("Unknown machine scope setting " + key);
  const domains = scope.domains;
  if (
    Object.keys(domains).length !== Object.keys(bounds).length ||
    !Object.entries(bounds).every(([k, v]) => domains[k] === v)
  )
    throw Error(
      "Scope domains must exactly match source domains; narrowing is never implicit",
    );
  return scope.assumptions;
}
/** Languages with a toolchain route. */
export const toolchainRoutes = ["go", "rust"] as const;

/**
 * The trust that applies to a checkout (D22): a committed
 * `graph.trust: "source-only"` binds (the repository's author may forbid
 * build tools); otherwise this machine's answer, or `unanswered`.
 */
export function trustState(
  config: ProjectConfig,
  local: LocalTrust | undefined,
): TrustState {
  if (config.graph?.trust === "source-only") return "source-only";
  return local?.trust ?? "unanswered";
}

/**
 * The toolchain routes that may run, as IndexOptions.toolchains (empty when
 * off). The single place that decides it. Only this machine's trusted
 * answer turns routes on (D22); nothing committed can. A committed
 * per-language setting may only turn a route off (`false`): a committed
 * `true` adds nothing and a committed tool path is never used, since a path
 * into the repository would run its code. A tool path comes from the local
 * answer only; a local `false` turns a route off too.
 */
export function graphToolchains(
  config: ProjectConfig,
  local: LocalTrust | undefined,
): Record<string, boolean | string> {
  if (trustState(config, local) !== "trusted") return {};
  const routes: Record<string, boolean | string> = {};
  for (const key of toolchainRoutes) {
    if (config.graph?.toolchain?.[key] === false) continue;
    const own = local?.toolchain?.[key];
    if (own === false) continue;
    routes[key] = typeof own === "string" ? own : true;
  }
  return routes;
}

/**
 * C-109: the declared Rust compiler inputs that apply, or none. Only this
 * machine's own entry for a trusted checkout supplies them, and only while
 * the Rust route is on; nothing committed can (graphConfig has no such
 * setting).
 */
export function localRustInputs(
  config: ProjectConfig,
  local: LocalTrust | undefined,
): RustInputs | undefined {
  if (graphToolchains(config, local).rust === undefined) return undefined;
  return local?.rustInputs;
}

/** Committed tool paths, which graphToolchains never uses (reported as a warning). */
export function committedToolPaths(config: ProjectConfig): string[] {
  return toolchainRoutes.filter(
    (key) => typeof config.graph?.toolchain?.[key] === "string",
  );
}
