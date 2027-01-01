// SPDX-License-Identifier: MIT
import {
  storagePath,
  storageDirectory,
  findProjectRoot,
} from "../storage/local.js";
import { designFolderFiles } from "../storage/layout.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  link,
  unlink,
} from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { identity, json } from "../shared/identity.js";
import {
  workspaceSchema,
  type WorkspaceIdentity,
} from "../shared/workspace.js";
import { loadConfig } from "./config.js";
import {
  trustState,
  type ProjectTrust,
  type TrustAnswer,
  type TrustState,
} from "../shared/config.js";
import {
  alreadyAnswered,
  needConfigOutside,
  readLocalTrust,
  writeLocalTrust,
} from "./local-trust.js";

/** D22: the init answer to "do you trust this repository?". */
export interface InitOptions extends Partial<TrustAnswer> {
  /** The answer nobody gave (a command-line init with no terminal): source only. */
  defaulted?: boolean;
  /** The folder was named: it gets a project of its own, also inside another. */
  own?: boolean;
}
/** The settings file a new project starts with. It never holds a trust answer. */
const initialSettings = () => json({ version: 1, scenarios: {} });
/**
 * The trust that applies to the checkout at `root`: the user's answer (kept
 * outside the checkout, local-trust.ts), unless the committed settings say
 * source only.
 */
export async function checkoutTrust(root: string): Promise<TrustState> {
  return trustState(
    (await loadConfig(root)).config,
    await readLocalTrust(root),
  );
}
/**
 * Whether the answer given is still to be recorded. One that cannot be is
 * refused here: another answer is there (re-running init does not change it),
 * or a committed `graph.trust: "source-only"` binds.
 */
async function needsRecording(root: string, trust: ProjectTrust | undefined) {
  if (!trust) return false;
  const committed = (await loadConfig(root)).config.graph?.trust;
  if (committed === "source-only" && trust === "trusted")
    throw Error(
      `${identity.projectConfig} says graph.trust "source-only": the repository allows no build tools on any machine. Remove it there to trust this checkout.`,
    );
  needConfigOutside(root);
  return !alreadyAnswered((await readLocalTrust(root))?.trust, trust);
}
/**
 * Records the user's answer when the checkout has none, in the user's own
 * configuration (never in the checkout).
 */
async function recordTrust(root: string, { trust, by }: InitOptions) {
  return (
    !!trust &&
    (await needsRecording(root, trust)) &&
    writeLocalTrust(root, trust, by)
  );
}
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";
async function markerFile(root: string): Promise<string> {
  const marker = storagePath(root, "marker"),
    folder = dirname(marker);
  try {
    const metadata = await lstat(folder);
    if (metadata.isSymbolicLink() || !metadata.isDirectory())
      throw Error(
        "Project metadata directory must be a directory, not a symbolic link or file",
      );
  } catch (error) {
    if (!missing(error)) throw error;
  }
  try {
    if (
      !(await lstat(marker)).isFile() ||
      (await lstat(marker)).isSymbolicLink()
    )
      throw Error("Project marker must be a regular file");
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return marker;
}
export async function readWorkspace(
  root: string,
): Promise<WorkspaceIdentity | null> {
  const marker = await markerFile(root);
  let raw: string;
  try {
    if ((await lstat(marker)).size > 16384)
      throw Error("Project marker exceeds 16 KiB");
    raw = await readFile(marker, "utf8");
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  try {
    return workspaceSchema.parse(JSON.parse(raw));
  } catch {
    throw Error(
      `Invalid project marker at ${marker}. Restore or repair it; initialization will not overwrite it.`,
    );
  }
}
/** Workspace at the nearest metadata/Git boundary. Read-only; no creation. */
export async function findWorkspace(
  input: string,
): Promise<{ root: string; workspace: WorkspaceIdentity } | null> {
  const resolved = await realpath(input);
  const root = findProjectRoot(
    (await lstat(resolved)).isDirectory() ? resolved : dirname(resolved),
  );
  const workspace = await readWorkspace(root);
  return workspace ? { root, workspace } : null;
}
const stagingSuffix = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
/** Removes the staging files that an interrupted `createOnce` left beside
 * `path` (the first `.pymtheg/.gitignore` has no ignore rule to hide them).
 * Once `path` exists they are obsolete: a writer still holding one finds
 * `path` present and creates nothing. Best effort; init never fails on it. */
async function removeStaleStaging(path: string) {
  const prefix = `.${basename(path)}.`;
  const entries = await readdir(dirname(path), { withFileTypes: true }).catch(
    () => [],
  );
  for (const entry of entries)
    if (
      entry.isFile() &&
      entry.name.startsWith(prefix) &&
      stagingSuffix.test(entry.name.slice(prefix.length))
    )
      await unlink(resolve(dirname(path), entry.name)).catch(() => {});
}
async function createOnce(path: string, text: string): Promise<boolean> {
  const created = await createFileOnce(path, text);
  await removeStaleStaging(path);
  return created;
}
async function existingRegularFile(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink())
      throw Error(`Project metadata must be a regular file: ${path}`);
    return true;
  } catch (error) {
    if (!missing(error)) throw error;
    return false;
  }
}
async function createFileOnce(path: string, text: string): Promise<boolean> {
  if (await existingRegularFile(path)) return false;
  const staged = resolve(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(staged, "wx", 0o600);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    try {
      await link(staged, path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      // Another init that created `path` removed this staging file.
      if (missing(error) && (await existingRegularFile(path))) return false;
      throw error;
    }
  } finally {
    await handle?.close();
    await unlink(staged).catch((error) => {
      if (!missing(error)) throw error;
    });
  }
}
/** Creates `path` if absent; refuses anything but a real directory there. */
async function ownDirectory(path: string, what: string, mode?: number) {
  await mkdir(path, { mode }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw Error(`${what} must be a directory, not a symbolic link`);
}
async function protectLocalStorage(root: string): Promise<string[]> {
  const filesCreated: string[] = [];
  const { refuseLaterDesign } = await import(
    "../architecture/design-folder.js"
  );
  refuseLaterDesign(root);
  const storage = storageDirectory(root, "marker", true);
  await ownDirectory(storage, "Local architecture storage", 0o700);
  // The committed design folder (written on every design change) starts
  // with its merge and ignore rules, so init and a first write agree. Both
  // folders are checked before any file is written, so a linked folder
  // leaves nothing behind, in the project or outside it.
  const design = resolve(storage, "design");
  await ownDirectory(design, "The design folder .pymtheg/design");
  if (
    await createOnce(
      resolve(storage, ".gitignore"),
      "# Local databases and rebuildable state. Design data in design/ is shared.\nshared/\nrebuildable/\n*.tmp\n",
    )
  )
    filesCreated.push(".pymtheg/.gitignore");
  for (const [name, text] of Object.entries(designFolderFiles))
    if (await createOnce(resolve(design, name), text))
      filesCreated.push(`.pymtheg/design/${name}`);
  return filesCreated;
}
export async function initializeWorkspace(
  input: string,
  name?: string,
  options: InitOptions = {},
) {
  try {
    return await initialize(input, name, options);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!["EACCES", "EPERM", "EROFS"].includes(code ?? "")) throw error;
    const { path: failed = resolve(input), syscall } =
      error as NodeJS.ErrnoException;
    // A staged file or a new folder that could not be made: the folder
    // holding it is the one that is not writable.
    const path =
      basename(failed).endsWith(".tmp") || syscall === "mkdir"
        ? dirname(failed)
        : failed;
    // A project folder that does not exist yet, under one that is not
    // writable: say which folder is missing, not only the one refused.
    throw Error(
      !existsSync(resolve(input))
        ? `Cannot initialize project: the folder ${resolve(input)} does not exist and cannot be made, because ${path} is not writable. Create the folder first, or choose an existing one.`
        : `Cannot initialize project: ${path} is not writable. Choose a writable directory or grant your user write permission.`,
      { cause: error },
    );
  }
}
async function validateInitConfig(root: string) {
  try {
    await loadConfig(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw Error(
      `Invalid project settings in ${root}: ${message}. Repair invalid metadata without deleting your designs.`,
      { cause: error },
    );
  }
}
async function initialize(
  input: string,
  name: string | undefined,
  options: InitOptions,
) {
  const requested = name?.trim();
  if (name !== undefined && (!requested || requested.length > 160))
    throw Error("Choose a project name of 1–160 characters");
  await mkdir(resolve(input), { recursive: true });
  const root = await realpath(input);
  const ancestor = await findWorkspace(root);
  if (ancestor && ancestor.root !== root && !options.own) {
    if (requested && requested !== ancestor.workspace.name)
      throw Error(
        `This folder belongs to “${ancestor.workspace.name}” at ${ancestor.root}. For a plan of its own, name it from the folder above: ${identity.cli} init ${JSON.stringify(basename(root))}`,
      );
    // A nested folder uses its project's answer (D22), and answers it for
    // the project when it has none on this machine.
    const before = await checkoutTrust(ancestor.root);
    if (options.trust && before !== "unanswered" && options.trust !== before)
      throw Error(
        `This folder belongs to “${ancestor.workspace.name}” at ${ancestor.root}, whose trust answer on this machine is "${before}". Revoke it with pymtheg trust --revoke ${ancestor.root} to answer again.`,
      );
    const trustRecorded =
      before === "unanswered" && (await recordTrust(ancestor.root, options));
    return {
      ...ancestor,
      created: false,
      filesCreated: [],
      trust: await checkoutTrust(ancestor.root),
      trustRecorded,
    };
  }
  await validateInitConfig(root);
  // An answer that is refused leaves nothing behind: before the first file.
  await needsRecording(root, options.trust);
  const previous = await readWorkspace(root);
  if (previous) {
    if (requested && requested !== previous.name)
      throw Error(
        `Project is already initialized as “${previous.name}”. Its identity and name were preserved.`,
      );
    const filesCreated = await protectLocalStorage(root);
    if (
      await createOnce(storagePath(root, "settings", true), initialSettings())
    )
      filesCreated.push(identity.projectConfig);
    await validateInitConfig(root);
    // An initialised checkout with no answer on this machine (a clone) is
    // answered now; nothing else changes.
    const trustRecorded =
      (await checkoutTrust(root)) === "unanswered" &&
      (await recordTrust(root, options));
    if (!trustRecorded) await recordTrust(root, options);
    return {
      root,
      workspace: previous,
      created: false,
      filesCreated,
      trust: await checkoutTrust(root),
      trustRecorded,
    };
  }
  await validateInitConfig(root); // Validate existing configuration before creating metadata.
  const marker = await markerFile(root);
  await mkdir(dirname(marker), { recursive: true });
  const filesCreated: string[] = [];
  filesCreated.push(...(await protectLocalStorage(root)));
  if (await createOnce(storagePath(root, "settings", true), initialSettings()))
    filesCreated.push(identity.projectConfig);
  await validateInitConfig(root); // A concurrent writer's configuration must also validate.
  const workspace: WorkspaceIdentity = {
    schema: "pymtheg.workspace/v1",
    id: randomUUID(),
    name: requested ?? (basename(root).trim().slice(0, 160) || "New project"),
    created: new Date().toISOString(),
  };
  const created = await createOnce(marker, json(workspace));
  if (created) filesCreated.push(identity.projectMarker);
  const actual = await readWorkspace(root);
  if (!actual) throw Error("Initialization did not publish a project identity");
  if (requested && actual.name !== requested)
    throw Error(
      `Another initializer named this project “${actual.name}”; no identity was overwritten.`,
    );
  // The answer is recorded once the project has its identity.
  const trustRecorded =
    (await checkoutTrust(root)) === "unanswered" &&
    (await recordTrust(root, options));
  if (!trustRecorded) await recordTrust(root, options);
  return {
    root,
    workspace: actual,
    created,
    filesCreated,
    trust: await checkoutTrust(root),
    trustRecorded,
  };
}
/**
 * The project files every planning surface relies on, checked as `init`
 * checks them: settings that do not parse (for example with merge-conflict
 * markers) and an invalid project marker are refused with the file named,
 * never silently ignored. Returns the project identity, if initialised.
 */
export async function checkProjectFiles(
  root: string,
): Promise<WorkspaceIdentity | null> {
  await validateInitConfig(root);
  return readWorkspace(root);
}
/**
 * Initialise `root` exactly as `pymtheg init` with no options would, unless it
 * already has a project marker. Used before the first planning write that an
 * agent or link command makes, so that write never leaves a half-made
 * `.pymtheg/` (no project.json, settings or .gitignore). Null when the
 * project was already initialised.
 */
export async function initializeBeforeWrite(
  root: string,
  answer?: TrustAnswer,
) {
  if (await readWorkspace(root)) return null;
  return initializeWorkspace(root, undefined, answer);
}
