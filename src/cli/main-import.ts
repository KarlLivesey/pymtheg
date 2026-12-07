// SPDX-License-Identifier: MIT
// `pymtheg import-architecture`: preview or retain a folder of design
// documents in a project's architecture history.
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { importResolutionSchema } from "../architecture/schema.js";
import { identity, json } from "../shared/identity.js";
import {
  architectureBundle,
  importArchitectureBundleSource,
  importArchitectureFolder,
  type ImportOptions,
} from "../studio/import-source.js";
import { renderImportSummary } from "./import-summary.js";
import type { CliRun } from "./main-run.js";
export async function importArchitectureCommand(run: CliRun): Promise<void> {
  const { args, signal } = run;
  if (!args[1])
    throw Error(
      `Use ${identity.cli} import-architecture SOURCE_FOLDER --into PROJECT_FOLDER --name NAME`,
    );
  const importOptions = new Map<string, string>();
  let previewOnly = false,
    allowBrokenLinks = false,
    newSource = false,
    keepPrivate = false;
  const patterns = {
    "--include": [] as string[],
    "--exclude": [] as string[],
    "--attach": [] as string[],
  };
  for (let i = 2; i < args.length; i++) {
    const key = args[i]!;
    if (key === "--include" || key === "--exclude" || key === "--attach") {
      const pattern = args[i + 1];
      if (!pattern || pattern.startsWith("--"))
        throw Error(`${key} needs a pattern, for example ${key} "docs/**"`);
      patterns[key].push(pattern);
      i++;
      continue;
    }
    if (key === "--allow-broken-links") {
      allowBrokenLinks = true;
      continue;
    }
    if (key === "--new-source") {
      newSource = true;
      continue;
    }
    if (key === "--private") {
      keepPrivate = true;
      continue;
    }
    if (key === "--preview") {
      if (previewOnly) throw Error("Duplicate --preview");
      previewOnly = true;
      continue;
    }
    if (
      ![
        "--into",
        "--name",
        "--source-id",
        "--source-name",
        "--resolutions",
        "--format",
      ].includes(key) ||
      importOptions.has(key) ||
      !args[i + 1] ||
      args[i + 1]!.startsWith("--")
    )
      throw Error("Invalid architecture import option " + key);
    importOptions.set(key, args[++i]!);
  }
  if (
    importOptions.has("--format") &&
    !["text", "json"].includes(importOptions.get("--format")!)
  )
    throw Error("Import format must be text or json");
  const writeImport = async (
    value: Parameters<typeof renderImportSummary>[0],
  ) => {
    // A saved import names paths the shared design and a private source
    // both hold.
    const conflicts = value.committed
      ? await (
          await import("../architecture/code-links-store.js")
        ).privateConflictsAt(resolve(args[into + 1]!))
      : [];
    const shown = conflicts.length
      ? { ...value, privateConflicts: conflicts }
      : value;
    process.stdout.write(
      importOptions.get("--format") === "text"
        ? renderImportSummary(shown)
        : json(shown),
    );
  };
  const into = args.indexOf("--into"),
    named = args.indexOf("--name");
  if (into < 0 || !args[into + 1])
    throw Error("Choose the destination project with --into");
  const resolutions = importOptions.has("--resolutions")
    ? importResolutionSchema
        .array()
        .parse(
          JSON.parse(
            await readFile(importOptions.get("--resolutions")!, "utf8"),
          ),
        )
    : [];
  const options: ImportOptions = {
    name: named >= 0 ? args[named + 1] : undefined,
    sourceId: importOptions.get("--source-id"),
    sourceName: importOptions.get("--source-name"),
    newSource,
    resolutions,
    preview: previewOnly,
    allowBrokenLinks,
    ...(patterns["--include"].length ? { include: patterns["--include"] } : {}),
    ...(patterns["--exclude"].length ? { exclude: patterns["--exclude"] } : {}),
    ...(patterns["--attach"].length ? { attach: patterns["--attach"] } : {}),
    ...(keepPrivate ? { private: true } : {}),
  };
  const project = resolve(args[into + 1]!);
  // A design exported from Studio ("Export this revision") is restored as
  // the design it holds, as Studio's own import does, not kept as one file.
  const bundle = await architectureBundle(args[1], signal);
  if (
    bundle &&
    (options.include || options.exclude || options.attach || options.private)
  )
    throw Error(
      "--include, --exclude, --attach and --private apply to folder imports, not bundles",
    );
  if (bundle) {
    const studio = await import("../studio/service.js");
    const service = studio.createStudioService(project);
    try {
      const outcome = await importArchitectureBundleSource(
        service,
        bundle,
        options,
        signal,
      );
      await writeImport(outcome.summary);
      process.exitCode = outcome.exitCode;
    } finally {
      await studio.close(service);
    }
    return;
  }
  const { openArchitectureStore, closeArchitectureStore } = await import(
    "../architecture/store.js"
  );
  // A missing source folder fails before the project's store is opened.
  const folder = await realpath(args[1]);
  if (!previewOnly) {
    // A committed import is a design write: the store first takes in the
    // design folder, and the folder follows the import before it answers.
    const { withStore } = await import("../architecture/code-links-store.js");
    const outcome = await withStore(
      project,
      true,
      undefined,
      (store) =>
        importArchitectureFolder(project, store, folder, options, signal),
      true,
    );
    await writeImport(outcome.summary);
    process.exitCode = outcome.exitCode;
    return;
  }
  const store = await openArchitectureStore(project);
  try {
    const outcome = await importArchitectureFolder(
      project,
      store,
      folder,
      options,
      signal,
    );
    await writeImport(outcome.summary);
    process.exitCode = outcome.exitCode;
  } finally {
    closeArchitectureStore(store);
  }
}
