// SPDX-License-Identifier: MIT
/**
 * Which written names an attribute macro's expansion keeps, for the answers
 * inside items under one. rust-analyzer answers a written name even when the
 * expansion drops it (it then reads the name in the surrounding module), and
 * for a name the expansion holds twice it gives the first place's answer. So
 * an answer there stands only where the recorded expansion gave that very
 * token back once (macro-recorder.ts).
 *
 * `rust-analyzer scip` always starts the proc-macro server of its sysroot.
 * The run's sysroot is therefore a folder of links to the toolchain's own,
 * with the recorder in the server's place.
 */
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIRST_ROOT,
  MACRO_PROTOCOL,
  RECORDING_LIMITS,
  type ExpansionRecord,
  type WrittenName,
} from "./macro-recorder.js";

/** One written attribute whose macro ran: byte offsets in its file. */
export interface KeptNames {
  attribute: number;
  /** Starts of the names every expansion gave back once, in order. */
  kept: number[];
}
/** A macro that gave no expansion, and a byte of its input when placed. */
export interface FailedMacro {
  what: string;
  path?: string;
  at?: number;
}
export interface Expansions {
  files: Record<string, KeptNames[]>;
  /** Why no expansion could be read. */
  unavailable?: string;
  /** The project's macros that gave no expansion, with the server's answer. */
  failed?: FailedMacro[];
  /** The proc-macro server ran under the recorder. */
  recorded?: true;
}

const SERVER = "rust-analyzer-proc-macro-srv";
const RECORDER = fileURLToPath(new URL("./macro-recorder.js", import.meta.url));
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The run's sysroot with the recorder in it, or why there is none. */
export async function recordingSysroot(
  run: string,
  sysroot: string,
  project: string,
): Promise<{ sysroot: string; log: string } | { unavailable: string }> {
  if (process.platform === "win32")
    return { unavailable: "macro expansions are not recorded on Windows" };
  const folder = ["libexec", "lib"].find((name) =>
    existsSync(join(sysroot, name, SERVER)),
  );
  if (!folder) return { unavailable: `the toolchain has no ${SERVER}` };
  const own = join(run, "sysroot");
  const log = join(run, "expansions.jsonl");
  await rm(own, { recursive: true, force: true });
  await rm(log, { force: true });
  await mkdir(join(own, folder), { recursive: true });
  for (const [from, except] of [
    ["", folder],
    [folder, SERVER],
  ] as const)
    for (const name of await readdir(join(sysroot, from)))
      if (name !== except)
        await symlink(join(sysroot, from, name), join(own, from, name));
  const command = [
    process.execPath,
    RECORDER,
    join(sysroot, folder, SERVER),
    log,
    project,
  ];
  const script = join(own, folder, SERVER);
  // Its stderr is not rust-analyzer's: Node can make a shared pipe
  // non-blocking, and rust-analyzer panics when it then finds it full.
  await writeFile(
    script,
    `#!/bin/sh\nexec ${command.map(quoted).join(" ")} "$@" 2>/dev/null\n`,
  );
  await chmod(script, 0o700);
  return { sysroot: own, log };
}

type Run = Extract<ExpansionRecord, { kept: WrittenName[] }>;
type Names = Map<number, string>;
const latin = (text: string) => Buffer.from(text).toString("latin1");

/** Where a group of names is written in a text: every place its anchor fits. */
function anchors(text: string, group: Names): number[] {
  const [first, ...rest] = [...group].sort((a, b) => b[1].length - a[1].length);
  const [start, word] = first!;
  const found: number[] = [];
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const anchor = at - start;
    if (
      anchor >= 0 &&
      rest.every(([from, name]) => text.startsWith(name, anchor + from))
    )
      found.push(anchor);
  }
  return found;
}

/**
 * Where recorded names are written. A span names its file and anchor item by
 * numbers of that run, so they are found by what is written there: a file
 * is the only one of its package that holds every name recorded for it, and
 * an anchor the only offset at which its names stand in that file. Anything
 * that fits twice stays unplaced, and proves nothing.
 */
function placeNames(
  records: readonly { dir: string; names: readonly WrittenName[] }[],
  project: string,
  sources: readonly { path: string; text: string }[],
) {
  const files = new Map<
    number,
    { dirs: Set<string>; groups: Map<number, Names> }
  >();
  for (const { dir, names } of records)
    for (const [file, anchor, start, text] of names) {
      let entry = files.get(file);
      if (!entry)
        files.set(file, (entry = { dirs: new Set(), groups: new Map() }));
      entry.dirs.add(dir);
      let group = entry.groups.get(anchor);
      if (!group) entry.groups.set(anchor, (group = new Map<number, string>()));
      group.set(start, latin(text));
    }
  // One pass over the sources finds the files that hold each file's
  // longest recorded name; only those are compared in full.
  const probes = new Map<string, string[]>();
  const probeOf = new Map<number, string>();
  for (const [file, { groups }] of files) {
    let longest = "";
    for (const group of groups.values())
      for (const name of group.values())
        if (name.length > longest.length && /^\w+$/.test(name)) longest = name;
    probes.set(longest, []);
    probeOf.set(file, longest);
  }
  const texts = new Map(sources.map(({ path, text }) => [path, text]));
  for (const { path, text } of files.size ? sources : [])
    for (const word of new Set(text.match(/\w+/g)))
      probes.get(word)?.push(path);
  const placed = new Map<number, { path: string; at: Map<number, number> }>();
  for (const [file, { dirs, groups }] of files) {
    const folders = [...dirs].map((dir) =>
      relative(project, dir).split(sep).join("/"),
    );
    const fits = probes.get(probeOf.get(file)!)!.flatMap((path) => {
      if (!folders.some((dir) => !dir || path.startsWith(`${dir}/`))) return [];
      const text = latin(texts.get(path)!);
      const at = new Map<number, number>();
      for (const [anchor, group] of groups) {
        const found = anchors(text, group);
        if (!found.length) return [];
        if (found.length === 1) at.set(anchor, found[0]!);
      }
      return [{ path, at }];
    });
    if (fits.length === 1) placed.set(file, fits[0]!);
  }
  return {
    pathOf: (file: number) => placed.get(file)?.path,
    offset: ([file, anchor, start]: readonly [
      number,
      number,
      number,
      ...unknown[],
    ]) => {
      const base = placed.get(file)?.at.get(anchor);
      return base === undefined ? undefined : base + start;
    },
  };
}

/** The recorded expansions by file. */
function placeExpansions(
  runs: readonly Run[],
  { pathOf, offset }: ReturnType<typeof placeNames>,
  /** What the macros say that gave no expansion, each after its name. */
  failed: readonly string[],
): Record<string, KeptNames[]> {
  // A file is expanded once per crate that holds it, and a name can pass
  // through several macros: every one of them must have kept it.
  const lost = new Map<string, Set<number>>();
  const attributes = new Map<string, Map<number, Set<number>>>();
  const byPath = <T>(map: Map<string, T>, path: string, fresh: () => T) => {
    let value = map.get(path);
    if (value === undefined) map.set(path, (value = fresh()));
    return value;
  };
  // What each attribute's own expansion kept, for the names that wait on it.
  const keptBy = new Map<string, Set<string>>();
  for (const { attribute, kept } of runs)
    if (attribute) {
      const names = byPath(keptBy, attribute.join(), () => new Set<string>());
      for (const name of kept) names.add(name.join());
    }
  for (const run of runs) {
    const unproven = (run.awaits ?? []).flatMap(
      ([attribute, names, helper]) => {
        const kept = keptBy.get(attribute.join());
        // Every macro that runs is recorded, so what never ran is a helper.
        return !kept &&
          helper &&
          !failed.some((what) => what.startsWith(`${helper} `))
          ? []
          : names.filter((name) => !kept?.has(name.join()));
      },
    );
    for (const name of [...run.lost, ...unproven]) {
      const at = offset(name);
      if (at !== undefined)
        byPath(lost, pathOf(name[0])!, () => new Set()).add(at);
    }
    if (!run.attribute) continue;
    // An attribute a macro added is written nowhere.
    const starts = [
      ...(run.attribute[4] >= FIRST_ROOT ? [run.attribute] : []),
      ...(run.taken ?? []),
    ].flatMap((each) => offset(each) ?? []);
    const path = pathOf(run.attribute[0]) ?? pathOf(run.taken?.[0]?.[0] ?? -1);
    if (!starts.length || path === undefined) continue;
    const kept = new Set(
      run.kept.flatMap((name: WrittenName) => {
        const at = pathOf(name[0]) === path ? offset(name) : undefined;
        return at === undefined ? [] : [at];
      }),
    );
    const known = byPath(
      attributes,
      path,
      () => new Map<number, Set<number>>(),
    );
    for (const start of starts) {
      const earlier = known.get(start);
      known.set(
        start,
        earlier ? new Set([...earlier].filter((at) => kept.has(at))) : kept,
      );
    }
  }
  return Object.fromEntries(
    [...attributes].sort().map(([path, list]) => [
      path,
      [...list]
        .sort(([a], [b]) => a - b)
        .map(([attribute, kept]) => ({
          attribute,
          kept: [...kept]
            .filter((at) => !lost.get(path)?.has(at))
            .sort((a, b) => a - b),
        })),
    ]),
  );
}

/** Reads a finished run's record. */
export async function recordedExpansions(
  recording: Awaited<ReturnType<typeof recordingSysroot>>,
  project: string,
  sources: readonly { path: string; text: string }[],
): Promise<Expansions> {
  if ("unavailable" in recording)
    return { files: {}, unavailable: recording.unavailable };
  // No record at all: no package of this run has a proc macro.
  if (!existsSync(recording.log)) return { files: {} };
  const over = (limit: string) => ({
    files: {},
    unavailable: `the record of macro expansions is over its limit of ${limit}`,
  });
  // The recorder stops at its limit; its last line may go just past it.
  if ((await stat(recording.log)).size > RECORDING_LIMITS.bytes + 1024)
    return over(`${RECORDING_LIMITS.bytes} bytes`);
  const entries = (await readFile(recording.log, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExpansionRecord);
  const stopped = entries.find((entry) => "over" in entry);
  if (stopped) return over(stopped.over);
  const other = entries.find(
    (entry) => "protocol" in entry && entry.protocol !== MACRO_PROTOCOL,
  );
  if (other && "protocol" in other)
    return {
      files: {},
      unavailable: `the proc-macro server speaks version ${other.protocol}, and version ${MACRO_PROTOCOL} is read`,
    };
  const runs = entries.filter(
    (entry): entry is Run => "dir" in entry && "kept" in entry,
  );
  const failed = entries.filter((entry) => "failed" in entry);
  const places = placeNames(
    [
      ...runs.map(({ dir, kept, lost }) => ({
        dir,
        names: [...kept, ...lost],
      })),
      ...failed.map(({ dir = project, names = [] }) => ({ dir, names })),
    ],
    project,
    sources,
  );
  return {
    recorded: true,
    ...(failed.length
      ? {
          failed: failed.map(({ failed: what, names = [] }) => {
            const name = names.find(
              (each) => places.offset(each) !== undefined,
            );
            return name
              ? {
                  what,
                  path: places.pathOf(name[0])!,
                  at: places.offset(name)!,
                }
              : { what };
          }),
        }
      : {}),
    files: placeExpansions(
      runs,
      places,
      failed.map((each) => each.failed),
    ),
  };
}
