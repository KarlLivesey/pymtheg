// SPDX-License-Identifier: MIT
// The parts of designs a record is connected with, where one of them, or what
// it uses, is another now or gone: what it was and is, whether it still fits,
// and what may have taken its place.
import { useEffect, useRef, useState } from "react";
import type { PlanItem } from "../../../src/architecture/schema";
import type { WorkIssue } from "../../../src/architecture/work";
import {
  sourceContractDetailSchema,
  sourceContractPageSchema,
  sourceSelectionSchema,
  type SourceSelection,
} from "../../../src/shared/source-contracts";
import { linkedTextChange } from "../../../src/architecture/text-change";
import { api, notKept } from "../api";
import { Button } from "../ui/Button";

type Part = ReturnType<typeof sourceContractDetailSchema.parse>;
const isPart = (target: string | undefined) => !!target?.startsWith("source:");
/** What the checks say of a part of a design, and not of a record. */
export const aboutPart = (issue: WorkIssue) => isPart(issue.target);
/** What it is called in its design. */
export const partName = (id: string) => id.slice(id.lastIndexOf("#") + 1);
const fileOf = (id: string) => id.slice("source:".length, id.lastIndexOf("#"));
const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function DesignParts({
  item,
  revision,
  issues,
  waits,
  onOpenDesign,
  onFits,
  onReplace,
}: {
  item: PlanItem;
  revision: string;
  /** Those about parts of designs. */
  issues: readonly WorkIssue[];
  /** Why nothing can be kept now; null where nothing here ever can. */
  waits: string | null | undefined;
  onOpenDesign: ((file: string) => void) | undefined;
  /** Each fails where it was not kept. */
  onFits: (seen: SourceSelection) => Promise<void>;
  onReplace: (
    old: string,
    next: string,
    seen: SourceSelection,
  ) => Promise<void>;
}) {
  const targets = [
    ...new Set(item.links.map(({ target }) => target).filter(isPart)),
  ];
  /** What the record keeps of them: to compare with, and to read anew by. */
  const kept = JSON.stringify({
    expectations: item.sourceExpectations,
    sourceHashes: item.sourceHashes,
  });
  const { parts, snapshot, trouble, readAgain } = usePartsNow(
    kept,
    targets,
    revision,
    JSON.stringify(issues),
  );
  const root = useRef<HTMLElement>(null);
  const [isSaving, setSaving] = useState(false),
    [refused, setRefused] = useState("");
  async function keep(
    targets: string[],
    save: (seen: SourceSelection) => Promise<void>,
  ) {
    const record = root.current?.closest(".architecture-detail");
    setSaving(true);
    setRefused("");
    try {
      await save(
        sourceSelectionSchema.parse(
          await api("architecture/source-selection", {
            snapshotId: snapshot,
            targets,
          }),
        ),
      );
      // The button goes with what it was about.
      if (root.current?.contains(document.activeElement))
        record?.querySelector("h2")?.focus({ preventScroll: true });
    } catch (error) {
      setRefused(notKept(error));
      // What was looked at is another by now, or was read too long ago.
      readAgain();
    } finally {
      setSaving(false);
    }
  }
  const gone = targets.filter((id) => parts?.[id] && !parts[id].current),
    // Of a part that is gone, what it used is known by the checks alone.
    changed = [
      ...new Set([
        ...targets.flatMap((id) => parts?.[id]?.changedDependencies ?? []),
        ...issues.flatMap(({ kind, target }) =>
          kind === "changed-target" && target ? [target] : [],
        ),
      ]),
    ].filter((id) => !gone.includes(id));
  // Said below in its own words: the rest as the check says it, and all of it
  // where the designs cannot be read.
  const others = issues.filter(
    ({ kind, target }) =>
      (trouble && !parts) ||
      (!(kind === "changed-target" && changed.includes(target!)) &&
        !(kind === "broken-link" && gone.includes(target!))),
  );
  const off = waits ?? (isSaving ? "Not now" : undefined);
  return (
    <section
      ref={root}
      className="design-parts next-step"
      aria-label="Its designs"
    >
      <h3 tabIndex={-1}>What its designs say now</h3>
      {others.map(({ message }, i) => (
        <p key={i}>{message}</p>
      ))}
      {trouble ? (
        <p role="alert">
          The designs could not be read. {trouble}{" "}
          <button type="button" className="text-link" onClick={readAgain}>
            Try again
          </button>
        </p>
      ) : (
        !parts && <p role="status">Reading the designs…</p>
      )}
      {parts && snapshot && (
        <>
          {changed.map((id) => (
            <ChangedPart
              key={id}
              id={id}
              kept={kept}
              revision={revision}
              snapshot={snapshot}
              usedBy={targets.filter(
                (by) =>
                  by !== id && parts[by]?.changedDependencies?.includes(id),
              )}
              known={parts[id]}
              onOpenDesign={onOpenDesign}
            />
          ))}
          {gone.map((id) => (
            <GonePart
              key={id}
              id={id}
              part={parts[id]!}
              kept={kept}
              revision={revision}
              snapshot={snapshot}
              waits={waits === null ? null : off}
              onTake={(next) =>
                void keep([next], (seen) => onReplace(id, next, seen))
              }
            />
          ))}
          {waits !== null && !gone.length && (
            <p>
              <Button
                look="primary"
                reason={off}
                onClick={() => void keep(targets, onFits)}
              >
                It still fits
              </Button>{" "}
              <small>Changes after this are shown again.</small>
            </p>
          )}
        </>
      )}
      {refused && <p role="alert">{refused}</p>}
    </section>
  );
}

/** "a uses", "a and b use", "a, b and c use". */
const theyUse = (names: readonly string[]) =>
  names.length < 2
    ? `${names.join("")} uses`
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} use`;

function ChangedPart({
  id,
  usedBy,
  known,
  onOpenDesign,
  ...read
}: {
  id: string;
  kept: string;
  revision: string;
  snapshot: string;
  /** Parts it is connected with, which use this one. */
  usedBy: string[];
  /** Read already, where it is connected with it itself. */
  known: Part | undefined;
  onOpenDesign: ((file: string) => void) | undefined;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="design-part" data-changed={id}>
      <p>
        <strong>{partName(id)}</strong> in {fileOf(id)}
        {usedBy.length > 0 && `, which ${theyUse(usedBy.map(partName))},`} is
        another now.{" "}
        <button
          type="button"
          className="text-link"
          aria-expanded={isOpen}
          onClick={() => setOpen(!isOpen)}
        >
          {isOpen ? "Close the change" : "Look at the change"}
        </button>
      </p>
      {isOpen && (
        <Texts id={id} known={known} onOpenDesign={onOpenDesign} {...read} />
      )}
    </div>
  );
}

function GonePart({
  id,
  part,
  waits,
  onTake,
  ...read
}: {
  id: string;
  part: Part;
  kept: string;
  revision: string;
  snapshot: string;
  waits: string | null | undefined;
  onTake: (next: string) => void;
}) {
  const [looking, setLooking] = useState("");
  const { recorded, replacements, replacementCount } = part;
  return (
    <div className="design-part" data-changed={id}>
      <p>
        <strong>{partName(id)}</strong> is not in {fileOf(id)} any more.
        {replacements.length > 0
          ? " Is it one of these now?"
          : waits !== null &&
            " Take the connection off below, or connect it with what took its place."}
      </p>
      {recorded && <Code words="What it was" text={recorded.source} />}
      {replacements.length > 0 && (
        <ul>
          {replacements.map(({ id: next, name, file, reason }) => (
            <li key={next}>
              <strong>{name}</strong> in {file} <small>{reason}</small>{" "}
              <button
                type="button"
                className="text-link"
                aria-expanded={looking === next}
                aria-label={`${looking === next ? "Close" : "Look at"} ${name}`}
                onClick={() => setLooking(looking === next ? "" : next)}
              >
                {looking === next ? "Close it" : "Look at it"}
              </button>
              {looking === next && (
                <>
                  <Texts id={next} known={undefined} {...read} />
                  {waits !== null && (
                    <Button reason={waits} onClick={() => onTake(next)}>
                      Yes, it is {name} now
                    </Button>
                  )}
                </>
              )}
            </li>
          ))}
          {replacementCount > replacements.length && (
            <li>
              and {replacementCount - replacements.length} more: find them by
              “What it needs”, below
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** How a part reads now, and what is new in it. */
function Texts({
  id,
  known,
  kept,
  revision,
  snapshot,
  onOpenDesign,
}: {
  id: string;
  known: Part | undefined;
  kept: string;
  revision: string;
  snapshot: string;
  onOpenDesign?: ((file: string) => void) | undefined;
}) {
  const [read, setRead] = useState<{ part?: Part; trouble?: string }>();
  useEffect(() => {
    if (known) return;
    const request = new AbortController();
    readPart(id, kept, revision, snapshot, request.signal).then(
      (part) => {
        if (!request.signal.aborted) setRead({ part });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setRead({ trouble: reasonOf(error) });
      },
    );
    return () => request.abort();
  }, [known, id, kept, revision, snapshot]);
  const part = known ?? read?.part;
  if (read?.trouble) return <p role="alert">Not read: {read.trouble}</p>;
  if (!part) return <p role="status">Reading it…</p>;
  const { current, recorded } = part;
  const change =
    current && recorded
      ? linkedTextChange(recorded.source, current.source)
      : undefined;
  const isLonger = current?.sourceTruncated || recorded?.sourceTruncated;
  return (
    <>
      {change && change.removed.length + change.added.length > 0 ? (
        <pre>
          {change.removed.map((line, i) => (
            <span className="diff-removed" key={`-${i}`}>
              {`− ${line}\n`}
            </span>
          ))}
          {change.added.map((line, i) => (
            <span className="diff-added" key={`+${i}`}>
              {`+ ${line}\n`}
            </span>
          ))}
        </pre>
      ) : (
        <>
          {change && <p>Its own words are the same: what it uses changed.</p>}
          {current && <Code words="Now" text={current.source} />}
          {!current && recorded && (
            <Code words="It is gone. What it was" text={recorded.source} />
          )}
        </>
      )}
      {isLonger && <p>It is longer than what is shown here.</p>}
      {current && onOpenDesign && (
        <button
          type="button"
          className="text-link"
          onClick={() => onOpenDesign(current.file)}
        >
          Open {current.file}
        </button>
      )}
    </>
  );
}

const Code = ({ words, text }: { words: string; text: string }) => (
  <figure>
    <figcaption>{words}</figcaption>
    <pre>{text}</pre>
  </figure>
);

const readPart = async (
  id: string,
  kept: string,
  revision: string,
  snapshotId: string,
  signal: AbortSignal,
) =>
  sourceContractDetailSchema.parse(
    await api(
      "architecture/source-contract",
      {
        id,
        snapshotId,
        revision,
        ...(JSON.parse(kept) as object),
      },
      signal,
    ),
  );

/** The parts as the designs have them now, all from one reading of them. */
function usePartsNow(
  kept: string,
  targets: readonly string[],
  revision: string,
  /** What the checks say of them: once that is another, a design is too. */
  said: string,
) {
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{
    of: string;
    snapshot?: string;
    parts?: Record<string, Part>;
    trouble?: string;
  }>();
  const list = JSON.stringify(targets),
    of = `${revision} ${round} ${list} ${said}`;
  useEffect(() => {
    const request = new AbortController(),
      { signal } = request;
    const readIn = async (scope: Record<string, string>) => {
      const { snapshotId: snapshot } = sourceContractPageSchema.parse(
        await api(
          "architecture/source-contracts?" +
            new URLSearchParams({ ...scope, limit: "1" }).toString(),
          undefined,
          signal,
        ),
      );
      const parts = Object.fromEntries(
        await Promise.all(
          (JSON.parse(list) as string[]).map(
            async (id) =>
              [
                id,
                await readPart(id, kept, revision, snapshot, signal),
              ] as const,
          ),
        ),
      );
      return { of, snapshot, parts };
    };
    const readAll = async () => {
      const known = await readIn({ targets: list });
      // What took the place of one that is gone can be in any design.
      return Object.values(known.parts).every(({ current }) => current)
        ? known
        : readIn({});
    };
    readAll().then(
      (all) => {
        if (!signal.aborted) setRead(all);
      },
      (error: unknown) => {
        if (!signal.aborted) setRead({ of, trouble: reasonOf(error) });
      },
    );
    return () => request.abort();
  }, [of, list, kept, revision]);
  // What was read stays until it is read again.
  return {
    snapshot: read?.snapshot,
    parts: read?.parts,
    trouble: read?.trouble,
    readAgain: () => setRound((n) => n + 1),
  };
}
