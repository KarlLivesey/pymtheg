// SPDX-License-Identifier: MIT
// The module's warm-up (LanguageModule.warm): an idle session builds each
// project's program from the stored index and keeps what a first scoped
// analysis would have kept, so the session's first edit reuses parsed and
// bound files instead of parsing the whole project.
import ts from "typescript";
import type { WarmContext } from "../../types.js";
import {
  MODULE_VERSION,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import {
  KEPT_PARSES,
  LIBRARY_FILES,
  MODEL_MEMO,
  MODEL_MEMO_BYTES,
  readable,
} from "./module.js";
import {
  keptLibraryFiles,
  libraryFilesFor,
  projectModel,
  releaseLibraryFiles,
  toVirtual,
} from "./project.js";
import {
  KEPT_PARSE_BYTES,
  KEPT_PARSE_BYTES_PER_CHARACTER,
  libraryFilesKey,
} from "./project-parses.js";
import type { ProjectGroup } from "./project.js";

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Files a program asks for between two checks of the warm-up's signal. */
const CHECK_EVERY = 256;
/**
 * The host, checking the signal as the program asks for files: a program
 * over a large project is one synchronous build, which a check inside it
 * stops (the build throws, and the warm-up keeps nothing).
 */
function checked(host: ts.CompilerHost, signal: AbortSignal): ts.CompilerHost {
  const getSourceFile = host.getSourceFile.bind(host);
  let asked = 0;
  host.getSourceFile = (...args) => {
    if (++asked % CHECK_EVERY === 0) signal.throwIfAborted();
    return getSourceFile(...args);
  };
  return host;
}

/**
 * Builds and binds each project's program, as the session program of a
 * scoped analysis is built, recording the files it parses. Kept parses are
 * matched by text when reused, so files edited meanwhile are parsed again.
 * Between programs it yields and stops at the signal, and it stops before a
 * program that would take what it holds past what a first edit keeps.
 */
export async function warmTypeScript(
  context: WarmContext,
  hooks: TypeScriptModuleOptions,
): Promise<void> {
  const { kept, signal } = context;
  if (kept.get(KEPT_PARSES, MODULE_VERSION)) return;
  try {
    const model = projectModel(
      context.files.filter(readable),
      context.contextFiles,
      context.dependencyInputs,
      hooks.programCharacters,
      undefined,
      { previous: undefined },
      { kept: undefined },
    );
    const characters = new Map(
      context.files.map((file) => [toVirtual(file.path), file.text.length]),
    );
    const sizeOf = (group: ProjectGroup) =>
      group.roots.reduce((sum, root) => sum + (characters.get(root) ?? 0), 0) *
      KEPT_PARSE_BYTES_PER_CHARACTER;
    // It keeps no more than a first edit would: the parses of one program,
    // the largest (a first edit in it keeps them), within their bound. It
    // builds programs largest first and stops before one that would take
    // what it holds past that; while it builds, it holds one program more.
    const groups = model.groups
      .filter((group) => group.roots.length)
      .sort((a, b) => sizeOf(b) - sizeOf(a));
    const bound = Math.min(
      KEPT_PARSE_BYTES,
      groups.length ? sizeOf(groups[0]!) : 0,
    );
    for (const group of groups) {
      await yieldTurn();
      signal.throwIfAborted();
      if (model.recordedBytes() + sizeOf(group) > bound) break;
      libraryFilesFor(libraryFilesKey(group));
      const program = ts.createProgram({
        rootNames: group.roots.filter(
          (root) => !model.parseFailures.has(root.slice(1)),
        ),
        options: group.options,
        host: checked(model.host(group), signal),
        ...(group.references?.length
          ? { projectReferences: group.references }
          : {}),
      });
      // Binding happens when the checker is made: the kept files are bound.
      program.getTypeChecker();
    }
    signal.throwIfAborted();
    const memo = model.memo;
    if (memo && memo.bytes <= MODEL_MEMO_BYTES)
      kept.set(MODEL_MEMO, MODULE_VERSION, memo);
    const parses = model.keptParses();
    if (parses) kept.set(KEPT_PARSES, MODULE_VERSION, parses);
    const libraries = keptLibraryFiles();
    if (libraries) kept.set(LIBRARY_FILES, MODULE_VERSION, libraries);
  } catch (error) {
    releaseLibraryFiles();
    throw error;
  }
}
