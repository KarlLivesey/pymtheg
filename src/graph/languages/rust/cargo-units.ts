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
function scriptBuildHashes(json: string, crate: string) {
  const hashes = new Set<string>();
  for (const [, dependency, value] of json.matchAll(
    /\[\s*\d+\s*,\s*"([^"\\]+)"\s*,\s*(?:true|false)\s*,\s*(\d+)\s*\]/g,
  )) {
    if (dependency !== crate) continue;
    const number = BigInt(value!);
    if (number >= 1n << 64n) continue;
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(number);
    hashes.add(bytes.toString("hex"));
  }
  return hashes;
}

/**
 * The files rustc read for a unit, from its dep-info, or undefined without
 * one. rustc writes them in the order its source map loaded them: the crate
 * root comes first; modules, `#[path]` files, `include_str!` inputs (another
 * package's root among them) and generated files follow. Read as Cargo's
 * own parser reads it: the first rule line (`: `) that is not an `env-dep`
 * comment, split on whitespace, where a token ending in `\` joins the next
 * with a space. rustc escapes only spaces, so other backslashes are part of
 * the path.
 */
export function depInfoFiles(path: string): string[] | undefined {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 64 * 1024 * 1024) return undefined;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.startsWith("# env-dep:")) continue;
      const separator = line.indexOf(": ");
      if (separator < 0) continue;
      const files: string[] = [];
      let open = "";
      for (const part of line.slice(separator + 2).split(/\s+/)) {
        if (part.endsWith("\\")) open += `${part.slice(0, -1)} `;
        else if (part || open) {
          files.push(open + part);
          open = "";
        }
      }
      return open ? undefined : files;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
const depInfoRoot = (path: string) => depInfoFiles(path)?.[0];

/** A unit Cargo proved complete, with its package and the root rustc compiled. */
interface ProvenUnit {
  package: string;
  root: string;
  crate: string;
}

/** The artifacts Cargo proved complete in the run's profiles, in either layout. */
interface CargoArtifacts {
  /** Every build-script stdout present, proved or not: their declared inputs. */
  outputs: { name: string; output: string }[];
  /** Build scripts that ran to success, with the compiled scripts they ran. */
  runs: { package: string; crate: string; builds: Set<string> }[];
  /** Build scripts that compiled, by success hash. */
  compiled: (ProvenUnit & { hash: string })[];
  /** Proc-macro libraries that compiled. */
  macros: ProvenUnit[];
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
    scriptOutput: { dir: string; unhashed?: true },
    libraries: string,
  ) => {
    const compiledPrefix = "build-script-";
    const runPrefix = "run-build-script-";
    for (const file of files(fingerprints)) {
      if (file.endsWith(".json")) continue;
      if (file.startsWith(runPrefix)) {
        const run = successFingerprint(join(fingerprints, file));
        if (run && regularFile(output)) {
          const crate = file.slice(runPrefix.length).replace(/-/g, "_");
          found.runs.push({
            package: pkg,
            crate,
            builds: scriptBuildHashes(run.json, crate),
          });
        }
        continue;
      }
      if (file.startsWith(compiledPrefix)) {
        const build = successFingerprint(join(fingerprints, file));
        if (!build) continue;
        const crate = file.slice(compiledPrefix.length).replace(/-/g, "_");
        const root =
          (scriptOutput.unhashed
            ? depInfoRoot(join(scriptOutput.dir, `${crate}.d`))
            : undefined) ??
          depInfoRoot(join(scriptOutput.dir, `${crate}-${hash}.d`));
        if (root)
          found.compiled.push({ package: pkg, crate, hash: build.hash, root });
        continue;
      }
      if (!file.startsWith("lib-")) continue;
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
          { dir: out, unhashed: true },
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
        { dir: join(build, dir) },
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
 * its fingerprint names a compiled script proved for that root.
 *
 * One unit proves at most one expected identity. When versions of a package
 * share a root, by path or through a symlink, a unit matching more than one
 * of them proves none, so the route stays partial. Missing or unreadable
 * evidence leaves a unit unfinished.
 */
export async function unfinished(target: string, units: ExpectedUnits) {
  const found = await cargoArtifacts(target);
  const compiledRoot = (src: string) => {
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
  const expected = units.units.map((unit) => ({
    unit,
    compiled: compiledRoot(unit.src),
  }));
  /** The one expected unit of `kind` a proven unit stands for, if exactly one. */
  const owner = (kind: ExpectedUnit["kind"], proven: ProvenUnit) => {
    const matches = expected.filter(
      ({ unit, compiled }) =>
        unit.kind === kind &&
        unit.package === proven.package &&
        unit.crate === proven.crate &&
        compiled(proven.root),
    );
    return matches.length === 1 ? matches[0]!.unit : undefined;
  };
  const proved = new Set<ExpectedUnit>();
  for (const macro of found.macros) {
    const unit = owner("macro", macro);
    if (unit) proved.add(unit);
  }
  const scriptOf = new Map<string, ExpectedUnit | null>();
  for (const compiled of found.compiled) {
    const unit = owner("script", compiled) ?? null;
    const seen = scriptOf.get(compiled.hash);
    scriptOf.set(
      compiled.hash,
      seen === undefined || seen === unit ? unit : null,
    );
  }
  for (const run of found.runs) {
    const reached = new Set(
      [...run.builds]
        .map((hash) => scriptOf.get(hash))
        .filter(
          (unit): unit is ExpectedUnit =>
            unit != null &&
            unit.package === run.package &&
            unit.crate === run.crate,
        ),
    );
    if (reached.size === 1) proved.add([...reached][0]!);
  }
  const scripts = new Set<string>();
  const macros = new Set<string>();
  for (const unit of units.units) {
    if (proved.has(unit)) continue;
    if (unit.kind === "script") scripts.add(unit.package);
    else macros.add(unit.crate);
  }
  /** The packages whose build script did not finish, by name. */
  return { scripts: [...scripts].sort(), macros: [...macros].sort() };
}
