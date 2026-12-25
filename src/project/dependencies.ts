// SPDX-License-Identifier: MIT
// Which of a project's declared packages are not downloaded, found from the
// project's own lockfiles and manifests and the place each language's tool
// keeps them (node_modules, Go's module cache, Cargo's crate cache), and the
// project's own command that would download them. Nothing here runs a
// program or writes a file.
import { excludedDirectories, walkFiles } from "../graph/indexer-capture.js";
import type { Checkout } from "./repository-programs.js";

export type DependencyLanguage = "rust" | "go" | "typescript";

/** One install root whose declared packages are not all downloaded. */
export interface DependencyGap {
  language: DependencyLanguage;
  /** The folder the command runs in, checkout-relative ("." for the root). */
  directory: string;
  /** Names of the packages that are not downloaded, sorted. */
  missing: string[];
  /** How many packages were checked. */
  checked: number;
  /** The project's own command, run in `directory` ("yes"). */
  command: string;
  /** What that command writes, in plain words. */
  writes: string;
  /**
   * What a download from a temporary copy of the manifests writes ("temp
   * copy": the project is never written); absent where the language's tool
   * cannot make packages visible without writing into the project.
   */
  tempCopy?: string;
  /** The command's program, when it is not installed (outside the project). */
  notInstalled?: string;
}

/**
 * Every install root with packages that are not downloaded. `paths` are the
 * files an index reads, when a walk already listed them (a graph command's
 * inventory); otherwise they are walked here.
 */
export async function dependencyGaps(
  checkout: Checkout,
  paths?: readonly string[],
): Promise<DependencyGap[]> {
  const { root } = checkout;
  paths ??= await walkedFiles(root);
  const [{ cargoGaps }, { goGaps }, { nodeGaps }] = await Promise.all([
    import("../graph/languages/rust/dependency-check.js"),
    import("../graph/languages/go/dependency-check.js"),
    import("../graph/languages/typescript/dependency-check.js"),
  ]);
  const gaps = [
    ...(await cargoGaps(root, paths)),
    ...goGaps(root, paths),
    ...nodeGaps(root, paths),
  ];
  const { toolOnPath } = await import("./repository-programs.js");
  const found = gaps.filter((gap) => gap.missing.length > 0);
  // "yes" runs only the project's own tool: say up front when it is absent.
  for (const gap of found) {
    const name = gap.command.split(" ")[0]!;
    if (!toolOnPath(name, checkout)) gap.notInstalled = name;
  }
  return found;
}

/** The files an index reads: Git's ignore rules and graph.exclude apply. */
export async function walkedFiles(root: string): Promise<string[]> {
  const { projectSourceFilter } = await import("../graph/commands-settings.js");
  const filter = await projectSourceFilter(root);
  return walkFiles(root, excludedDirectories(), { filter });
}

/** "xyz, abc (+N more)": the first few names. */
export function packageList(names: readonly string[], shown = 5): string {
  const head = names.slice(0, shown).join(", ");
  return names.length > shown
    ? `${head} (+${names.length - shown} more)`
    : head;
}

const where = (gap: DependencyGap) =>
  gap.directory === "." ? "the project" : `${gap.directory}/`;

/**
 * The index result's warning: what is missing and what each answer does.
 * On a checkout this machine does not trust no package manager runs, so
 * the warning says that and how to trust it instead of offering "yes".
 */
export function dependencyWarning(
  gaps: readonly DependencyGap[],
  trusted = true,
): {
  code: string;
  message: string;
  files: string[];
  incomplete: true;
} {
  const untrusted = "not run, this checkout is not trusted on this machine; ";
  const parts = gaps.map(
    (gap) =>
      `${gap.language} in ${where(gap)}: these packages aren't downloaded: ${packageList(gap.missing)}. ` +
      (!trusted
        ? `yes: ${untrusted}`
        : gap.notInstalled
          ? `yes: not possible here, ${gap.notInstalled} is not installed; `
          : `yes: runs \`${gap.command}\` in ${where(gap)} and writes ${gap.writes}; `) +
      (!gap.tempCopy
        ? "temp copy: not available here; "
        : // Rust's temp copy is the index's own fetch, on a copy of the manifests.
          trusted || gap.language === "rust"
          ? `temp copy: downloads into ${gap.tempCopy}, the project is unchanged; `
          : `temp copy: ${untrusted}`) +
      "no: nothing is downloaded, and links into these packages stay unresolved.",
  );
  if (!trusted)
    parts.push(
      "To let the project's own commands download them, trust this checkout: pymtheg trust --revoke, then pymtheg init --trust.",
    );
  // Links into the missing packages stay unresolved.
  return {
    code: "dependencies-missing",
    message: parts.join(" "),
    files: [],
    incomplete: true,
  };
}
