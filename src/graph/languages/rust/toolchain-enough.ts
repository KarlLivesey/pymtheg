// SPDX-License-Identifier: MIT
/**
 * No rule knows all that a build reads (toolchain-counted-files.ts): where
 * something fails in a run, one more has more files, and its list is the
 * project's from then on if less fails with it.
 */
import { hashParts } from "../../../shared/identity.js";
import type { runAnalyzer, RunControls } from "./toolchain.js";
import type { KeptList } from "./toolchain-counted-files.js";
import { keepList, keptList, type Counted } from "./toolchain-list.js";
import { endedFromOutside } from "./toolchain-roots.js";

type Run = Awaited<ReturnType<typeof runAnalyzer>>;
const EVERYTHING = "everything";
const SCRIPT = "script ";
const lacks = (failed: ReadonlySet<string>) =>
  failed.has(EVERYTHING) ? Infinity : failed.size;
/** The build scripts and macros that failed, and what else a run lacks; none
 * known where it was ended or never came to that. */
function failedIn(
  run: Awaited<ReturnType<typeof runAnalyzer>>,
): Set<string> | undefined {
  if ("unavailable" in run)
    return run.unfit && !endedFromOutside(run.unavailable)
      ? new Set([EVERYTHING, run.unavailable])
      : undefined;
  if (!("scip" in run)) return undefined;
  return new Set([
    ...run.partial,
    ...run.scriptGaps.map((gap) => SCRIPT + gap.package),
    ...Object.entries(run.withheld).map((each) => each.join(" ")),
    ...(run.expansions.failed ?? []).map((macro) => JSON.stringify(macro)),
  ]);
}

/** A run with the list that is kept, or the one more that it asks for. */
export async function runWithEnough<Key extends { counted: Counted }>(
  workDir: string,
  /** The tools: with others the wide list may be better. */
  tools: string,
  /** Whether a run may be started for it. */
  mayWiden: boolean,
  keyWith: (list: KeptList) => Promise<Key>,
  runOf: (
    base: Key,
    more: Pick<RunControls, "completing" | "fewerScripts">,
  ) => Promise<{ base: Key; run: Run }>,
): Promise<{ base: Key; run: Run }> {
  const list = await keptList(workDir);
  const first = await runOf(await keyWith(list), { completing: true });
  if ("declared" in first.run) {
    const declared = [...list.declared, ...first.run.declared];
    await keepList(workDir, { ...list, declared });
    return runOf(await keyWith({ ...list, declared }), {});
  }
  const failed = failedIn(first.run);
  if (!failed?.size || list.wide || !mayWiden) return first;
  const others = [...first.base.counted.files].flatMap(([path, state]) =>
    state.startsWith("captured") ? [] : [path],
  );
  const tried = hashParts(tools, ...others, ...failed);
  if (list.tried === tried) return first;
  const wide = { ...list, wide: true as const };
  const wider = await keyWith(wide);
  if (wider.counted.digest === first.base.counted.digest) return first;
  const onlyScripts = [...failed].every((each) => each.startsWith(SCRIPT));
  const second = await runOf(
    wider,
    onlyScripts ? { fewerScripts: failed.size } : {},
  );
  const still = "noBetter" in second.run ? failed : failedIn(second.run);
  if (still && lacks(still) < lacks(failed)) {
    await keepList(workDir, wide);
    return second;
  }
  if (still) await keepList(workDir, { ...list, tried });
  return first;
}
