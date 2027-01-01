// SPDX-License-Identifier: MIT
/** Who reads the plan's list. A small plan is read in the server's own
 * process; a large one in a process of its own (plan-reader-child.ts), so that
 * judging or filtering it never holds the server. Both read with one
 * connection of their own, one request after the other: one dropped before its
 * turn costs nothing. Unused for a while, the reader ends, and with it what it
 * kept. */
import { registeredSource } from "../graph/live-inventory.js";
import { startChildWorker, type ChildWorker } from "../graph/child-worker.js";
import { loadDesignTextForRead } from "../architecture/design-read.js";
import {
  keepRequestSnapshot,
  withOwnScope,
} from "../architecture/request-scope.js";
import {
  closeArchitectureStore,
  closeStoreReadWorkers,
  openArchitectureStore,
  storeActiveRevisionId,
  storeSnapshotChanged,
  type ArchitectureStore,
} from "../architecture/store.js";
import {
  lookElsewhere,
  type OthersHave,
} from "../architecture/other-worktrees.js";
import { fileIdentity } from "../shared/file-identity.js";
import { hasCodeLinkTable } from "../architecture/store-records.js";
import {
  planChanges,
  recordHistoryOf,
  type PlanChangesAsk,
} from "../architecture/plan-changes.js";
import type {
  PlanChanges,
  RecordHistory,
  TakenBack,
} from "../shared/plan-changes.js";
import { pageRecords } from "../architecture/plan-pages.js";
import {
  planCompared,
  takenBack,
  type PlanComparedAsk,
  versionAt,
} from "../architecture/plan-compared.js";
import type { PlanCompared } from "../shared/plan-compared.js";
import type { RecordInVersion, SlateKind } from "../shared/plan-list.js";
import type { FoundOutside } from "../shared/search-found.js";
import { recordsOutside } from "./outside-version.js";
import type { MapTies, PlanMap } from "../shared/plan-map.js";
import {
  planOfFile,
  planOfFolder,
  recordsAt,
  unknownPlaces,
  type FolderAsk,
} from "./plan-folder.js";
import type { PlanOfFile } from "../shared/code-file.js";
import type {
  FolderRecords,
  PlanOfFolder,
  RecordsAt,
} from "../shared/code-folder.js";
import {
  changedUnderRecords,
  recordsOfDocument,
  recordsOfDocuments,
} from "./plan-documents.js";
import { emptyMap, mapTies, planMap } from "./plan-map.js";
import { storagePath } from "../storage/local.js";
import type { Remarks } from "../shared/elsewhere.js";
import type { OtherCheckout } from "../shared/git-folders.js";
import type { WorkIssue } from "../architecture/work.js";
import { StudioError } from "./errors.js";
import {
  checkStanding,
  createPlanStanding,
  orderStanding,
  ownStanding,
  planNow,
  remarksOf,
  withStanding,
  type PlanStanding,
} from "./plan-standing.js";
import {
  createArchitectureAccess,
  open as openArchitecture,
  type ArchitectureAccess,
} from "../architecture/access.js";
import {
  planList,
  recordIssues,
  recordInVersion,
  type PlanListAsk,
  type ReadPlanList,
} from "./service-plan-list.js";
import {
  causeRecords,
  planCauses,
  type CausesAsk,
} from "./service-plan-causes.js";
import { recordsStand } from "./records-stand.js";
import type { StudioService } from "./service.js";

export interface PlanAnswers {
  list: ReadPlanList | null;
  causes: Awaited<ReturnType<typeof planCauses>>;
  causeRecords: Awaited<ReturnType<typeof causeRecords>>;
  issues: WorkIssue[];
  version: RecordInVersion;
  stands: Record<string, SlateKind>;
  /** None until the last of them was looked at. */
  elsewhere:
    | ({ remarks: Remarks } & Pick<OthersHave, "unread" | "rests">)
    | undefined;
  map: PlanMap;
  outside: FoundOutside;
  ties: MapTies;
  /** None without records. */
  folder: PlanOfFolder | null;
  file: PlanOfFile | null;
  recordsAt: RecordsAt;
  ofDocument: RecordsAt;
  changes: PlanChanges;
  changesOf: RecordHistory;
  /** None where that is no save of the plan. */
  takenBack: TakenBack | undefined;
  /** None where one of the two is no version of the plan. */
  compared: PlanCompared | undefined;
  documentsSince: PlanCompared | undefined;
  documents: [path: string, records: FolderRecords][];
  changedUnder: [path: string, changed: number][];
}
export type PlanAsk =
  | { what: "list"; ask: PlanListAsk }
  /** What needs attention, each cause once, and the records of one. */
  | { what: "causes"; ask: CausesAsk }
  | {
      what: "causeRecords";
      ask: Parameters<typeof causeRecords>[1];
    }
  /** Everything the checks say about one record. */
  | { what: "issues"; id: string; revision?: string | undefined }
  /** How one record stands in the open version. */
  | {
      what: "version";
      id: string;
      revision?: string | undefined;
      /** Also how those stand that rest on it by way of others. */
      withFurther?: boolean;
    }
  /** How these stand, by the facts of the list. */
  | { what: "stands"; ids: readonly string[] }
  /** Begins a look at these worktrees; without them it goes on to the next. */
  | { what: "elsewhere"; others?: readonly OtherCheckout[] }
  /** All records by what they belong to, and what goes with one of them. */
  | { what: "map" }
  /** Those that a version does not have yet. */
  | { what: "outside"; version: string }
  | { what: "ties"; id: string }
  /** The records with code in a folder. */
  | { what: "folder"; ask: FolderAsk }
  /** Those with code in a file, by declaration. */
  | { what: "file"; path: string }
  /** The same by name, a page at a time; of one declaration, where that is
   * given. */
  | {
      what: "recordsAt";
      path: string;
      offset: number;
      symbol?: string;
      differs?: boolean;
    }
  /** What changed in a time, what happened to one record, and what going back
   * to a save would do. */
  | { what: "changes"; ask: PlanChangesAsk }
  | {
      what: "changesOf";
      id: string;
      ask: Parameters<typeof recordHistoryOf>[2];
    }
  | { what: "takenBack"; save: string }
  /** Two versions beside each other. */
  | { what: "compared"; ask: PlanComparedAsk }
  /** What is different in the documents since then; none where the plan did not
   * change, or was not there. */
  | { what: "documentsSince"; time: string }
  /** The records of the plan as it is that rest on each document, and for how
   * many of them it changed since. `designs` as in the list of what needs
   * attention. */
  | { what: "documents" }
  /** Of one of them those records, a page at a time. */
  | { what: "ofDocument"; path: string; offset: number }
  | { what: "changedUnder"; designs: PlanListAsk["designs"] };

/** Documents that changed since somebody was here, by name. */
const namedSince = 40;

/** A plan opened to be read. */
export interface OpenPlan {
  standing: PlanStanding;
  architecture: ArchitectureAccess;
}
/** What the reader keeps between two requests. */
export interface PlanHeld {
  plan?: OpenPlan | undefined;
  /** The look at other worktrees that is under way. */
  look?: ReturnType<typeof lookElsewhere> | undefined;
}
export type PlanSource = Pick<
  StudioService,
  "root" | "architecture" | "sources"
>;

/** Answers `asked` with the plan open in `held`, opened again when another
 * file has taken its place. */
export function answerPlan(
  service: PlanSource,
  held: PlanHeld,
  asked: PlanAsk,
  signal: AbortSignal,
): Promise<PlanAnswers[PlanAsk["what"]]> {
  return withOwnScope(async () => {
    const { root } = service;
    const step =
      asked.what === "elsewhere" && !asked.others
        ? await held.look?.next()
        : undefined;
    if (step && !step.done) return undefined;
    // This process is another than the one that began it.
    if (asked.what === "elsewhere" && !asked.others && !step)
      throw new StudioError(503, "The look was interrupted. Try again.");
    let { plan } = held;
    if (plan && !(await stillThere(root, plan.standing.store))) {
      await closePlan(held);
      plan = undefined;
    }
    plan ??= held.plan = {
      standing: createPlanStanding(
        root,
        await openArchitectureStore(root, { readOnly: true }),
      ),
      architecture: createArchitectureAccess(root, service.architecture.host),
    };
    const { standing, architecture } = plan;
    keepRequestSnapshot(root, standing.store);
    // Of what was saved nothing is judged.
    const { db } = standing.store;
    if (asked.what === "changes") return planChanges(db, asked.ask);
    if (asked.what === "changesOf")
      return recordHistoryOf(db, asked.id, asked.ask);
    if (asked.what === "takenBack")
      return takenBack(standing.store, asked.save);
    if (asked.what === "compared")
      return planCompared(standing.store, asked.ask);
    if (asked.what === "documentsSince") {
      const previous = versionAt(standing.store, asked.time),
        current = storeActiveRevisionId(standing.store);
      if (!previous || !current || previous === current) return undefined;
      return planCompared(standing.store, {
        ...{ current, previous, withRecords: false },
        most: namedSince,
      });
    }
    // Before anything is judged: that reads the index, which may not be one yet.
    if (asked.what === "folder" && asked.ask.early)
      return storeActiveRevisionId(standing.store) ? unknownPlaces : null;
    return withStanding(standing, signal, async () => {
      const source = { architecture, sources: service.sources, standing };
      if (asked.what === "elsewhere") {
        await orderStanding(standing, signal);
        if (step?.done) {
          held.look = undefined;
          return {
            remarks: await remarksOf(standing, step.value, signal),
            unread: step.value.unread,
            rests: step.value.rests,
          };
        }
        const others = asked.others ?? [];
        held.look = lookElsewhere(
          others,
          await ownStanding(standing, others, signal),
        );
        return undefined;
      }
      if (asked.what === "list") return planList(source, asked.ask, signal);
      if (asked.what === "causes") return planCauses(source, asked.ask, signal);
      if (asked.what === "causeRecords")
        return causeRecords(source, asked.ask, signal);
      if (asked.what === "outside")
        return recordsOutside(architecture, standing, asked.version);
      if (asked.what === "documents" || asked.what === "ofDocument") {
        const revision = storeActiveRevisionId(standing.store),
          isOne = asked.what === "ofDocument";
        if (!revision) return isOne ? { total: 0, offset: 0, items: [] } : [];
        await checkStanding(standing, true);
        await orderStanding(standing, signal);
        return isOne
          ? recordsOfDocument(architecture, standing, revision, asked)
          : recordsOfDocuments(architecture, standing, revision);
      }
      if (asked.what === "stands") {
        if (!storeActiveRevisionId(standing.store)) return {};
        await checkStanding(standing, false);
        await orderStanding(standing, signal);
        return recordsStand(architecture, standing, asked.ids);
      }
      if (asked.what === "changedUnder")
        return changedUnderRecords(source, asked.designs, signal);
      if (asked.what === "recordsAt") {
        if (!storeActiveRevisionId(standing.store))
          return { total: 0, offset: 0, items: [] };
        await checkStanding(standing, false);
        await orderStanding(standing, signal);
        return recordsAt(standing, asked, signal);
      }
      if (asked.what === "folder") {
        if (!storeActiveRevisionId(standing.store)) return null;
        await checkStanding(standing, true);
        await orderStanding(standing, signal);
        return planOfFolder(standing, asked.ask, signal);
      }
      if (asked.what === "file") {
        if (!storeActiveRevisionId(standing.store)) return null;
        await checkStanding(standing, true);
        await orderStanding(standing, signal);
        return planOfFile(standing, asked.path, signal);
      }
      if (asked.what === "map" || asked.what === "ties") {
        if (!storeActiveRevisionId(standing.store) && asked.what === "map")
          return emptyMap;
        await checkStanding(standing, asked.what === "map");
        await orderStanding(standing, signal);
        return asked.what === "map"
          ? planMap(standing)
          : mapTies(standing, asked.id);
      }
      return asked.what === "version"
        ? recordInVersion(source, asked, signal)
        : recordIssues(source, asked, signal);
    });
  }, signal);
}
async function stillThere(root: string, store: ArchitectureStore) {
  if (store.snapshotSource) return !(await storeSnapshotChanged(store));
  return (
    !!store.opened &&
    store.opened === fileIdentity(storagePath(root, "planning"))
  );
}
export async function closePlan(held: PlanHeld) {
  const store = held.plan?.standing.store;
  held.plan = undefined;
  if (!store) return;
  await closeStoreReadWorkers(store);
  closeArchitectureStore(store);
}

export interface ChildAsk {
  id: number;
  asked: PlanAsk;
  /** How many changes of the files a watch has noticed and settled; null
   * when nothing says. */
  notices: number | null;
}
export type ChildReply =
  | { ready: true }
  | {
      id: number;
      value: PlanAnswers[PlanAsk["what"]];
      /** What it has judged by now (`planJudged`). */
      judged: string | null;
    }
  | { id: number; error: { status?: number; message: string } };

interface Reader extends PlanHeld {
  /** The request being answered, and those behind it. */
  turn: Promise<unknown>;
  /** How many of them ask for more than how some records stand. */
  long: number;
  child?: Child | undefined;
  idle?: NodeJS.Timeout | undefined;
  asked: number;
}
interface Child {
  /** What it has judged, and the changes of files noticed by then. */
  judged?: { files: string | null; notices: number | null };
  worker: ChildWorker;
  ready: Promise<void>;
  waiting: ((reply: ChildReply | undefined) => void) | undefined;
}
const readers = new WeakMap<StudioService, Reader>();
/** Records and code links up to this many are read here, in some 20 ms. */
const smallPlan = 1_500;
const idleMs = 120_000;
/** The child's heap: judging holds a part of the plan, its order all of it. */
const heapMb = 2_048;

export async function askPlan<W extends PlanAsk["what"]>(
  service: StudioService,
  asked: PlanAsk & { what: W },
  signal: AbortSignal,
): Promise<PlanAnswers[W]> {
  let reader = readers.get(service);
  if (!reader)
    readers.set(
      service,
      (reader = { turn: Promise.resolve(), long: 0, asked: 0 }),
    );
  const isLong = asked.what !== "stands";
  if (isLong) reader.long++;
  try {
    return (await askInTurn(service, reader, asked, signal)) as PlanAnswers[W];
  } finally {
    if (isLong) reader.long--;
  }
}
async function askInTurn(
  service: StudioService,
  mine: Reader,
  asked: PlanAsk,
  signal: AbortSignal,
): Promise<PlanAnswers[PlanAsk["what"]]> {
  await loadDesignTextForRead(service.root);
  const store = await openArchitecture(service.architecture);
  if (!store) {
    // The map has the design files as well, and says how a plan begins.
    if (asked.what === "map") return emptyMap;
    throw new StudioError(404, "There is no plan yet.");
  }
  const large = isLarge(store) || isOfLarge(store, asked);
  const answer = mine.turn.then(async () => {
    signal.throwIfAborted();
    if (service.closed) throw new StudioError(503, "Studio is closing");
    clearTimeout(mine.idle);
    try {
      if (!large) {
        endChild(mine);
        return await answerPlan(service, mine, asked, signal);
      }
      await closePlan(mine);
      return await askChild(service, mine, asked);
    } finally {
      mine.idle = setTimeout(() => {
        mine.turn = mine.turn.then(() => letGo(mine));
      }, idleMs);
      mine.idle.unref();
    }
  });
  mine.turn = answer.catch(() => {});
  return answer;
}

/** How these stand, where that is known in a moment: none of a large plan that
 * is to be judged first, for seconds, or while the reader is at other work.
 * Who wants them all the same asks for them (`askPlan`). */
export async function standsSoon(
  service: StudioService,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<PlanAnswers["stands"] | undefined> {
  const asked = { what: "stands", ids } as const;
  const store = await openArchitecture(service.architecture),
    reader = readers.get(service),
    judged = reader?.child?.judged;
  const isSoon =
    !store ||
    !isLarge(store) ||
    (!reader?.long &&
      !!judged?.files &&
      judged.files === planNow(service.root, store) &&
      judged.notices === (await noticed(service.root)));
  return isSoon ? askPlan(service, asked, signal) : undefined;
}

/** Of a small plan compared with a large branch the branch decides. */
const isOfLarge = (store: ArchitectureStore, asked: PlanAsk) =>
  asked.what === "compared" &&
  asked.ask.withRecords &&
  planPagesIn(store, asked.ask.current) * pageRecords > smallPlan;
/** How many pages the plan has in a version, each up to `pageRecords`. */
const planPagesIn = ({ db }: ArchitectureStore, version: string) =>
  Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM checkpoints AS c JOIN documents AS d ON d.revision = c.snapshot WHERE c.id = ? AND d.path GLOB 'architecture/plan/*.json'",
      )
      .get(version)!.n,
  );
function isLarge({ db }: ArchitectureStore) {
  const some = (table: string) =>
    Number(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${table} LIMIT ${smallPlan + 1})`,
        )
        .get()!.n,
    );
  const rows = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_records'")
    .get()
    ? some("plan_records")
    : 0;
  return rows + (hasCodeLinkTable(db) ? some("code_links") : 0) > smallPlan;
}

/** How many changes of the files were noticed and have settled. */
async function noticed(root: string) {
  const source = registeredSource(root);
  return source?.settled && (await source.settled()) ? source.notices() : null;
}

async function askChild(
  service: StudioService,
  reader: Reader,
  asked: PlanAsk,
) {
  const child = (reader.child ??= startChild(service.root, reader));
  await child.ready;
  const notices = await noticed(service.root);
  const id = reader.asked++;
  const reply = await new Promise<ChildReply | undefined>((resolve) => {
    if (reader.child !== child) return resolve(undefined);
    child.waiting = resolve;
    child.worker.send({ id, asked, notices } satisfies ChildAsk);
  });
  child.waiting = undefined;
  if (reply && "value" in reply) {
    child.judged = { files: reply.judged, notices };
    return reply.value;
  }
  if (reply && "error" in reply)
    throw reply.error.status
      ? new StudioError(reply.error.status, reply.error.message)
      : Error(reply.error.message);
  throw Error("Reading the plan stopped before it was done. Try again.");
}
function startChild(root: string, reader: Reader): Child {
  let started = () => {};
  const ready = new Promise<void>((resolve) => (started = resolve));
  const child: Child = {
    ready,
    waiting: undefined,
    worker: startChildWorker(
      new URL("./plan-reader-child.js", import.meta.url),
      [root],
      heapMb,
      {
        message: (message) => {
          const reply = message as ChildReply;
          if ("ready" in reply) started();
          else child.waiting?.(reply);
        },
        exit: () => {
          if (reader.child === child) reader.child = undefined;
          started();
          child.waiting?.(undefined);
        },
      },
    ),
  };
  return child;
}
function endChild(reader: Reader) {
  reader.child?.worker.kill();
  reader.child = undefined;
}
async function letGo(reader: Reader) {
  endChild(reader);
  await closePlan(reader);
}

/** Ends the reader, whatever it is doing. */
export async function closePlanReader(service: StudioService) {
  const reader = readers.get(service);
  if (!reader) return;
  clearTimeout(reader.idle);
  endChild(reader);
  await reader.turn;
  clearTimeout(reader.idle);
  await letGo(reader);
}
