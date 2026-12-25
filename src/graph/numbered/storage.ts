// SPDX-License-Identifier: MIT
// A graph stored by number as the indexer's storage. A first index writes
// its early files as parsed and each analysed file once; a later run edits.
import { resolutionFacts, referencedSymbols } from "../analysis.js";
import { parsedLinkIds } from "../identity.js";
import {
  completedAnalysisUnhooked as completedAnalysis,
  indexedBefore,
  unfinishedIndexRun,
} from "../store-runs.js";
import { cleanContext } from "../store-files.js";
import { sameLinks } from "../store-link-writes.js";
import { pathsWrittenSince, writeMark } from "../store-today.js";
import type { GraphFile, GraphLink, GraphStorage } from "../types.js";
import { count } from "../work.js";
import { finishAnalysedFiles, writeAnalysedFile } from "./analysed.js";
import { writeContexts } from "./contexts.js";
import { takeDecided } from "./decided-files.js";
import { writeDecisions, type DecidedLink } from "./decisions.js";
import { removeFile, replaceFile } from "./edits.js";
import {
  awaitsFiles,
  beginIndexRun,
  claimIndexRun,
  finishIndexRun,
  verifyIndexCapture,
} from "./index-run.js";
import { filesWithFacts } from "./fact-keys.js";
import { heldLinksOf } from "./held-links.js";
import { firstKey } from "./keys.js";
import {
  finishParsedFiles,
  keepParsedFiles,
  writeParsedFile,
} from "./parsed.js";
import * as reads from "./reads.js";
import { jsonColumn } from "./rows.js";
import {
  closeNumberedStore,
  commitWrites,
  fileNumber,
  statement,
  type NumberedStore,
} from "./store.js";
import { textColumn } from "./text.js";

/**
 * The store as the indexer's `GraphStorage`: each read is the read of the
 * same name. A run that writes a whole graph is told that nothing is stored
 * until it has written its files, also after one that was stopped: what that
 * one parsed answers others meanwhile.
 */
export function numberedStorage(store: NumberedStore): GraphStorage {
  let batching = false;
  /** The early files of this run, by path. */
  const early = new Set<string>();
  const claim = () => claimIndexRun(store);
  const commit = () => {
    if (!batching) commitWrites(store);
  };
  const write = (action: () => void) => {
    claim();
    action();
    commit();
  };
  const stored = <T>(nothing: T, answer: () => T): T =>
    awaitsFiles(store) ? nothing : answer();
  return {
    projectId: store.projectId,
    independentReads: true,
    holdLinksIn: (held) => {
      store.heldLinks = held;
      // A stopped run's analysed files are of no use without their links.
      store.readsAnalysed = false;
      // Nor is what it decided of files that it did not write.
      store.decided = undefined;
    },
    takeDecided: (...given) =>
      awaitsFiles(store) && takeDecided(store, ...given),
    decidedWritten: () => {
      const left = store.decided?.files.size;
      store.decided = undefined;
      if (left) throw Error(`The links of ${left} files were not written`);
    },
    files: () => stored([], () => reads.files(store)),
    getFile: (path) => stored(undefined, () => reads.getFile(store, path)),
    filesAt: (paths, linkKinds) =>
      stored([], () => reads.filesAt(store, paths, linkKinds)),
    factsTextAt: (paths) => stored([], () => reads.factsTextAt(store, paths)),
    lightFilesAt: (paths) => stored([], () => reads.lightFilesAt(store, paths)),
    resolutionFiles: (kinds, paths) =>
      stored([], () => reads.resolutionFiles(store, kinds, paths)),
    filesWithFacts: (module, keys) =>
      stored([], () => filesWithFacts(store, module, keys)),
    symbolsOfFiles: (paths) =>
      stored(new Map(), () => reads.symbolsOfFiles(store, paths)),
    fileSummaries: () => stored([], () => reads.fileSummaries(store)),
    failedFiles: () => stored([], () => reads.failedFiles(store)),
    isParseFailure: (path) =>
      stored(false, () => reads.isParseFailure(store, path)),
    findSymbols: (query) => stored([], () => reads.findSymbols(store, query)),
    symbolReferences: (ids) =>
      stored([], () => reads.symbolReferences(store, ids)),
    links: () => stored([], () => reads.links(store)),
    unresolved: () => stored([], () => reads.unresolved(store)),
    outgoing: (id, kind) => stored([], () => reads.outgoing(store, id, kind)),
    incoming: (id, kind) => stored([], () => reads.incoming(store, id, kind)),
    moduleLinks: (module) => stored([], () => reads.moduleLinks(store, module)),
    moduleInputLinks: (module) =>
      stored([], () => reads.moduleInputLinks(store, module)),
    moduleInputLinksAt: (module, paths) =>
      stored([], () => reads.moduleInputLinksAt(store, module, paths)),
    analysisLinks: (module) =>
      stored([], () => reads.analysisLinks(store, module)),
    analysisLinksAt: (module, paths) =>
      stored([], () => reads.analysisLinksAt(store, module, paths)),
    neighbourhood: (id, depth, kind) =>
      stored({ symbols: [], links: [] }, () =>
        reads.neighbourhood(store, id, depth, kind),
      ),
    counts: () => reads.counts(store),
    contexts: () => reads.contexts(store),
    writesWithoutLog: () => store.writesWithoutLog,
    writeMark: () => writeMark(store),
    pathsWrittenSince: (mark) => pathsWrittenSince(store, mark),

    unfinishedIndexRun: () => unfinishedIndexRun(store),
    beginIndexRun: () => {
      early.clear();
      return beginIndexRun(store);
    },
    indexedBefore: () => indexedBefore(store),
    completedAnalysis: () => completedAnalysis(store),
    verifyIndexCapture: (verify, goOn) =>
      verifyIndexCapture(store, verify, goOn),
    claimIndexRun: claim,
    writeBatch: async (action) => {
      if (batching) return await action();
      batching = true;
      let result;
      try {
        result = await action();
      } catch (error) {
        batching = false;
        try {
          commitWrites(store);
        } catch {
          // The action's own failure is reported.
        }
        throw error;
      }
      batching = false;
      commitWrites(store);
      return result;
    },
    replaceContexts: (files) => {
      writeContexts(store, files, claim);
      commit();
    },
    replaceFile: (file, parseFailed, isEarly) =>
      write(() => {
        store.pathWrites.push(file.path);
        count("store.filesWritten");
        if (!awaitsFiles(store)) replaceFile(store, file, parseFailed);
        else if (!isEarly) writeAnalysedFile(store, file, parseFailed);
        else {
          early.add(file.path);
          if (!hasParse(store, file)) writeParsedFile(store, file);
        }
      }),
    buildLinkIndexes: () => {
      if (!awaitsFiles(store)) return;
      write(() => {
        // What a stopped run parsed and this one did not.
        keepParsedFiles(store, ({ path }) => early.has(path));
        finishParsedFiles(store);
      });
    },
    finishFiles: () => {
      if (awaitsFiles(store)) write(() => finishAnalysedFiles(store));
    },
    removeFile: (path) =>
      write(() => {
        count("store.filesRemoved");
        removeFile(store, path);
      }),
    replaceAnalysis: (module, result, validated) => {
      const current = validated?.current ?? reads.analysisLinks(store, module);
      const desired =
        validated?.desired ??
        resolutionFacts(
          store.projectId,
          module,
          result,
          (path) => reads.getFile(store, path),
          reads.symbolReferences(store, referencedSymbols(result) ?? new Set()),
          current,
          (path) => cleanContext(store.db, path),
        );
      const wanted = byFile(desired);
      const before = byFile(current);
      for (const path of new Set([...before.keys(), ...wanted.keys()])) {
        const [old, now] = [before.get(path) ?? [], wanted.get(path) ?? []];
        if (
          heldLinksOf(store, fileNumber(store, path)!) ||
          !sameLinks(old, now)
        )
          write(() => decideFile(store, path, old, now));
      }
    },
    finishIndexRun: (incomplete, completed) =>
      finishIndexRun(store, incomplete, completed),
    close: () => closeNumberedStore(store),
  };
}

/** Whether a stopped run left this file as it would be parsed now. */
const hasParse = (store: NumberedStore, file: GraphFile): boolean =>
  !!statement(
    store,
    `SELECT 1 FROM parsed_file p JOIN file f ON f.id=p.id JOIN word m ON m.id=f.module
     WHERE f.path=? AND f.hash=? AND f.version=? AND m.text=?`,
  ).get(...[file.path, file.hash, file.version, file.module].map(textColumn));

function byFile(links: readonly GraphLink[]): Map<string, GraphLink[]> {
  const files = new Map<string, GraphLink[]>();
  for (const link of links) {
    const file = files.get(link.file);
    if (file) file.push(link);
    else files.set(link.file, [link]);
  }
  return files;
}
/** Writes one file's links as decided. `current` are all it has now. */
function decideFile(
  store: NumberedStore,
  path: string,
  current: readonly GraphLink[],
  desired: readonly GraphLink[],
): void {
  const file = fileNumber(store, path);
  const known = new Map(current.map((link) => [link.id, link]));
  const parsed = current.filter((link) => link.origin === "parse");
  const linkId = parsedLinkIds(store.projectId, desired[0]?.module ?? "", path);
  const positions = new Map(parsed.map((_, i) => [linkId(i), i]));
  /** The links whose data an earlier decision changed. */
  const changed = new Set(
    statement(store, "SELECT link FROM link_data WHERE link>=? AND link<?")
      .all(firstKey(file ?? 0), firstKey((file ?? 0) + 1))
      .map((row) => Number(row.link) - firstKey(file ?? 0)),
  );
  const held = heldLinksOf(store, file!);
  const analysed = statement(store, "SELECT data FROM link WHERE id=?");
  const analysedData = (position: number) =>
    held
      ? jsonColumn(held[position]!.data)
      : analysed.get(firstKey(file!) + position)!.data;
  const decided = desired
    .filter((link) => link.origin === "parse")
    .map((link): DecidedLink => {
      const position = positions.get(link.id)!;
      const own =
        (changed.has(position) || link.data !== known.get(link.id)!.data) &&
        analysedData(position) !== jsonColumn(link.data);
      const { data, ...targets } = link;
      return { ...targets, position, ...(own ? { data } : {}) };
    });
  const added = desired.filter((link) => link.origin === "analysis");
  writeDecisions(store, path, decided, added);
}
