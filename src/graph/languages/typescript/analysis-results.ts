// SPDX-License-Identifier: MIT
import type {
  Diagnostic,
  Json,
  LibraryTarget,
  LinkDraft,
  ParseResult,
} from "../../types.js";
import { unbuiltEntryAssumption } from "./entry-build.js";
import { type Convention, conventionAssumptions } from "./entry-convention.js";
import type { TargetFact } from "./extract.js";
import { libraryKey } from "./library.js";

/** Every assumption an unbuilt workspace entry can rest on (C-25, C-46). */
const unbuiltAssumptions = new Set([
  unbuiltEntryAssumption,
  ...Object.values(conventionAssumptions),
]);
/** The assumption a projected entry rests on: its convention, or C-25's. */
const entryAssumption = (entry: { proof?: string } | undefined) =>
  conventionAssumptions[entry?.proof as Convention] ?? unbuiltEntryAssumption;

/**
 * `data.assumes`: the assumptions a link's facts rest on, as a sorted array
 * of unique names (absent when there are none). `bundler-require`: a free
 * `require`/`module` in an ES module read as the loader. `no-unseen-declarations`:
 * the link's project contains a file the parser could not fully read, and
 * the facts hold provided that unread text declares nothing that changes them.
 */
export function assume(data: { [key: string]: Json }, ...names: string[]) {
  const all = new Set<string>([
    ...((Array.isArray(data.assumes) ? data.assumes : []) as string[]),
    ...names,
  ]);
  if (all.size) data.assumes = [...all].sort();
}

/** A link's comparable outcome: its target set and reason. */
const outcomeOf = (link: LinkDraft): string => {
  const data = (link.data ?? {}) as {
    targets?: TargetFact[];
    libraryFacts?: LibraryTarget[];
    reason?: string;
  };
  const targets = (data.targets ?? [])
    .map((target) => `${target.file}\0${target.key}`)
    .sort();
  return JSON.stringify([
    targets,
    data.libraryFacts?.map(libraryKey).sort(),
    data.reason ?? null,
  ]);
};
const siteOf = (link: LinkDraft) =>
  `${link.kind}\0${link.range.start}\0${link.range.end}`;

/**
 * Indexes of the links in `normal` whose outcome is not reproduced at the
 * same site in the neutral analysis (or there is none). Structural
 * `contains` links come from the parse alone and are not compared.
 */
export function differing(normal: ParseResult, neutral: ParseResult): Set<number> {
  const outcomes = new Map<string, Set<string>>();
  if (neutral.status !== "failed")
    for (const link of neutral.links) {
      const site = siteOf(link);
      const known = outcomes.get(site) ?? new Set<string>();
      known.add(outcomeOf(link));
      outcomes.set(site, known);
    }
  const marks = new Set<number>();
  normal.links.forEach((link, index) => {
    if (link.kind === "contains") return;
    if (!outcomes.get(siteOf(link))?.has(outcomeOf(link))) marks.add(index);
  });
  return marks;
}

/** Flags the links that rest on the bundler assumption. */
export function labelled(
  result: ParseResult,
  assumed: ReadonlySet<number>,
): ParseResult {
  if (!assumed.size) return result;
  const links = result.links.map((link, index) => {
    if (!assumed.has(index)) return link;
    const data = { ...((link.data ?? {}) as { [key: string]: Json }) };
    assume(data, "bundler-require");
    return { ...link, data };
  });
  return { ...result, links };
}

/** A projected source can change even unrelated compiler answers, through
 * ambient declarations or receiver types. Keep existing answers and mark
 * new answers, including ones whose target lies beyond the entry package. */
export function withWorkspaceAssumptions(
  projected: ParseResult,
  plain: ParseResult,
): ParseResult {
  if (plain.status === "failed" || projected.status === "failed") return plain;
  const key = (link: LinkDraft) =>
    JSON.stringify([link.sourceKey, siteOf(link), link.targetName]);
  const existing = new Map(plain.links.map((link) => [key(link), link]));
  return {
    ...projected,
    links: projected.links.map((link) => {
      if (link.kind === "contains") return link;
      const previous = existing.get(key(link));
      const data = { ...((link.data ?? {}) as { [key: string]: Json }) };
      const entry = data.unbuiltEntry as
        | { assumed?: true; proof?: string }
        | undefined;
      const changed = !previous || outcomeOf(previous) !== outcomeOf(link);
      const before = previous?.data as
        | {
            reason?: string;
            targets?: TargetFact[];
            libraryFacts?: LibraryTarget[];
          }
        | undefined;
      if (previous && before?.reason === "invalid-code") return previous;
      if (
        previous &&
        before &&
        !before.reason &&
        (before.targets?.length || before.libraryFacts?.length) &&
        (changed || entry?.assumed)
      )
        return previous;
      // The same outcome with library facts that differ elsewhere (Puppeteer's
      // `mime`: the same version at another install location, reached from
      // the routed source): the facts without the route stand (C-46 review 6).
      if (
        previous &&
        !changed &&
        !entry?.assumed &&
        JSON.stringify(before?.libraryFacts ?? null) !==
          JSON.stringify(data.libraryFacts ?? null)
      )
        return previous;
      if (changed || entry?.assumed) {
        if (!entry?.assumed) {
          if (previous) return previous;
          delete data.targets;
          delete data.libraryFacts;
          delete data.mergedGlobal;
          data.reason = "workspace-build-output-missing";
          return { ...link, data };
        }
        assume(data, entryAssumption(entry));
        return { ...link, data };
      }
      return link;
    }),
  };
}

export const failed = (message: string): ParseResult => ({
  status: "failed",
  diagnostics: [{ message }],
  symbols: [],
  links: [],
});

/**
 * Merges one file's results from equally ranked configs, independent of
 * their order: nothing comes from "the first" variant. Every field is either
 * identical across the variants, a sorted union, or listed per config:
 * - symbols, and each link's kind, range, source and name, must be
 *   identical (otherwise the file fails);
 * - targets: the sorted union; reason: none if no variant has one (two or
 *   more targets are candidates), the one reason if every variant gives it
 *   with the same targets, otherwise `ambiguous-project` with `tiedReasons`;
 *   `assumes`: the union;
 * - any other link or file field that differs: per config in `byProject`;
 * - a variant that failed (`invalid-code`) makes the link failed, with the
 *   union of causes and no target from the other variants;
 * - diagnostics: the sorted union; status: the weakest.
 */
export function mergeTied(
  variants: ParseResult[],
  configs: (string | null)[],
): ParseResult {
  const names = configs.map((config) => config ?? "(inferred)");
  const projects = [...configs].sort((a, b) =>
    (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0,
  );
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const byKey = <T>(entries: [string, T][]) =>
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (variants.some((variant) => variant.status === "failed")) {
    // The weakest: a failure, its diagnostics the sorted union.
    const diagnostics = byKey(
      variants
        .filter((variant) => variant.status === "failed")
        .flatMap((variant) => variant.diagnostics)
        .map((d): [string, Diagnostic] => [JSON.stringify(d), d]),
    );
    const merged: ParseResult & { failureKind?: "transient" } = {
      status: "failed",
      diagnostics: [...new Map(diagnostics).values()],
      symbols: [],
      links: [],
    };
    // A failure that is transient in any config (an internal error or an
    // environment limit) makes the merged failure transient: it is retried,
    // never cached as content, even if another config failed on content
    // (the retry finds that content failure again).
    if (
      variants.some(
        (variant) =>
          (variant as { failureKind?: string }).failureKind === "transient",
      )
    )
      merged.failureKind = "transient";
    return merged;
  }
  /** Fields identical everywhere kept; differing ones listed per config. */
  const mergeFields = (
    datas: { [key: string]: Json }[],
    skip: readonly string[],
  ): { [key: string]: Json } => {
    const merged: { [key: string]: Json } = {};
    const byProject: { [key: string]: { [key: string]: Json } } = {};
    const keys = [...new Set(datas.flatMap((data) => Object.keys(data)))]
      .filter((key) => !skip.includes(key))
      .sort();
    for (const key of keys) {
      if (datas.every((data) => same(data[key], datas[0]![key]))) {
        if (datas[0]![key] !== undefined) merged[key] = datas[0]![key]!;
      } else
        datas.forEach((data, at) => {
          const entry = (byProject[names[at]!] ??= {});
          if (data[key] !== undefined) entry[key] = data[key]!;
        });
    }
    const listed = byKey(Object.entries(byProject));
    if (listed.length) merged.byProject = Object.fromEntries(listed);
    return merged;
  };
  const shape = (link: LinkDraft) =>
    JSON.stringify([link.kind, link.range, link.sourceKey, link.targetName]);
  if (
    variants.some(
      (variant) =>
        !same(variant.symbols, variants[0]!.symbols) ||
        variant.links.length !== variants[0]!.links.length ||
        variant.links.some(
          (link, index) => shape(link) !== shape(variants[0]!.links[index]!),
        ),
    )
  )
    return failed(
      `Equally ranked configs ${projects.join(", ")} produced different structure for this file`,
    );
  const links = variants[0]!.links.map((link, index) => {
    const datas = variants.map(
      (variant) =>
        (variant.links[index]!.data ?? {}) as { [key: string]: Json },
    );
    if (datas.every((data) => same(data, datas[0]))) return link;
    // A failed dependency is the weakest: if any variant failed, the merged
    // link has failed, with the union of causes and no target from others.
    if (datas.some((data) => data.reason === "invalid-code")) {
      const causes = new Set<string>();
      const vias = new Set<string>();
      for (const data of datas) {
        const cause = (data.cause ?? {}) as {
          file?: string;
          files?: string[];
          via?: string;
        };
        if (cause.file) causes.add(cause.file);
        for (const file of cause.files ?? []) causes.add(file);
        if (cause.via) vias.add(cause.via);
      }
      const merged = mergeFields(datas, [
        "targets",
        "libraryFacts",
        "reason",
        "assumes",
        "cause",
        "mergedGlobal",
      ]);
      merged.reason = "invalid-code";
      const list = [...causes].sort();
      merged.cause = {
        ...(list.length === 1 ? { file: list[0]! } : { files: list }),
        ...(vias.size ? { via: [...vias].sort().join("; ") } : {}),
      };
      merged.projects = [...projects];
      return { ...link, data: merged };
    }
    const keyed = (data: { [key: string]: Json }) =>
      [
        ...((data.targets ?? []) as unknown as TargetFact[]).map(
          (t) => `${t.file}\0${t.key}`,
        ),
        ...((data.libraryFacts ?? []) as unknown as LibraryTarget[]).map(
          libraryKey,
        ),
      ].sort();
    const targets = new Map<string, TargetFact>();
    const libraries = new Map<string, LibraryTarget>();
    for (const data of datas)
      for (const target of (data.targets ?? []) as unknown as TargetFact[])
        targets.set(`${target.file}\0${target.key}`, { ...target });
    for (const data of datas)
      for (const target of (data.libraryFacts ??
        []) as unknown as LibraryTarget[])
        libraries.set(libraryKey(target), target);
    const reasons = [
      ...new Set(
        datas
          .map((data) => data.reason as string | undefined)
          .filter((r): r is string => !!r),
      ),
    ].sort();
    const sameTargets = datas.every((data) =>
      same(keyed(data), keyed(datas[0]!)),
    );
    const merged = mergeFields(datas, [
      "targets",
      "libraryFacts",
      "reason",
      "assumes",
      // Decided below, for the link as a whole, never per program.
      "mergedGlobal",
    ]);
    if (targets.size)
      merged.targets = byKey([...targets.entries()]).map(([, t]) => ({
        ...t,
      }));
    if (!reasons.length && libraries.size)
      merged.libraryFacts = byKey([...libraries.entries()]).map(
        ([, target]) => ({ ...target }),
      );
    if (reasons.length) {
      const everyVariantSame =
        sameTargets &&
        reasons.length === 1 &&
        datas.every((data) => data.reason === reasons[0]);
      merged.reason = everyVariantSame ? reasons[0]! : "ambiguous-project";
      if (!everyVariantSame) merged.tiedReasons = reasons;
    }
    if (!sameTargets || reasons.length) merged.projects = [...projects];
    // C-42: one merged global only when every program gives the same set
    // and marks it; a program that does not mark it leaves no mark
    // anywhere in the stored data, `byProject` included (review round 3).
    if (
      sameTargets &&
      !reasons.length &&
      datas.every((data) => data.mergedGlobal === true)
    )
      merged.mergedGlobal = true;
    assume(
      merged,
      ...datas.flatMap(
        (data) => (Array.isArray(data.assumes) ? data.assumes : []) as string[],
      ),
    );
    const assumptions = merged.assumes as string[] | undefined;
    if (assumptions?.some((name) => unbuiltAssumptions.has(name))) {
      const entries = new Map(
        datas
          .filter((data) =>
            (data.assumes as string[] | undefined)?.some((name) =>
              unbuiltAssumptions.has(name),
            ),
          )
          .map((data) => [
            JSON.stringify(data.unbuiltEntry),
            data.unbuiltEntry,
          ]),
      );
      if (entries.size === 1)
        merged.unbuiltEntry = entries.values().next().value!;
      else {
        delete merged.unbuiltEntry;
        delete merged.targets;
        delete merged.libraryFacts;
        delete merged.mergedGlobal;
        merged.reason = "ambiguous-project";
        merged.assumes = assumptions.filter(
          (name) => !unbuiltAssumptions.has(name),
        );
      }
    }
    return { ...link, data: merged };
  });
  const diagnostics = [
    ...new Map(
      byKey(
        variants
          .flatMap((variant) => variant.diagnostics)
          .map((d): [string, Diagnostic] => [JSON.stringify(d), d]),
      ),
    ).values(),
  ];
  // A tie has no single owner: `projects` lists them; `project` is absent.
  const data = mergeFields(
    variants.map((variant) => (variant.data ?? {}) as { [key: string]: Json }),
    ["project"],
  );
  data.projects = [...projects];
  return {
    status: variants.some((variant) => variant.status === "partial")
      ? "partial"
      : "clean",
    diagnostics,
    symbols: variants[0]!.symbols,
    links,
    data,
  };
}
