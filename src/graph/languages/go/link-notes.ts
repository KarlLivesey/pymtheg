// SPDX-License-Identifier: MIT
import type {
  GraphFile,
  GraphSymbol,
  GraphLink,
  ProjectAnalysisContext,
} from "../../types.js";
import { fileSymbols } from "../../identity.js";
import { guard } from "../../kept-input.js";
import type { DependencySource } from "./dependency-table.js";
import type { OpenReason } from "./decision.js";
import { createGoResolver, runGoResolver } from "./resolve.js";
import type { UnresolvedReason } from "./unresolved-reason.js";
import type { ToolchainNote } from "./toolchain-route.js";

/** A link whose possible targets exceed the cap for its kind of decision. */
export interface Overflow {
  candidates: number;
  cap: number;
}
/** Facts about a parsed link that only whole-project resolution can establish. */
export interface LinkNote {
  overflow?: Overflow;
  /** Unresolved: its possible targets may omit the true one, or only one is right, for these reasons. */
  open?: OpenReason[];
  /** With `open`: the project targets it may have (unverified, never links). */
  targets?: string[];
  /** The call really is to a builtin (no package-level declaration shadows it). */
  builtin?: true;
  /** Failed (`invalid-code`): the code it needs is in these failed files. */
  invalid?: string[];
  /**
   * Unresolved, with a member selected on a value of a library type: the
   * member's declaring owner is not provable from the checkout (C-14).
   */
  library?: "library-member-unproven";
  /** Unresolved, with none of the notes above: why the call has no target. */
  unresolved?: UnresolvedReason;
  /** The call runs a func literal that its target function returned. */
  closure?: true;
  /** Decided by the toolchain route (see Decision.toolchain). */
  toolchain?: ToolchainNote;
}

/**
 * C-56a: a file's symbols as the notes pass names them: the ids the core
 * gives stored symbols (kind, identity, and the ordinal among symbols that
 * share both, by source order). C-56b: under the store's project id, so
 * they are the ids the store gives them, and both builds of the global
 * index name each declaration alike. The project id changes no output of
 * the pass: its notes are keyed by file and link index, never by an id.
 */
export function notesSymbols(
  projectId: string,
  file: Pick<GraphFile, "path" | "module" | "result">,
): GraphSymbol[] {
  const held = notesIds.get(file);
  if (held?.projectId === projectId) return held.symbols;
  const symbols = guard(fileSymbols(projectId, file));
  notesIds.set(file, { projectId, symbols });
  return symbols;
}
/**
 * C-56: a file record's notes symbols, kept while it is the same object
 * (a session's kept inputs hand an unchanged file over as it was), so a
 * run names only the files that changed and the kept implements key parts
 * (`implementsKey`) see the same symbol objects. Frozen under the tests.
 */
const notesIds = new WeakMap<
  Pick<GraphFile, "path" | "module" | "result">,
  { projectId: string; symbols: GraphSymbol[] }
>();
/**
 * Runs the same resolution over the symbols' notes ids (`notesSymbols`, C-56a)
 * to find links whose candidate sets exceed their cap. Used by `analyze`, the
 * only phase that may write link data, so the reason is recorded on the link
 * itself.
 */
/**
 * Test seam (C-56b review): when set, receives the symbols each notes pass
 * names, so a test can check through `analyze` that they carry the stored
 * ids. Unset in production.
 */
export const notesProbe: {
  symbols?: (symbols: readonly GraphSymbol[]) => void;
} = {};
export function linkNotes(
  context: ProjectAnalysisContext,
  moduleId: string,
  files: readonly GraphFile[],
  resolutionFiles?: ReadonlySet<string>,
  source?: DependencySource,
): Map<string, Map<number, LinkNote>> {
  const { projectId, contextFiles, kept, otherFiles = [], runState } = context;
  const symbols: GraphSymbol[] = [];
  const links: GraphLink[] = [];
  // C-56a: the symbols are named as the store names them (kind, identity
  // and ordinal; never a source offset), so moving code leaves ids as they
  // were. A body edit keeps every id outside the edited declaration, with
  // one exception: function-local types and anonymous structs are numbered
  // within the enclosing declaration's identity, so a new one in the first
  // of two `init` renumbers the second's. Inside the edited declaration, an
  // anonymous struct inserted above another renumbers the later one. Link
  // sources are keys of the same file's symbols.
  const ids = new Map<string, string>();
  const id = (path: string, key: string) => ids.get(`${path}\u0000${key}`)!;
  for (const file of files) {
    if (file.module !== moduleId || file.result.status === "failed") continue;
    for (const symbol of notesSymbols(projectId, file)) {
      ids.set(`${file.path}\u0000${symbol.key}`, symbol.id);
      symbols.push(symbol);
    }
    if (resolutionFiles && !resolutionFiles.has(file.path)) continue;
    file.result.links.forEach((link, index) =>
      links.push({
        ...link,
        id: `${file.path}\u0000${index}`,
        file: file.path,
        module: moduleId,
        origin: "parse",
        sourceId:
          link.sourceKey === null ? null : id(file.path, link.sourceKey),
        targetId: null,
        resolution: "unresolved",
        candidates: [],
        sourceStatus: file.result.status,
        targetStatus: null,
      }),
    );
  }
  notesProbe.symbols?.(symbols);
  const resolver = createGoResolver(
    moduleId,
    {
      projectId,
      // Other modules' files by path, as the resolution build is given
      // them: the directory facts, and with them the implements decisions'
      // key, are the same in both builds (resolve-implements.ts).
      files: [
        ...files,
        ...otherFiles.map(({ path, module }) => ({
          path,
          module,
          result: { status: "clean" as const, diagnostics: [], links: [] },
        })),
      ],
      contextFiles,
      symbols,
      links,
      ...(resolutionFiles ? { resolutionFiles } : {}),
      ...(runState ? { runState } : {}),
      // C-56: the notes build's own kept values.
      ...(kept
        ? {
            kept: {
              get: (name, key) => kept.get(`notes:${name}`, key),
              set: (name, key, value, options) =>
                kept.set(`notes:${name}`, key, value, options),
              take: (name, key) => kept.take(`notes:${name}`, key),
              release: () => kept.release(),
            },
          }
        : {}),
    },
    false,
    source,
  );
  runGoResolver(resolver, resolutionFiles ? undefined : context.linkProgress);
  const output = new Map<string, Map<number, LinkNote>>();
  const note = (linkId: string): LinkNote => {
    const split = linkId.lastIndexOf("\u0000");
    const path = linkId.slice(0, split);
    let group = output.get(path);
    if (!group) output.set(path, (group = new Map<number, LinkNote>()));
    const index = Number(linkId.slice(split + 1));
    let item = group.get(index);
    if (!item) group.set(index, (item = {}));
    return item;
  };
  for (const [linkId, overflow] of resolver.overflow)
    note(linkId).overflow = overflow;
  for (const linkId of resolver.builtins) note(linkId).builtin = true;
  for (const [linkId, reasons] of resolver.open) note(linkId).open = reasons;
  for (const [linkId, ids] of resolver.wouldBe) note(linkId).targets = ids;
  for (const [linkId, files] of resolver.invalid) note(linkId).invalid = files;
  for (const linkId of resolver.libraryMembers)
    note(linkId).library = "library-member-unproven";
  for (const [linkId, reason] of resolver.unresolved)
    note(linkId).unresolved = reason;
  for (const linkId of resolver.closures) note(linkId).closure = true;
  for (const [linkId, decided] of resolver.toolchain)
    note(linkId).toolchain = decided;
  return output;
}
