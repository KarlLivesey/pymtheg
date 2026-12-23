// SPDX-License-Identifier: MIT
import type {
  GraphFile,
  GraphSymbol,
  GraphLink,
  ProjectAnalysisContext,
  ResolutionResult,
} from "../../types.js";
import { fileSymbols, parsedLinkIds } from "../../identity.js";
import { guard } from "../../kept-input.js";
import type { DependencySource } from "./dependency-table.js";
import type { OpenReason } from "./decision.js";
import {
  createGoResolver,
  finishGoResolver,
  type GoResolver,
  startGoResolver,
} from "./resolve.js";
import { implementersByFile } from "./resolve-implements.js";
import { synchronousStretch } from "../../sections.js";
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
 * C-56a: a file's symbols as the resolver names them: the ids the core gives
 * stored symbols (kind, identity, and the ordinal among symbols that share
 * both, by source order), under the store's project id (C-56b), so the
 * resolution made here names the symbols the store will hold.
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
 * Test seam (C-56b review): when set, receives the symbols each pass
 * names, so a test can check through `analyze` that they carry the stored
 * ids. Unset in production.
 */
export const notesProbe: {
  symbols?: (symbols: readonly GraphSymbol[]) => void;
} = {};
/**
 * The module's one resolution (of `resolutionFiles`, or of every file), made
 * from the records `analyze` is about to return: what it says about each link
 * by file and link index, for the link's data, and the resolution itself for
 * the indexer to store. The resolver reads nothing the notes add.
 */
export async function resolveWithNotes(
  context: ProjectAnalysisContext,
  moduleId: string,
  files: readonly GraphFile[],
  resolutionFiles?: Set<string>,
  source?: DependencySource,
  /**
   * Told what the types of each file implement. Answers with the files
   * outside `resolutionFiles` for which that has changed: they join it.
   */
  implementersFound?: (
    found: ReadonlyMap<string, string>,
  ) => Promise<readonly GraphFile[]>,
): Promise<Resolved> {
  // Long synchronous work, but for the records read in between (C-50).
  const { resolver, linksOf, decisions } = synchronousStretch(() => {
    const made = resolverOf(context, moduleId, files, resolutionFiles, source);
    return { ...made, decisions: startGoResolver(made.resolver) };
  });
  const found = implementersByFile(resolver, decisions);
  for (const file of (await implementersFound?.(found)) ?? []) {
    resolutionFiles?.add(file.path);
    (resolver.context.links as GraphLink[]).push(...linksOf(file));
  }
  return synchronousStretch(() =>
    withNotes(
      context.projectId,
      resolver,
      finishGoResolver(
        resolver,
        decisions,
        resolutionFiles ? undefined : context.linkProgress,
      ),
    ),
  );
}

/** The resolver over these files, with the links of those it is to decide. */
function resolverOf(
  context: ProjectAnalysisContext,
  moduleId: string,
  files: readonly GraphFile[],
  resolutionFiles: Set<string> | undefined,
  source: DependencySource | undefined,
) {
  const { projectId, contextFiles, kept, otherFiles = [] } = context;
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
  const linksOf = (file: GraphFile) =>
    file.result.links.map(
      (link, index): GraphLink => ({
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
  for (const file of files) {
    if (file.module !== moduleId || file.result.status === "failed") continue;
    for (const symbol of notesSymbols(projectId, file)) {
      ids.set(`${file.path}\u0000${symbol.key}`, symbol.id);
      symbols.push(symbol);
    }
    if (!resolutionFiles || resolutionFiles.has(file.path))
      for (const link of linksOf(file)) links.push(link);
  }
  notesProbe.symbols?.(symbols);
  const resolver = createGoResolver(
    moduleId,
    {
      projectId,
      // Other modules' files by path, for the directory facts.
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
      ...(kept ? { kept } : {}),
    },
    false,
    source,
  );
  return { resolver, linksOf };
}

interface Resolved {
  notes: Map<string, Map<number, LinkNote>>;
  resolution: ResolutionResult;
}
/** The decisions under the links' stored ids, and what each says of its link. */
function withNotes(
  projectId: string,
  resolver: GoResolver,
  decided: ResolutionResult,
): Resolved {
  const { moduleId } = resolver;
  const output = new Map<string, Map<number, LinkNote>>();
  const place = (linkId: string): [path: string, index: number] => {
    const split = linkId.lastIndexOf("\u0000");
    return [linkId.slice(0, split), Number(linkId.slice(split + 1))];
  };
  const note = (linkId: string): LinkNote => {
    const [path, index] = place(linkId);
    let group = output.get(path);
    if (!group) output.set(path, (group = new Map<number, LinkNote>()));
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
  for (const [linkId, record] of resolver.toolchain)
    note(linkId).toolchain = record;
  const storedIds = new Map<string, (index: number) => string>();
  for (const resolution of decided.resolutions) {
    const [path, index] = place(resolution.linkId);
    let idOf = storedIds.get(path);
    if (!idOf)
      storedIds.set(path, (idOf = parsedLinkIds(projectId, moduleId, path)));
    resolution.linkId = idOf(index);
  }
  return { notes: output, resolution: decided };
}
