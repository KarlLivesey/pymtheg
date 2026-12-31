// SPDX-License-Identifier: MIT
// A folder of the code: what it is called (FolderHead.tsx), a row for each
// folder and file in it (FolderRows.tsx), and beside them what the plan has
// there (FolderPlan.tsx), or what is chosen (FolderSide.tsx).
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FolderEntry } from "../../../src/shared/code-folder";
import type { FolderView, Level } from "../code-graph-draw";
import type { PlanOverlay } from "../code-graph-plan";
import type { IsYours } from "../plan/slates";
import { Awaited, FromBefore } from "../ui/Awaited";
import { Button } from "../ui/Button";
import { useRowKeys } from "../ui/useRowKeys";
import { PlannedHere } from "./PlannedHere";
import { EntryTies } from "./EntryTies";
import { FolderHead } from "./FolderHead";
import { FolderPlan } from "./FolderPlan";
import { FolderRows } from "./FolderRows";
import {
  AboutEntry,
  BuiltFor,
  Differing,
  FolderSide,
  namesAllApart,
} from "./FolderSide";
import { NotReadFiles } from "./NotReadFiles";
import { nameIn } from "./folder-words";
import { goingWith } from "./tie-words";
import { useFolderPages } from "./useFolderPages";
import "./folder-page.css";

/** What stands beside the rows for who asked for it, chosen as a row is. */
const differs = "@differs",
  itself = "@itself",
  notRead = "@not-read",
  withCode = "@records";
/** Where a project has no more than so many of them, what is in the largest is
 * shown below, up to as many rows. */
const few = 4,
  mostInside = 12;
/** The entry of each folder that one went into last: where nothing was chosen
 * beside the rows, as on a phone, one comes back to that. */
const goneInto = new Map<string, string>();
const nothing = () => {},
  noneTold: ReadonlySet<string> = new Set();

export function FolderPage({
  dir: askedFor,
  anchor,
  round,
  onRead,
  codeChanges,
  links,
  overlay,
  selected,
  isYours,
  planHere,
  about,
  drift,
  foot,
  codeFailed,
  onSelect,
  onGo,
  onParts,
  onProblem,
  onDraw,
  onOpenRecord,
}: {
  dir: string;
  /** The entry one comes from. */
  anchor: string | undefined;
  /** Another whenever the code or the plan is. */
  round: string;
  /** Its rows are there, of this round. */
  onRead: () => void;
  codeChanges: number;
  /** The links between the largest of its entries, once they are counted. They
   * come by a request of their own, and may be of another folder still. */
  links: FolderView | null;
  /** What is planned there. */
  overlay: PlanOverlay | null;
  selected: string | null;
  isYours: IsYours;
  /** To plan something in this place. */
  planHere: (dir: string) => ReactNode;
  /** All that is known of a planned record. */
  about: (record: string) => ReactNode;
  /** Where the code and the plan disagree, with what can be done. */
  drift: (rest: (told: ReadonlySet<string>) => ReactNode) => ReactNode;
  /** How old it is, and how it is read anew. */
  foot: ReactNode;
  /** How the code stands could not be read: what says so, and the way to try
   * again. */
  codeFailed: { said: ReactNode; again: () => void } | null;
  onSelect: (id: string | null) => void;
  /** To another folder or file, and the entry it is gone into from. */
  onGo: (level: Level, from?: string) => void;
  /** Goes into a planned record, to its parts. */
  onParts: (id: string) => void;
  onProblem: (path: string) => void;
  /** With an entry that the drawing would not have by itself. */
  onDraw: (beyond?: string) => void;
  onOpenRecord: (item: string) => void;
}) {
  const { read, error, order, retry, more, orderBy } = useFolderPages(
    askedFor,
    round,
    onRead,
  );
  const largest =
      !askedFor && read && read.page.total <= few
        ? read.entries.reduce<FolderEntry | undefined>(
            (most, one) =>
              one.type === "dir" && one.files > (most?.files ?? 1) ? one : most,
            undefined,
          )
        : undefined,
    below = useFolderPages(largest?.path ?? null, round, nothing);
  // Another folder can be the largest by now: what is there is of that one, or
  // is still to be read. What it is called there begins with the folder it is
  // in.
  const under = below.read?.dir === largest?.path ? below.read : undefined,
    inside = largest
      ? {
          of: largest,
          entries: (under?.entries ?? [])
            .slice(0, mostInside)
            .map((one) => ({ ...one, id: `${largest.id}/${one.id}` })),
          more: (under?.page.total ?? 0) - mostInside,
          isDue: under?.round !== read?.round,
          error: below.hasFailed ? below.error : "",
          retry: below.retry,
        }
      : null;
  const isAsked =
    !!selected?.startsWith(differs) ||
    selected === itself ||
    selected === notRead ||
    selected === withCode;
  const list = useRef<HTMLDivElement>(null),
    side = useRef<HTMLElement>(null);
  /** What was pressed for what stands beside the rows. */
  const pressed = useRef<HTMLElement | null>(null);
  const ask = (what: string) => {
    pressed.current = document.activeElement as HTMLElement | null;
    onSelect(what);
  };
  const keys = useRowKeys(list, {
    open: selected,
    onSelect,
    onLeave: () => {},
    follows: true,
  });
  // One comes back from what is in it: its row has the focus.
  const isRead = !!read,
    isInsideRead = !!under;
  const [chosenThen] = useState(selected),
    from = anchor ?? chosenThen ?? goneInto.get(askedFor);
  useEffect(() => {
    if (!isRead || !from) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-row="${CSS.escape(from)}"]`,
    );
    const now = document.activeElement;
    if (row && (now === document.body || now?.contains(row))) row.focus();
  }, [isRead, from, isInsideRead]);
  // The focus goes to what one asked for, and back to what was pressed.
  useEffect(() => {
    if (isAsked) side.current?.focus();
    else if (document.activeElement === document.body) pressed.current?.focus();
  }, [isAsked, isRead]);
  // Who planned something here goes on at its record: the form is done with.
  const main = useRef<HTMLDivElement>(null);
  const planned = selected?.startsWith("plan:") ? selected : null;
  useEffect(() => {
    const form = main.current?.querySelector<HTMLDetailsElement>(
      ".folder-tools details[open]",
    );
    if (!planned || !form) return;
    form.open = false;
    side.current?.querySelector("h2")?.focus();
  }, [planned]);
  const again = () => {
    retry();
    codeFailed?.again();
  };
  if (!read)
    return (
      <div className="folder-page">
        <div className="folder-main">
          <Awaited what="the code" rows={6} error={error} onRetry={again} />
          <div className="folder-foot">{foot}</div>
        </div>
      </div>
    );
  const { page, entries } = read,
    { dir, noCode } = page,
    linked = links?.dir === dir ? links : null,
    called = dir.slice(dir.lastIndexOf("/") + 1);
  const goInto = ({ id, type, path }: FolderEntry) => {
    goneInto.set(askedFor, id);
    onGo(
      type === "dir" ? { type: "folder", dir: path } : { type: "file", path },
      id,
    );
  };
  const openRecord = (id: string) => onOpenRecord(id.replace(/^plan:/, ""));
  // Of a large folder not all of its entries are there, nor each name in them.
  const isAllNamed = namesAllApart(entries, page.records),
    apartAt = (path: string) => (
      <BuiltFor
        key={`${differs}/${path}`}
        differs
        awaits="what differs here"
        {...{ path, round }}
        onOpen={openRecord}
      />
    );
  const all = [...entries, ...(inside?.entries ?? [])],
    chosen = all.find(({ id }) => id === selected),
    /** One whose records that differ were asked for. */
    differsIn = all.find(({ id }) => selected === `${differs}/${id}`);
  const inSide: { name: string; shows: ReactNode } | null = chosen
    ? {
        name: `About ${nameIn(dir, chosen)}`,
        shows: (
          <AboutEntry
            dir={dir}
            entry={chosen}
            round={round}
            codeChanges={codeChanges}
            onInto={() => goInto(chosen)}
            onGo={(level) => onGo(level)}
            onOpen={openRecord}
          />
        ),
      }
    : planned
      ? {
          name: "What is planned",
          shows: (
            <>
              {about(planned.slice(5))}
              <Button onClick={() => onParts(planned)}>
                What is planned in it
              </Button>
            </>
          ),
        }
      : differsIn
        ? {
            name: "What differs",
            shows: (
              <>
                <h2>
                  What differs in{" "}
                  <span className="folder-called">
                    {nameIn(dir, differsIn)}
                  </span>
                </h2>
                {namesAllApart([differsIn], differsIn.records) ? (
                  <Differing
                    entries={[differsIn]}
                    told={noneTold}
                    onOpen={openRecord}
                  />
                ) : (
                  apartAt(differsIn.path)
                )}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => ask(differs)}
                >
                  What to do about it
                </button>
              </>
            ),
          }
        : selected === differs
          ? {
              name: "What differs",
              shows: (
                <>
                  <h2>What differs</h2>
                  {!isAllNamed && apartAt(dir)}
                  {drift((told) =>
                    isAllNamed ? (
                      <Differing
                        entries={entries}
                        told={told}
                        onOpen={openRecord}
                      />
                    ) : null,
                  )}
                </>
              ),
            }
          : selected === notRead
            ? {
                name: "What could not be read whole",
                shows: (
                  <NotReadFiles
                    dir={dir}
                    codeChanges={codeChanges}
                    onOpen={onProblem}
                  />
                ),
              }
            : selected === withCode
              ? {
                  name: "What has code here",
                  shows: (
                    <>
                      <h2>What has code here</h2>
                      <BuiltFor
                        key={`${withCode}/${dir}`}
                        path={dir}
                        awaits="what has code here"
                        round={round}
                        onOpen={openRecord}
                      />
                    </>
                  ),
                }
              : selected === itself
                ? {
                    name: "What goes with it",
                    shows: (
                      <>
                        <h2 className="folder-called">{called}/</h2>
                        <EntryTies
                          type="dir"
                          path={dir}
                          onGo={(level) => onGo(level)}
                          codeChanges={codeChanges}
                        />
                      </>
                    ),
                  }
                : null;
  return (
    <div className="folder-page" data-beside={inSide ? "" : undefined}>
      <div ref={main} className="folder-main">
        {error ? (
          <FromBefore what="the code" error={error} onRetry={again} />
        ) : (
          codeFailed?.said
        )}
        <FolderHead
          page={page}
          order={order}
          planHere={planHere(dir)}
          onOrder={orderBy}
          onNotRead={() => ask(notRead)}
          onItself={() => ask(itself)}
          onDraw={() =>
            onDraw(
              chosen && !linked?.nodes.some(({ id }) => id === chosen.id)
                ? chosen.id
                : undefined,
            )
          }
        />
        <div className="folder-body">
          <FolderRows
            page={page}
            entries={entries}
            selected={selected}
            goes={goingWith(linked?.edges ?? [], chosen?.id ?? null)}
            list={list}
            keys={keys}
            planned={
              // At the top of the project they are among those without code.
              !noCode && (
                <div className="file-inside folder-planned">
                  <PlannedHere
                    overlay={linked && overlay}
                    selected={selected}
                    onSelect={onSelect}
                    onOpen={onParts}
                  />
                </div>
              )
            }
            inside={inside}
            onDiffers={(id) => ask(`${differs}/${id}`)}
            onChoose={onSelect}
            onInto={goInto}
            onMore={more}
          />
          <FolderPlan
            page={page}
            entries={entries}
            isYours={isYours}
            onDiffers={() => ask(differs)}
            onAll={() => ask(withCode)}
            onOpen={openRecord}
          />
        </div>
        <div className="folder-foot">{foot}</div>
      </div>
      {inSide && (
        <FolderSide
          ref={side}
          name={inSide.name}
          back={called || "The project"}
          onClose={() => {
            onSelect(null);
            // Its row is there again once that is drawn.
            if (chosen) requestAnimationFrame(() => keys.focus(chosen.id));
          }}
        >
          {inSide.shows}
        </FolderSide>
      )}
    </div>
  );
}
