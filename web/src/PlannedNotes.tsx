// SPDX-License-Identifier: MIT
// The first planning records for a graph node, read separately for the selected version.
import { useRef, type RefObject } from "react";
import type {
  PlanItemDetail,
  PlanVersionItem,
} from "../../src/architecture/plan-versions-store";
import { GraphReadError } from "./GraphReadError";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { usePanelRead } from "./usePanelRead";
import { QuestionAnswer } from "./QuestionAnswer";
import { PlannedEdit } from "./CodeGraphPlanForms";
import { howItStands, shownItemState } from "./ui/state";
import { StateMark } from "./ui/StateMark";

export interface NoteVersion {
  id: string;
  titles: Record<string, string>;
  finished: boolean;
  showOpen: (() => void) | undefined;
}

type NoteOptions = {
  /** Opens an item's planning record, where offered. */
  onOpen?: ((item: string) => void) | undefined;
  /** The version viewed and the versions' titles: an item outside it says
   * which version last held it. */
  version?: NoteVersion | undefined;
  /** Its title stands above already. */
  isTitleSaid?: boolean;
  /** The plan revision read: a new one reads the notes again. */
  revision: string;
  /** Editing, where offered: the version's items and what to do once saved. */
  edit?: { items: PlanVersionItem[]; onSaved: () => void };
};

/** A failed note leaves the other notes and their edit forms in place. */
export function PlannedNotes({
  items,
  heading = "Planned",
  moreLinks = false,
  pending = false,
  ...options
}: NoteOptions & {
  items: string[];
  heading?: string;
  /** The linked list has more pages. */
  moreLinks?: boolean;
  /** More items may yet be found: no "nothing links here" until then. */
  pending?: boolean;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-label={heading} aria-busy={pending}>
      <h3 ref={title} tabIndex={-1}>
        {heading}
      </h3>
      {items.length > 0 && options.version?.finished && (
        <p className="muted">
          Notes in a finished version are read-only.{" "}
          {options.version.showOpen && (
            <button
              type="button"
              className="text-link"
              onClick={options.version.showOpen}
            >
              Switch to open version
            </button>
          )}
        </p>
      )}
      {!items.length && (
        <p className="muted">
          {pending ? "Loading…" : "No planned record links to this code."}
        </p>
      )}
      {items.slice(0, 3).map((item) => (
        <PlannedNote key={item} item={item} focusTarget={title} {...options} />
      ))}
      {items.length > 3 && (
        <p className="muted">
          {moreLinks
            ? "Showing the first 3 planned notes."
            : `and ${items.length - 3} more planned items.`}
        </p>
      )}
    </section>
  );
}

function PlannedNote({
  item,
  focusTarget,
  onOpen,
  version,
  isTitleSaid = false,
  revision,
  edit,
}: NoteOptions & { item: string; focusTarget: RefObject<HTMLElement | null> }) {
  const leaving = useFocusOnRemoval(focusTarget);
  // Keep a note during a refresh of the same version. Changing the
  // version changes the request path, so its old note is never shown.
  const asOf = version ? "&version=" + encodeURIComponent(version.id) : "";
  const read = usePanelRead<
    | (PlanItemDetail & { connectionsTotal?: number })
    | { absentFromVersion: string }
  >("code-graph/plan-item?item=" + encodeURIComponent(item) + asOf, revision);
  if (read.error)
    return (
      <GraphReadError
        error={read.error}
        label={`Retry note ${item}`}
        retry={read.retry}
        focusTarget={focusTarget}
      />
    );
  const d = read.last;
  if (!d)
    return (
      <p className="muted" aria-busy="true">
        Loading…
      </p>
    );
  if ("absentFromVersion" in d)
    return (
      <p className="muted" aria-busy={!read.data}>
        Record {item} is not in version {d.absentFromVersion}.
      </p>
    );
  // How it stands in the version one looks at, as the list beside it says;
  // its own status is of the plan.
  const state = howItStands({
    state: d.inVersion?.state ?? d.status,
    kind: d.kind,
  });
  return (
    <article
      ref={leaving}
      aria-busy={!read.data}
      className="code-graph-planned"
    >
      {!isTitleSaid && (
        <StateMark state={state}>
          <strong className="planned-title">{d.title || d.item}</strong>
        </StateMark>
      )}
      <p className="muted">
        {d.kind}, {standsIn(d, state.word, version)}{" "}
        {onOpen && (
          <button className="text-link" onClick={() => onOpen(d.item)}>
            Open record {d.item}
          </button>
        )}
      </p>
      {d.note && <p className="code-graph-note">{d.note}</p>}
      {d.acceptance && (
        <p className="code-graph-note">
          <em>Done when:</em> {d.acceptance}
        </p>
      )}
      {d.answeredBy && d.status !== "superseded" && (
        <QuestionAnswer
          answers={d.answeredBy}
          inspect={onOpen ? (id) => onOpen(id.slice(5)) : undefined}
          limit={6}
        />
      )}
      {d.connections.length > 0 && (
        <p className="muted">
          {d.connections
            .slice(0, 6)
            .map((c) => goesWith(c))
            .join(", ")}
          {(d.connectionsTotal ?? d.connections.length) > 6
            ? ` and ${(d.connectionsTotal ?? d.connections.length) - 6} more`
            : ""}
        </p>
      )}
      {edit && !version?.finished && (
        <PlannedEdit
          item={d.item}
          note={d.note}
          acceptance={d.acceptance}
          items={edit.items}
          onSaved={edit.onSaved}
        />
      )}
    </article>
  );
}

/** `needs R3`, or `R3 needs it`. */
function goesWith({
  direction,
  target,
  kind,
}: PlanItemDetail["connections"][number]) {
  const how =
    { "depends-on": "needs", "uses-type": "uses" }[kind] ??
    kind.replaceAll("-", " ");
  const other = target.replace(/^plan:/, "");
  return direction === "out" ? `${how} ${other}` : `${other} ${how} it`;
}

/** How it stands, and how an item outside the viewed version stood in the last
 * that had it: "done in v1", or "not planned yet, left out in v1". */
function standsIn(
  detail: PlanItemDetail,
  word: string,
  version: NoteVersion | undefined,
) {
  const last = detail.versions.at(-1);
  if (!version || detail.inVersion || !last) return word;
  const then = shownItemState(last.state, detail.kind).word;
  return `${then === word ? "" : `${word}, `}${then} in ${version.titles[last.version] || last.version}`;
}
