// SPDX-License-Identifier: MIT
/**
 * A source-only pass over a whole project that holds, of all files at once,
 * only what other files read: symbols, imports, macros and the like. A file's
 * own links, most of a project's, are made, decided, written back and handed
 * over at its turn, and then let go.
 */
import { fileFacts, undecidedLinks } from "../../identity.js";
import type {
  AddedLink,
  AnalyzedFile,
  Json,
  LinkResolution,
  ParseResult,
  ProjectAnalysisContext,
} from "../../types.js";
import { resolveByTurn, type Turn } from "./analyze-and-resolve.js";
import { openDependencySources } from "./dependency-source.js";
import { decisionDigest } from "./incremental.js";
import {
  analysisInput,
  cratesOf,
  rootsOf,
  type RustAnalysisInput,
} from "./index-input.js";
import { remarkCallbacks, withRemarks } from "./index-remarks.js";
import { noRemarks } from "./kept-decisions.js";
import { linkOrder, pathOrder, symbolOrder } from "./order.js";
import { FILE_LOCAL_LINKS } from "./positions.js";
import type { RustDecisionScope } from "./resolve.js";

/** What a file's turn gives: its analysed record, unless it has none, and its decisions. */
export type TakeFile = (
  file: AnalyzedFile | undefined,
  path: string,
  decisions: { resolutions: LinkResolution[]; links: AddedLink[] },
) => void;

export function analyzeByTurn(
  {
    projectId,
    files: listed,
    contextFiles: contexts,
    dependencySources,
  }: Pick<
    RustAnalysisInput,
    "projectId" | "files" | "contextFiles" | "dependencySources"
  >,
  take: TakeFile,
  linkProgress?: ProjectAnalysisContext["linkProgress"],
): {
  cuts: number;
  decisionCuts: number;
  dependencyReads?: [string, string][];
} {
  const files = pathOrder(listed),
    contextFiles = pathOrder(contexts);
  const crates = cratesOf(contextFiles, files);
  const roots = rootsOf(crates);
  const reader = dependencySources
    ? openDependencySources(dependencySources)
    : undefined;
  /** The record the analysis starts from, with some of its links. */
  const input = (file: (typeof files)[number], result: ParseResult) =>
    file.result.status === "failed"
      ? result
      : analysisInput({ path: file.path, result }, roots).result;
  const sharedLinks = files.map(
    ({ result: { links } }) =>
      links.filter((link) => !FILE_LOCAL_LINKS.has(link.kind)).length,
  );
  const shared = files.map((file, i) =>
    input(file, {
      ...file.result,
      // The parser lists them first (parse.ts).
      links: file.result.links.slice(0, sharedLinks[i]),
    }),
  );
  const facts = files.map((file, i) =>
    fileFacts(projectId, { ...file, result: shared[i]! }),
  );
  const remarks = noRemarks();
  const decide: RustDecisionScope = {};

  function* turns(): Generator<Turn> {
    for (const [i, file] of files.entries()) {
      const result = shared[i]!,
        { symbols, links } = facts[i]!;
      const { links: drafts } = input(file, {
        ...file.result,
        symbols: [],
        links: file.result.links.slice(sharedLinks[i]),
      });
      const own = undecidedLinks(
        projectId,
        { path: file.path, module: file.module, status: result.status },
        drafts,
        new Map(symbols.map(({ key, id }) => [key, id])),
        links.length,
      );
      yield {
        symbols,
        shared: links,
        own,
        done: ({ resolutions, derived }) => {
          const all = [...links, ...own];
          let record: AnalyzedFile | undefined;
          if (result.status !== "failed") {
            const written = withRemarks(
              { ...result, links: [...result.links, ...drafts] },
              { symbols, links: all },
              remarks,
            );
            // Compared by a later scoped analysis with its own (scopedAnalysis).
            const decisions = decisionDigest(written, resolutions, derived);
            record = {
              path: file.path,
              result: {
                ...written,
                data: { ...(written.data as Record<string, Json>), decisions },
              },
            };
          }
          take(record, file.path, { resolutions, links: derived });
          for (const { id } of all) {
            remarks.unknown.delete(id);
            remarks.conditions.delete(id);
            remarks.notes.delete(id);
            remarks.assumedScope.delete(id);
          }
        },
      };
    }
  }
  resolveByTurn(
    [
      {
        projectId,
        files: files.map((file, i) => ({ ...file, result: shared[i]! })),
        linkProgress,
        contextFiles,
        crates,
        ...(reader ? { dependencyReader: reader } : {}),
        symbols: symbolOrder(facts.flatMap((fact) => fact.symbols)),
        links: linkOrder(facts.flatMap((fact) => fact.links)),
      },
      ...remarkCallbacks(remarks),
      undefined,
      decide,
    ],
    turns(),
    files.reduce((sum, { result }) => sum + result.links.length, 0),
  );
  return {
    cuts: decide.runCuts ?? 0,
    decisionCuts: decide.decisionCuts ?? 0,
    ...(reader ? { dependencyReads: [...reader.reads] } : {}),
  };
}
