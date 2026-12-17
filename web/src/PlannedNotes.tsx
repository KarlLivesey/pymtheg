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
import { STATE_LABEL } from "./code-graph-plan";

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
  return (
    <article
      ref={leaving}
      aria-busy={!read.data}
      className="code-graph-planned"
    >
      <strong>{d.title || d.item}</strong>{" "}
      {onOpen && (
        <button className="text-link" onClick={() => onOpen(d.item)}>
          Open record {d.item}
        </button>
      )}{" "}
      <span className="muted">
        {d.kind} · {d.status}
        {outside(d, version)}
      </span>
      <p className={d.note ? "code-graph-note" : "muted"}>
        {d.note || "No planned note."}
      </p>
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
          Planned connections:{" "}
          {d.connections
            .slice(0, 6)
            .map(
              (c) =>
                `${c.direction === "out" ? "→" : "←"} ${c.target} (${c.kind})`,
            )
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

/** Where an item outside the viewed version was last planned, e.g. " · built in v1". */
function outside(detail: PlanItemDetail, version: NoteVersion | undefined) {
  if (!version || detail.versions.some((v) => v.version === version.id))
    return "";
  const last = detail.versions.at(-1);
  return last
    ? ` · ${STATE_LABEL[last.state]} in ${version.titles[last.version] || last.version}`
    : "";
}
