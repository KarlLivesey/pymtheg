// SPDX-License-Identifier: MIT
import type { FrozenEntity, PlanItem } from "./schema.js";
import type { SourceCatalogue } from "../shared/source-contracts.js";
import { sourceExpectationHash } from "./source-contracts.js";
import type { z } from "zod";
import type { workIssueSchema } from "./schema.js";

const partOf = (id: string) => id.slice(id.lastIndexOf("#") + 1);
const fileOf = (id: string) => id.slice("source:".length, id.lastIndexOf("#"));

/** Compare recorded expectations with current source without acknowledging changes. */
export function sourcePlanningIssues(
  plans: {
    entity: FrozenEntity;
    record: PlanItem;
    origin: "authored" | "imported";
  }[],
  current: SourceCatalogue | { unavailable: string },
  options: { inspectedFiles?: ReadonlySet<string>; maxIssues?: number } = {},
): z.infer<typeof workIssueSchema>[] {
  const issues: z.infer<typeof workIssueSchema>[] = [];
  const entries = new Map<string, SourceCatalogue["entries"][number]>(
    "unavailable" in current
      ? []
      : current.entries.map((entry) => [entry.id, entry]),
  );
  const seenIssues = new Set<string>();
  const within = (id: string) =>
    !options.inspectedFiles ||
    options.inspectedFiles.has(id.slice("source:".length, id.lastIndexOf("#")));
  function* comparisons() {
    for (const plan of plans) {
      const links = plan.record.links.filter((link) =>
        link.target.startsWith("source:"),
      );
      if (
        plan.record.sourceRoots &&
        links.every((link) => plan.record.sourceRoots?.[link.target])
      ) {
        for (const link of links) {
          const root = plan.record.sourceRoots[link.target]!;
          const expectations = Object.fromEntries(
            Object.entries(root.expectations).filter(([id]) => within(id)),
          );
          if (!Object.keys(expectations).length && !within(link.target))
            continue;
          yield {
            ...plan,
            record: {
              ...plan.record,
              links: [link],
              sourceExpectations: expectations,
            },
            precise: root.precise,
          };
        }
      } else yield { ...plan, precise: !plan.record.sourceRoots };
    }
  }
  for (const { entity, record, origin, precise } of comparisons()) {
    if (issues.length >= (options.maxIssues ?? Infinity)) break;
    const links = record.links.filter((link) =>
      link.target.startsWith("source:"),
    );
    if (!links.length) continue;
    const add = (
      kind: z.infer<typeof workIssueSchema>["kind"],
      message: string,
      target = links[0]!.target,
      brief?: string,
    ) => {
      const key = [entity.id, kind, target, message].join("\0");
      if (
        !seenIssues.has(key) &&
        issues.length < (options.maxIssues ?? Infinity)
      ) {
        seenIssues.add(key);
        issues.push({
          id: entity.id,
          kind,
          origin,
          message,
          ...(brief && { brief }),
          target,
        });
      }
    };
    if (!precise)
      add(
        "unknown-link-review",
        "This older plan has conservative dependency attribution. Its recorded expectations are retained; review the remaining source components to establish precise ownership.",
        undefined,
        "what each of its links rests on is not known exactly",
      );
    if ("unavailable" in current) {
      add(
        "unknown-link-review",
        `Current source could not be checked: ${current.unavailable.replace(/[.]+$/, "")}. The captured contract remains available.`,
        undefined,
        "the design it is linked to could not be checked",
      );
      continue;
    }
    const expectations = record.sourceExpectations ?? {};
    const directTargets = new Set(links.map((link) => link.target));
    const unavailableRoot = links.some((link) => !entries.has(link.target));
    /** What it is linked to is gone, or the file of what that rested on; else
     * all that is known is that nothing it is linked to uses it. */
    const notFound = (id: string, part: string, file: string) => {
      const gone = `${part} of ${file}, which is not there any more`;
      if (directTargets.has(id)) return `is linked to ${gone}`;
      if (current.missingFiles?.includes(file)) return `rested on ${gone}`;
      const [only, another] = links;
      return precise && !unavailableRoot && !another
        ? `is linked to ${partOf(only!.target)}, which no longer uses ${part} of ${file}`
        : `nothing it is linked to uses ${part} of ${file}`;
    };
    const isUnread = (file: string) =>
      !current.missingFiles?.includes(file) &&
      (current.incompleteFiles.includes(file) ||
        current.diagnostics.some((d) => d.file === file));
    /** One of its designs that was not checked whole: what that uses, nobody
     * knows. */
    const unsure = links.find(({ target }) => {
      const entry = entries.get(target);
      return entry ? entry.modelStatus !== "checked" : isUnread(fileOf(target));
    })?.target;
    const inPart = (id: string) =>
      `the design ${fileOf(id)} could not be checked in full, in ${partOf(id)}`;
    if (!Object.keys(expectations).length) {
      add(
        "unknown-link-review",
        "This source link has no captured expectation. Review the current source and save the plan.",
        undefined,
        "nothing is kept to compare its link with",
      );
      continue;
    }
    for (const [id, expected] of Object.entries(expectations)) {
      const entry = entries.get(id),
        file = fileOf(id),
        part = partOf(id);
      if (!entry) {
        if (
          unavailableRoot &&
          !directTargets.has(id) &&
          !current.missingFiles?.includes(file) &&
          !options.inspectedFiles?.has(file)
        )
          continue;
        const unread = isUnread(file),
          incomplete =
            unread ||
            (!!unsure &&
              !directTargets.has(id) &&
              !current.missingFiles?.includes(file));
        add(
          incomplete ? "unknown-link-review" : "broken-link",
          incomplete
            ? `Source ${id.slice("source:".length)} could not be resolved because source checking is incomplete.`
            : `Source ${id.slice("source:".length)} is no longer present in the checked project. Its saved snapshot is retained.`,
          id,
          unread
            ? `the design ${file} could not be checked`
            : incomplete
              ? inPart(unsure!)
              : notFound(id, part, file),
        );
      } else if (entry.modelStatus !== "checked") {
        add(
          "unknown-link-review",
          `Source ${entry.symbolId} is ${entry.modelStatus}; resolve its design errors or open decisions before relying on it.`,
          id,
          inPart(id),
        );
      } else if (sourceExpectationHash(entry) !== expected) {
        add(
          "changed-target",
          `Source contract ${entry.symbolId} changed since this plan's recorded expectation. Review the current source before accepting the change.`,
          id,
          `the design ${file} changed, in ${part}`,
        );
      }
    }
  }
  return issues;
}
