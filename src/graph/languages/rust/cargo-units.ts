// SPDX-License-Identifier: MIT
/**
 * Proof that Cargo completed the build scripts and proc macros a trusted Rust
 * run needs, read from the run's target directory in Cargo's legacy and
 * per-unit layouts. rust-analyzer can exit 0 when either fails, so the route
 * relies on this proof alone.
 */
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

/**
 * One build script or proc macro the run must produce, with the Cargo
 * identity its artifacts must show.
 */
export interface ExpectedUnit {
  kind: "script" | "macro";
  /** The package name: Cargo's per-unit folder, or its legacy `<name>-<hash>` prefix. */
  package: string;
  /** The target's crate name, in its library and fingerprint file names. */
  crate: string;
  /**
   * The target's root source. The unit's dep-info must list it, which
   * binds the unit to this package version and source, not another of
   * the same name.
   */
  src: string;
}

/** The build scripts and proc macros the run must produce. */
export interface ExpectedUnits {
  units: ExpectedUnit[];
  /** Cargo's working folder for local packages, against which their dep-info is relative. */
  root?: string | undefined;
}

/** The run's profile directories: `target/debug`, and `target/<triple>/debug` when a target is set. */
async function profileDirs(target: string): Promise<string[]> {
  const dirs = [join(target, "debug")];
  try {
    for (const entry of await readdir(target, { withFileTypes: true }))
      if (
        entry.isDirectory() &&
        entry.name !== "debug" &&
        existsSync(join(target, entry.name, "debug"))
      )
        dirs.push(join(target, entry.name, "debug"));
  } catch {
    /* no target directory */
  }
  return dirs;
}

/** A Cargo hash: unit folders, file-name suffixes and success fingerprints. */
const CARGO_HASH = /^[0-9a-f]{16}$/;

/**
 * The success fingerprint of a Cargo unit, or undefined when there is no
 * proof that it last finished. Cargo writes the 16-digit hash and then its
 * JSON after a unit succeeds, and empties the hash before rebuilding a stale
 * unit, so a failed rebuild leaves an empty hash beside the old artifacts.
 */
function successFingerprint(path: string) {
  try {
    const hashStat = lstatSync(path, { throwIfNoEntry: false });
    const jsonStat = lstatSync(`${path}.json`, { throwIfNoEntry: false });
    if (!hashStat?.isFile() || hashStat.size !== 16 || !jsonStat?.isFile())
      return undefined;
    const hash = readFileSync(path, "utf8");
    if (!CARGO_HASH.test(hash)) return undefined;
    const json = readFileSync(`${path}.json`, "utf8");
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return undefined;
    return { hash, json };
  } catch {
    return undefined;
  }
}

/**
 * The compiled build scripts a build-script run fingerprint depends on, as
 * their success hashes. Cargo records each dependency's fingerprint as a
 * 64-bit integer whose little-endian bytes are the dependency's hash file.
 */
function scriptBuildHashes(json: string) {
  const hashes = new Set<string>();
  for (const [, value] of json.matchAll(
    /\[\s*\d+\s*,\s*"build_script_build"\s*,\s*(?:true|false)\s*,\s*(\d+)\s*\]/g,
  )) {
    const number = BigInt(value!);
    if (number >= 1n << 64n) continue;
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(number);
    hashes.add(bytes.toString("hex"));
  }
  return hashes;
}

/**
 * The crate root rustc compiled, from its dep-info, or undefined without one.
 * rustc lists the source files in the order it loaded them, so the root
 * comes first; modules, `#[path]` files, `include_str!` inputs (another
 * package's root among them) and generated files follow. Cargo 1.98.1 and
 * 1.100.1 write it so in both layouts, for workspace-relative, path and
 * registry roots and for build scripts.
 */
function depInfoRoot(path: string) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 64 * 1024 * 1024) return undefined;
    const rule = readFileSync(path, "utf8").split("\n", 1)[0] ?? "";
    const separator = rule.indexOf(": ");
    if (separator < 0) return undefined;
    const root = /^(?:\\.|[^ \\])+/.exec(rule.slice(separator + 2))?.[0];
    return root?.replace(/\\(.)/g, "$1");
  } catch {
    return undefined;
  }
}

/** A unit Cargo proved complete, with its package and the root rustc compiled. */
interface ProvenUnit {
  package: string;
  root: string;
}

/** The artifacts Cargo proved complete in the run's profiles, in either layout. */
interface CargoArtifacts {
  /** Every build-script stdout present, proved or not: their declared inputs. */
  outputs: { name: string; output: string }[];
  /** Build scripts that ran to success, with the compiled scripts they ran. */
  runs: { package: string; builds: Set<string> }[];
  /** Build scripts that compiled, by success hash. */
  compiled: (ProvenUnit & { hash: string })[];
  /** Proc-macro libraries that compiled. */
  macros: (ProvenUnit & { crate: string })[];
}

/** A proc-macro library's file name for its crate and Cargo hash. */
function macroLibrary(folder: string, crate: string, hash: string) {
  for (const file of [
    `lib${crate}-${hash}.so`,
    `lib${crate}-${hash}.dylib`,
    `${crate}-${hash}.dll`,
  ])
    if (lstatSync(join(folder, file), { throwIfNoEntry: false })?.isFile())
      return true;
  return false;
}

/**
 * Collect the completed build scripts and proc-macro libraries in the run's
 * Cargo profiles. Cargo's legacy layout keeps `build/<package>-<hash>`,
 * `deps` and `.fingerprint/<package>-<hash>`; its per-unit layout keeps the
 * fingerprint, the script's stdout and the compiler output together under
 * `build/<package>/<hash>`. A unit counts only with its success fingerprint
 * and its own artifacts.
 */
export async function cargoArtifacts(target: string): Promise<CargoArtifacts> {
  const found: CargoArtifacts = {
    outputs: [],
    runs: [],
    compiled: [],
    macros: [],
  };
  const directories = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  const files = (path: string) => {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  };
  const regularFile = (path: string) =>
    lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
  /** One unit's fingerprints, given where its output, dep-info and libraries live. */
  const unit = (
    pkg: string,
    hash: string,
    fingerprints: string,
    output: string,
    scriptDepInfo: string[],
    libraries: string,
  ) => {
    const run = successFingerprint(
      join(fingerprints, "run-build-script-build-script-build"),
    );
    if (run && regularFile(output))
      found.runs.push({ package: pkg, builds: scriptBuildHashes(run.json) });
    const build = successFingerprint(
      join(fingerprints, "build-script-build-script-build"),
    );
    const buildRoot =
      build &&
      scriptDepInfo.map(depInfoRoot).find((root) => root !== undefined);
    if (build && buildRoot)
      found.compiled.push({ package: pkg, hash: build.hash, root: buildRoot });
    for (const file of files(fingerprints)) {
      if (!file.startsWith("lib-") || file.endsWith(".json")) continue;
      const crate = file.slice(4).replace(/-/g, "_");
      if (!macroLibrary(libraries, crate, hash)) continue;
      if (!successFingerprint(join(fingerprints, file))) continue;
      const root = depInfoRoot(join(libraries, `${crate}-${hash}.d`));
      if (root) found.macros.push({ package: pkg, crate, root });
    }
  };
  for (const profile of await profileDirs(target)) {
    const build = join(profile, "build");
    for (const name of await directories(build)) {
      const folder = join(build, name);
      const legacyOutput = join(folder, "output");
      if (regularFile(legacyOutput))
        found.outputs.push({
          name: name.replace(/-[0-9a-f]{16}$/, ""),
          output: legacyOutput,
        });
      for (const hash of await directories(folder)) {
        if (!CARGO_HASH.test(hash)) continue;
        const dir = join(folder, hash);
        const stdout = join(dir, "run", "stdout");
        if (regularFile(stdout)) found.outputs.push({ name, output: stdout });
        const out = join(dir, "out");
        unit(
          name,
          hash,
          join(dir, "fingerprint"),
          stdout,
          [
            join(out, "build_script_build.d"),
            join(out, `build_script_build-${hash}.d`),
          ],
          out,
        );
      }
    }
    const fingerprints = join(profile, ".fingerprint");
    for (const dir of await directories(fingerprints)) {
      const match = /^(.+)-([0-9a-f]{16})$/.exec(dir);
      if (!match) continue;
      const [, pkg, hash] = match as unknown as [string, string, string];
      unit(
        pkg,
        hash,
        join(fingerprints, dir),
        join(build, dir, "output"),
        [join(build, dir, `build_script_build-${hash}.d`)],
        join(profile, "deps"),
      );
    }
  }
  return found;
}

/**
 * Expected build scripts that did not finish and expected proc macros that
 * were not built (rust-analyzer can return 0 when either fails). Each
 * expected unit needs its own proof: a success fingerprint in a unit of its
 * package that compiled the target's root source. Another version, another
 * package with the same crate name, or a unit that only reads the root
 * (`include_str!`) does not stand in for it. A build-script run counts when
 * its fingerprint names a compiled script proved for that root. Missing or
 * unreadable evidence leaves it unfinished.
 */
export async function unfinished(target: string, units: ExpectedUnits) {
  const found = await cargoArtifacts(target);
  const expected = (src: string) => {
    const want = resolve(src);
    let real: string | undefined;
    return (root: string) => {
      // Cargo gives rustc local roots relative to the workspace root.
      const path = isAbsolute(root)
        ? resolve(root)
        : units.root !== undefined
          ? resolve(units.root, root)
          : undefined;
      if (path === undefined) return false;
      if (path === want) return true;
      try {
        real ??= realpathSync(want);
        return realpathSync(path) === real;
      } catch {
        return false;
      }
    };
  };
  const scripts = new Set<string>();
  const macros = new Set<string>();
  for (const unit of units.units) {
    const compiledRoot = expected(unit.src);
    if (unit.kind === "script") {
      const compiled = new Set(
        found.compiled
          .filter((c) => c.package === unit.package && compiledRoot(c.root))
          .map((c) => c.hash),
      );
      const ran = found.runs.some(
        (run) =>
          run.package === unit.package &&
          [...run.builds].some((hash) => compiled.has(hash)),
      );
      if (!ran) scripts.add(`build script of ${unit.package} did not finish`);
    } else if (
      !found.macros.some(
        (m) =>
          m.package === unit.package &&
          m.crate === unit.crate &&
          compiledRoot(m.root),
      )
    )
      macros.add(unit.crate);
  }
  return { scripts: [...scripts].sort(), macros: [...macros].sort() };
}
