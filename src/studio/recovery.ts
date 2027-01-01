// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
import { capital, few } from "../shared/project-sentence.js";
import { knownFields, type KnownFields } from "../reporting/known-fields.js";
import {
  storageDirectory,
  storagePath,
  openDatabase,
} from "../storage/local.js";
import {
  readRecipeFormDraft,
  type RecipeFormDraft,
} from "../editing/recipes.js";
import {
  mkdir,
  realpath,
  stat,
  chmod,
  readFile,
  lstat,
} from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync as Database } from "node:sqlite";
import { Ajv } from "ajv";
import { z } from "zod";
import {
  readInterfaceDraft,
  type InterfaceDraft,
} from "../editing/interface-data.js";
import { readTypeDraft, type TypeDraft } from "../editing/type-edit-data.js";
import { json } from "../shared/identity.js";
import { rolledBack } from "../storage/write-lock.js";
import { atomicWrite } from "../reporting/publish.js";
import { isCallableShape } from "./shapes.js";
import { withoutRunBuffers, type StudioRun } from "./protocol.js";
import { rangeDraftsSchema } from "./range-data.js";
import { operationDraftSchema } from "../editing/operation-data.js";
import { declarationDraftSchema } from "../editing/declaration-data.js";
const settingsSchema = z
  .object({
    seed: z.string().max(80),
    maxSteps: z.number().finite(),
    maxSamples: z.number().finite(),
    // null: no time budget (the default).
    timeoutMs: z.number().finite().nullable(),
    scope: z.string().max(2 * 1024 * 1024),
  })
  .strict();
const draftSchema = z
  .object({
    path: z.string().min(1).max(4096),
    text: z.string().max(2 * 1024 * 1024),
    baseHash: z.string().nullable(),
  })
  .strict();
const contextSchema = z
  .object({
    file: z.string(),
    entry: z.string(),
    tab: z.string(),
    editorMode: z.enum(["text", "blocks"]).optional(),
    settings: settingsSchema,
    cursor: z.number().int().min(0).optional(),
    selectedRun: z.string().optional(),
    frozen: z.boolean().optional(),
    newDesign: z
      .custom<RecipeFormDraft>((v) => {
        try {
          readRecipeFormDraft(v);
          return true;
        } catch {
          return false;
        }
      }, "Invalid new-design draft")
      .nullable()
      .optional(),
    interfaceDraft: z
      .custom<InterfaceDraft>((v) => {
        try {
          readInterfaceDraft(v);
          return true;
        } catch {
          return false;
        }
      }, "Invalid unfinished interface form")
      .nullable()
      .optional(),
    /** Link drafts of the retired code-version view: accepted, then dropped. */
    implementationDrafts: z.unknown().optional(),
    rangeDrafts: rangeDraftsSchema.optional(),
    declarationDraft: declarationDraftSchema.nullable().optional(),
    operationDraft: operationDraftSchema.nullable().optional(),
    typeDraft: z
      .custom<TypeDraft>((value) => {
        try {
          readTypeDraft(value);
          return true;
        } catch {
          return false;
        }
      }, "Invalid unfinished data-shape form")
      .nullable()
      .optional(),
  })
  .strict();
const workspaceSchema = z
  .object({
    drafts: z.array(draftSchema).max(128),
    context: contextSchema.nullable(),
  })
  .strict();
export type SavedWorkspace = z.infer<typeof workspaceSchema>;
export interface RecoveryView extends SavedWorkspace {
  revision: number;
  error: string | null;
  enabled: boolean;
}
export class RecoveryConflict extends Error {
  override name = "RecoveryConflict";
}
export interface RecoveryStore {
  db: Database;
  runsDb: Database | null;
  /** The report without what this version does not know; undefined where the
   * rest is no report. */
  readReport: (value: unknown) => KnownFields | undefined;
  cacheError: string | null;
}
export function createRecoveryStore(
  db: Database,
  runsDb: Database | null,
  readReport: RecoveryStore["readReport"],
  cacheError: string | null = null,
): RecoveryStore {
  return {
    db,
    runsDb,
    readReport,
    cacheError,
  };
}
export async function openRecoveryStore(root: string): Promise<RecoveryStore> {
  const directory = storageDirectory(root, "drafts", true);
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return openExistingRecoveryStore(root, directory);
}

async function openExistingRecoveryStore(root: string, directory: string) {
  const canonical = await realpath(directory);
  if (
    canonical !== directory ||
    relative(root, canonical).startsWith(".." + sep)
  )
    throw Error(
      "Recovery directory must be a real directory inside this project",
    );
  if (!(await stat(directory)).isDirectory())
    throw Error("Recovery path is not a directory");
  await chmod(directory, 0o700);
  const file = storagePath(root, "drafts");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw Error("Recovery database must be a regular file");
    if (info.size > 128 * 1024 * 1024)
      throw Error("Recovery database exceeds 128 MiB");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  for (const suffix of ["-wal", "-shm"]) {
    try {
      if ((await lstat(file + suffix)).isSymbolicLink())
        throw Error("Recovery sidecar cannot be a symbolic link");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  await atomicWrite(resolve(directory, ".gitignore"), "*\n");
  const db = openDatabase(file);
  let runsDb: Database | null = null;
  let cacheError: string | null = null;
  try {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version !== 0 && version !== 1)
      throw Error("Unsupported recovery database version");
    db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL); PRAGMA user_version=1;",
    );
    await chmod(file, 0o600);
    try {
      runsDb = openDatabase(storagePath(root, "runs", true));
      runsDb.exec(
        "CREATE TABLE IF NOT EXISTS history (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL)",
      );
      await chmod(storagePath(root, "runs"), 0o600);
    } catch (error) {
      runsDb?.close();
      runsDb = null;
      cacheError = runCacheError(error);
    }
    const schema = JSON.parse(
      await readFile(
        fileURLToPath(
          new URL("../../docs/report.schema.json", import.meta.url),
        ),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const validate = new Ajv({ strict: true }).compile(schema);
    const readReport = (value: unknown) => {
      const read = knownFields(value, schema);
      return validate(read.value) ? read : undefined;
    };
    return createRecoveryStore(db, runsDb, readReport, cacheError);
  } catch (e) {
    runsDb?.close();
    db.close();
    throw e;
  }
}

export function read(store: RecoveryStore): RecoveryView {
  const row = store.db
    .prepare("SELECT revision,payload FROM workspace WHERE id=1")
    .get();
  if (!row)
    return {
      revision: 0,
      drafts: [],
      context: null,
      error: store.cacheError,
      enabled: true,
    };
  if (
    typeof row.payload !== "string" ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision)
  )
    throw Error("Invalid recovery record");
  const workspace = workspaceSchema.parse(JSON.parse(row.payload) as unknown);
  return {
    ...workspace,
    revision: row.revision,
    error: store.cacheError,
    enabled: true,
  };
}

export function save(
  store: RecoveryStore,
  expectedRevision: number,
  value: unknown,
): RecoveryView {
  const parsed = workspaceSchema.parse(value),
    payload = json(parsed);
  if (Buffer.byteLength(payload) > 8 * 1024 * 1024)
    throw Error("Draft recovery exceeds 8 MiB");
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const current = read(store);
    if (current.revision !== expectedRevision)
      throw new RecoveryConflict(
        "Draft recovery changed in another window or process. Your current buffer has been preserved.",
      );
    const revision = current.revision + 1;
    if (!Number.isSafeInteger(revision))
      throw Error("Recovery revision limit reached");
    store.db
      .prepare(
        "INSERT INTO workspace(id,revision,payload) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload",
      )
      .run(revision, payload);
    store.db.exec("COMMIT");
    return { ...parsed, revision, error: store.cacheError, enabled: true };
  } catch (e) {
    throw rolledBack(store.db, e);
  }
}

export function saveRun(store: RecoveryStore, run: StudioRun): void {
  if (!store.runsDb) return;
  const payload = json(withoutRunBuffers(run));
  if (Buffer.byteLength(payload) > 16 * 1024 * 1024)
    throw Error(
      "Run is too large for automatic history. Export its report to keep it.",
    );
  store.runsDb.exec("BEGIN IMMEDIATE");
  try {
    store.runsDb
      .prepare(
        "INSERT INTO history(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
      .run(run.id, payload);
    store.runsDb.exec(
      "DELETE FROM history WHERE sequence NOT IN (SELECT sequence FROM history ORDER BY sequence DESC LIMIT 3)",
    );
    store.runsDb.exec("COMMIT");
  } catch (e) {
    throw rolledBack(store.runsDb, e);
  }
}

export function runs(store: RecoveryStore): StudioRun[] {
  if (!store.runsDb) return [];
  try {
    return readRuns(store, store.runsDb);
  } catch (error) {
    store.runsDb.close();
    store.runsDb = null;
    store.cacheError = runCacheError(error);
    return [];
  }
}

/** Those that can be read. One that cannot, as another version of Pymtheg wrote
 * it, costs no other: it is left out, which is said, and stays in the file. */
function readRuns(store: RecoveryStore, db: Database): StudioRun[] {
  const rows = db
      .prepare("SELECT payload FROM history ORDER BY sequence DESC LIMIT 3")
      .all(),
    kept: StudioRun[] = [];
  for (const { payload } of rows)
    try {
      kept.push(readRun(store, payload));
    } catch {
      // Counted below: it is not among those that were read.
    }
  const left = rows.length - kept.length;
  if (left)
    store.cacheError = `${capital(few(left, "earlier run", "earlier runs"))} cannot be read by this version of Pymtheg and ${left === 1 ? "is" : "are"} not listed. ${left === 1 ? "It is kept until newer runs take its place" : "They are kept until newer runs take their place"}.`;
  return kept;
}

function readRun(store: RecoveryStore, payload: unknown): StudioRun {
  if (typeof payload !== "string") throw Error("Invalid saved run");
  const data: unknown = JSON.parse(payload);
  if (!data || typeof data !== "object") throw Error("Invalid saved run");
  const r = data as Record<string, unknown>;
  const span = z
    .object({
      file: z.string(),
      start: z.number().int().min(0),
      end: z.number().int().min(0),
    })
    .refine((v) => v.end >= v.start);
  const symbol = z.object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    span,
    signature: z.string(),
    references: z.array(span).optional(),
    callable: z.custom(isCallableShape).optional(),
    machineDomains: z.record(z.string(), z.string()).optional(),
    states: z.array(z.string()).optional(),
    terminal: z.array(z.string()).optional(),
    initial: z.string().optional(),
    transitions: z
      .array(z.object({ from: z.string(), to: z.string() }))
      .optional(),
  });
  const request = z.object({
    clientId: z.string(),
    revision: z.number().int(),
    file: z.string(),
    buffers: z.record(z.string(), z.string()),
    kind: z.enum(["check", "simulate", "verify"]),
    entry: z.string(),
    cover: z.string().optional(),
    deadlockFree: z.boolean().optional(),
    seed: z.string(),
    maxSteps: z.number().int(),
    maxSamples: z.number().int(),
    scope: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().optional(),
  });
  // What is kept stays as it is: a later version opens it again.
  const read = store.readReport(r.report);
  const checked = z
    .object({
      id: z.string(),
      sequence: z.number().int().min(0),
      request,
      status: z.enum([
        "running",
        "completed",
        "cancelled",
        "superseded",
        "failed",
      ]),
      phase: z.string(),
      report: z
        .unknown()
        .refine((value) => value === null || read !== undefined),
      symbols: z.array(symbol),
      reaches: z.record(z.string(), z.array(z.string())).optional(),
      absent: z.array(z.string()).optional(),
      error: z.string().nullable(),
      persistenceError: z.string().optional(),
    })
    .parse(r);
  const run = checked as StudioRun;
  if (run.report && read) {
    run.report = read.value as Report;
    if (read.passedOver) run.passedOver = read.passedOver;
  }
  if (run.status === "running") {
    run.status = "cancelled";
    run.phase = "interrupted";
    run.error =
      "The previous Studio session ended before this run finished. It was not a pass.";
    if (run.report) run.report.session.state = "Cancelled";
  }
  return run;
}

export function close(store: RecoveryStore) {
  store.runsDb?.close();
  store.db.close();
}

function runCacheError(error: unknown): string {
  return `Run history unavailable at .pymtheg/rebuildable/runs.sqlite: ${String(error)}. Draft recovery remains available; the run cache was ignored.`;
}
