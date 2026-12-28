// SPDX-License-Identifier: MIT
import type { NewPlace } from "./plan/draft-place";
import { intoOf, useWhereNew } from "./plan/useWhereNew";
import { WhereNewGoes } from "./plan/WhereNewGoes";
import { newPlanItem } from "../../src/architecture/planning";
import { useState, useEffect, useEffectEvent, useRef } from "react";
import { DecisionImpact, Relationship } from "./DecisionLinks";
import { DecisionComparison } from "./DecisionComparison";
import { useLinkLookup } from "./useLinkLookup";
import { RecordPicker } from "./RecordPicker";
import type { EntityLookup } from "./useEntityLookup";
import { LinkedTargetComparison } from "./LinkedTargetComparison";
import { SourcePlanLinks } from "./SourcePlanLinks";
import { ArchitectureConflictReview } from "./ArchitectureConflictReview";
import { PlanStructureFields } from "./PlanStructureFields";
import { FunctionDesignFields } from "./FunctionDesign";
import { graphEditable } from "./useGraphEditor";
import {
  codeKinds,
  keptCodeStatuses,
  statusFromCode,
} from "../../src/architecture/plan-status";
import { useShownState } from "./ArchitectureViewBrowser";
import { api, ApiError } from "./api";
import {
  linkComparisonBase,
  newLinkSourceFields,
  planItemSchema,
  planKinds,
  type PlanItem,
} from "../../src/architecture/schema";
import { SaveButton } from "./SaveButton";

/** A record's value as a save would store it, for whether it differs from
 * the stored one. Key order is no difference, and the fields a save reads
 * only for newly added links (a new link is itself a difference) are left
 * out, as the save drops them. Lists keep their order: links and previous
 * IDs are written in order, and previous IDs are oldest first. */
function planValue(item: object) {
  const dropped = new Set<string>(newLinkSourceFields);
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(item).filter(([key]) => !dropped.has(key)),
    ),
    (_key, value: unknown) =>
      !value || typeof value !== "object" || Array.isArray(value)
        ? value
        : Object.fromEntries(
            Object.entries(value).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          ),
  );
}

export function PlanEditor({
  graphFocus,
  revision,
  entitiesRevision,
  revisions,
  lookup,
  initial,
  recovered = false,
  targetRecord,
  place,
  onPlace,
  round,
  isRepair,
  draftStatus,
  busy,
  onSaving,
  onRefused,
  onSaved,
  onCancel,
  onDraft,
  onBaseChanged,
  onOpenSource,
}: {
  graphFocus: "title" | "parent" | undefined;
  revision: string;
  entitiesRevision: string;
  revisions: { id: string; label: string; created: string }[];
  /** Records looked up by ID: the overview carries no records. */
  lookup: EntityLookup;
  initial?: PlanItem | undefined;
  /** Restored from a recovery draft: it differs from the saved record, which
   * the form does not hold, even before an edit. */
  recovered?: boolean;
  targetRecord?:
    | { document: string; originalId: string; itemIndex?: number | undefined }
    | undefined;
  /** Where a new record goes, where that was chosen. */
  place?: NewPlace | undefined;
  onPlace: (place: NewPlace) => void;
  /** Counts the changes of the plan. */
  round: number;
  /** Its own page cannot change it: an ID with two definitions, or a draft
   * that came back. All of it is here then. */
  isRepair: boolean;
  /** What became of what is written and not saved. */
  draftStatus: string;
  /** A save is under way. The view knows it, so that leaving waits for the
   * answer: the text is saved or a draft, never both. */
  busy: boolean;
  onSaving: (saving: boolean) => void;
  onRefused: (title: string, reason: string) => void;
  onSaved: (id: string, title: string) => Promise<void>;
  onCancel: () => void;
  /** The record while it differs from the one opened; null once it is
   * changed back. */
  onDraft: (item: PlanItem | null) => void;
  onBaseChanged: (revision: string) => void;
  onOpenSource?: ((file: string) => void) | undefined;
}) {
  const [item, setItem] = useState<PlanItem>(
    // A new record's ID is assigned when it is saved (R1, R2, …) unless
    // one is typed.
    initial ?? newPlanItem(""),
  );
  // The stored record's value, which the session compares with: the one it
  // opened, or the stored version a resolved conflict continues from. None
  // is known for a recovered draft, or once the stored record was removed.
  const [storedValue, setStoredValue] = useState(() =>
    recovered ? null : planValue(item),
  );
  const changed = storedValue === null || planValue(item) !== storedValue;
  const description =
    item.kind === "function" || item.kind === "method"
      ? "What it does"
      : "What and why";
  // A code item's (or built component's) status comes from its code links:
  // show it read-only beside the design status this form records.
  const shownStatus =
    useShownState(
      entitiesRevision,
      initial?.id ? "plan:" + initial.id : undefined,
      0,
    )?.state ?? item.status;
  const derivedStatus =
    initial && statusFromCode(item.kind) && shownStatus !== item.status
      ? shownStatus
      : "";
  const draftStored = useRef(false);
  const [conflict, setConflict] = useState(false);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [replacementTargets, setReplacementTargets] = useState<
    Record<number, string>
  >({});
  const [previousTargets, setPreviousTargets] = useState<
    Record<number, string>
  >({});
  const [revisionQuery, setRevisionQuery] = useState("");
  const matchingRevisions = revisions
    .filter((r) =>
      (r.label + " " + r.created + " " + r.id)
        .toLowerCase()
        .includes(revisionQuery.toLowerCase()),
    )
    .slice(0, 50);
  const evidenceRevision = revisions.find(
    (r) => r.id === item.evidenceRevision,
  );
  if (
    evidenceRevision &&
    !matchingRevisions.some((r) => r.id === evidenceRevision.id)
  )
    matchingRevisions.unshift(evidenceRevision);
  const [target, setTarget] = useState(""),
    [relation, setRelation] =
      useState<PlanItem["links"][number]["kind"]>("depends-on"),
    [error, setError] = useState("");
  const where = useWhereNew(entitiesRevision, place?.beside, round, !!place);
  const into = place ? intoOf(where, place) : {};
  const reportDraft = useEffectEvent(onDraft);
  useEffect(() => {
    if (changed) {
      draftStored.current = true;
      reportDraft(item);
    } else if (draftStored.current) {
      draftStored.current = false;
      reportDraft(null);
    }
  }, [changed, item, revision, targetRecord, place]);
  const editing = !!targetRecord;
  const { byId, need } = lookup;
  useEffect(() => {
    need([
      ...(editing || !item.id ? [] : ["plan:" + item.id]),
      item.parent,
      ...item.links.map((link) => link.target),
    ]);
  }, [editing, item.id, item.parent, item.links, need]);
  const idConflict =
    !editing &&
    [...byId.values()].some(
      (e) => e.id === "plan:" + item.id || e.conflictOf === "plan:" + item.id,
    );
  const links = useLinkLookup(entitiesRevision, setItem, setError);
  const saveRecord = async () => {
    const asked = links.waitsFor();
    if (target.trim() && asked?.added !== target) {
      setError(
        "There is an unfinished link. Choose Add link, or clear its target, before saving this record.",
      );
      return;
    }
    if (!into) {
      setError(
        `Not saved: where it goes could not be read. ${where.error} Save tries again.`,
      );
      where.retry();
      return;
    }
    onSaving(true);
    setError("");
    try {
      const found = await asked?.answer;
      if (found && "refused" in found) {
        onRefused(item.title, found.refused);
        onSaving(false);
        return;
      }
      const { id, ...rest } = found ? found.change(item) : item;
      const saved = (await api("architecture/plan", {
        revision,
        target: targetRecord,
        item: id.trim()
          ? planItemSchema.parse({ id, ...rest })
          : { id: "", ...planItemSchema.omit({ id: true }).parse(rest) },
        ...into,
        label: (editing ? "Update: " : "Add: ") + item.title.slice(0, 140),
        answer: "saved",
      })) as { record: string };
      await onSaved(saved.record, item.title);
    } catch (e) {
      setError(String(e));
      onRefused(item.title, String(e));
      if (e instanceof ApiError && e.conflictKind === "architecture")
        setConflict(true);
    }
    onSaving(false);
  };
  // A refusal is about the inputs as they were: a change clears it.
  const change = (field: keyof PlanItem, value: unknown) => {
    setError("");
    setItem((old) => ({ ...old, [field]: value }));
  };
  const fromGraph = !!graphFocus;
  // The rest is changed where it stands, on the record's page.
  const hasAll = !targetRecord || fromGraph || isRepair;
  const focusParent = graphFocus === "parent";
  // Bring Save and Cancel into view with the first focused field.
  const head = useRef<HTMLDivElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    head.current?.scrollIntoView({ block: fromGraph ? "start" : "nearest" });
  }, [fromGraph]);
  const graphKind = fromGraph && graphEditable(item.kind) ? item.kind : null;
  const titleField = (
    <label>
      Short title
      <input
        className="text-input"
        autoFocus={!focusParent}
        value={item.title}
        onChange={(e) => change("title", e.target.value)}
      />
    </label>
  );
  const structure = (
    <PlanStructureFields
      graphFocus={graphFocus}
      item={item}
      byId={byId}
      revision={revision}
      onChange={setItem}
    />
  );
  const behaviour = (
    <>
      <label>
        {description}
        <textarea
          aria-label={description}
          rows={3}
          value={item.detail}
          onChange={(e) => change("detail", e.target.value)}
          placeholder="Describe the intended behaviour, reason or question."
        />
      </label>
      <FunctionDesignFields
        item={item}
        onChange={(value) => change("functionDesign", value)}
      />
    </>
  );
  return (
    <section
      className={`architecture-import plan-editor${fromGraph ? " graph-editor" : ""}`}
      aria-label="Planning record"
      inert={busy}
      aria-busy={busy}
    >
      {/* Save and Cancel sit with the title, in view when the form opens at
          any width; a refused save says why beside them. */}
      <div className="plan-editor-head" ref={head}>
        <h2>
          {graphKind
            ? `${editing ? "Edit" : "Add"} ${graphKind}`
            : editing
              ? initial?.title || "Edit planning record"
              : `New ${item.kind.replaceAll("-", " ")}`}
        </h2>
        <div className="plan-editor-actions">
          <SaveButton
            ref={save}
            look="primary"
            disabled={
              // An unchanged record has nothing to save, unless a link is
              // being added (Save then says to finish it) or looked up.
              (editing && !changed && !target.trim() && !links.isAsking) ||
              busy ||
              sourceBusy ||
              (!into && !where.error) ||
              idConflict ||
              (editing && !item.id.trim()) ||
              !item.title.trim() ||
              !item.owner.trim()
            }
            onClick={() => void saveRecord()}
          >
            {busy
              ? "Saving record…"
              : graphKind
                ? `Save ${graphKind}`
                : "Save planning record"}
          </SaveButton>
          <button
            className="button secondary"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <span role="status" className="muted">
            {changed && draftStatus}
          </span>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
      {conflict && (
        <ArchitectureConflictReview
          path={targetRecord?.document ?? "architecture/plan.json"}
          recordId={targetRecord?.originalId ?? item.id}
          itemIndex={targetRecord?.itemIndex}
          baseRevision={revision}
          local={item}
          onChoose={(revision, current, useCurrent) => {
            onBaseChanged(revision);
            setStoredValue(
              current && typeof current === "object"
                ? planValue(current)
                : null,
            );
            if (useCurrent && current && typeof current !== "string")
              setItem(current);
            setError("");
            setConflict(false);
          }}
        />
      )}
      {fromGraph && (
        <div className="graph-purpose">
          {titleField}
          {focusParent && structure}
          {behaviour}
        </div>
      )}
      {item.kind === "decision" && (
        <DecisionImpact links={item.links} byId={byId} />
      )}
      {item.kind === "decision" && item.previousDecision && (
        <DecisionComparison
          item={item}
          previous={item.previousDecision}
          canAccept={!changed && !conflict && !busy}
          onAccept={() => {
            change("status", "accepted");
            requestAnimationFrame(() => save.current?.focus());
          }}
        />
      )}
      {!fromGraph && titleField}
      {item.originRevision && (
        <p>
          Proposal based on stored revision{" "}
          <code>{item.originRevision.slice(0, 12)}</code>. Saving this decision
          leaves the imported contract unchanged.
        </p>
      )}
      {place && where.version && (
        <div className="plan-form-grid">
          <WhereNewGoes
            inForm
            where={where}
            place={place}
            onChange={(change) => {
              setError("");
              onPlace({ ...place, ...change });
            }}
          />
        </div>
      )}
      <div className="plan-form-grid">
        {hasAll && (
          <label>
            Kind
            <select
              aria-label="Kind"
              value={item.kind}
              onChange={(e) => change("kind", e.target.value)}
            >
              {planKinds.map((k) => (
                <option key={k} value={k}>
                  {k.replaceAll("-", " ")}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Status
          <select
            aria-label="Status"
            value={item.status}
            onChange={(e) => change("status", e.target.value)}
          >
            {[
              "proposed",
              "accepted",
              "in-progress",
              "implemented",
              "reviewed",
              "superseded",
            ]
              // A code item's progress comes from its code links, not its
              // status: offer only the statuses it keeps (and show an older
              // stored one, which cannot be saved again).
              .filter(
                (k) =>
                  !codeKinds.has(item.kind) ||
                  keptCodeStatuses.has(k) ||
                  k === item.status,
              )
              .map((k) => (
                <option
                  key={k}
                  value={k}
                  disabled={
                    codeKinds.has(item.kind) && !keptCodeStatuses.has(k)
                  }
                >
                  {k.replaceAll("-", " ")}
                </option>
              ))}
          </select>
        </label>
        {derivedStatus && (
          <p className="muted" aria-label="Shown status">
            Shown as <strong>{derivedStatus.replaceAll("-", " ")}</strong>, from
            its code links. A {item.kind.replaceAll("-", " ")}&apos;s progress
            is not set here; the status above is its design status.
          </p>
        )}
        <label>
          Owner or team
          <input
            className="text-input"
            value={item.owner}
            onChange={(e) => change("owner", e.target.value)}
          />
        </label>
      </div>
      {hasAll && !focusParent && structure}
      {!fromGraph && behaviour}
      <label>
        How will we know it is done?
        <textarea
          aria-label="How will we know it is done?"
          rows={2}
          value={item.acceptance}
          onChange={(e) => change("acceptance", e.target.value)}
          placeholder="Describe an observable result or acceptance check."
        />
      </label>
      <fieldset>
        <legend>Link to another planning record or document</legend>
        <p>
          For a source component, use “Connect to a checked component” below.
        </p>
        <Relationship
          decision={item.kind === "decision"}
          value={relation}
          onChange={setRelation}
        />
        <RecordPicker
          label="Planning record or document"
          scope="targets"
          revision={revision}
          value={target}
          onChange={(value) => {
            setError("");
            setTarget(value);
          }}
          onPick={(r) => {
            setError("");
            setTarget(r.id);
          }}
          placeholder="Find a planning record or document"
        />
        <button
          className="button secondary"
          disabled={!target.trim()}
          onClick={() => {
            if (target.trim().startsWith("source:"))
              setError(
                "Use Connect to a checked component below to select current source.",
              );
            else
              links.ask(
                target,
                (old, id) =>
                  old.links.some(
                    (link) => link.kind === relation && link.target === id,
                  )
                    ? old
                    : {
                        ...old,
                        links: [...old.links, { kind: relation, target: id }],
                      },
                () => setTarget((now) => (now === target ? "" : now)),
                true,
              );
          }}
        >
          Add link
        </button>
        {item.links.some((link) => !link.target.startsWith("source:")) && (
          <section aria-label="Review linked targets">
            <p>
              Check that the linked records below still describe the decisions
              you intended. Review the current titles and content; this does not
              verify their correctness or evidence.
            </p>
            <button
              type="button"
              className="button secondary"
              onClick={() => change("linkReviewRevision", entitiesRevision)}
            >
              I reviewed these linked targets
            </button>
            {item.linkReviewRevision === entitiesRevision && (
              <p>
                Linked targets reviewed against this displayed version. Save the
                record to keep this acknowledgement.
              </p>
            )}
          </section>
        )}
        {item.links.map((link, i) => (
          <div key={i}>
            <p>
              {link.kind} ·{" "}
              {(() => {
                const target = byId.get(link.target);
                if (link.target.startsWith("source:")) {
                  const separator = link.target.lastIndexOf("#");
                  return `${link.target.slice(separator + 1)} · ${link.target.slice(7, separator)}`;
                }
                return target
                  ? `${target.name} · ${target.document}`
                  : link.target;
              })()}{" "}
              <button
                className="text-link"
                aria-label={"Remove link " + (i + 1)}
                onClick={() =>
                  change(
                    "links",
                    item.links.filter((_, j) => i !== j),
                  )
                }
              >
                Remove
              </button>
            </p>
            {!link.target.startsWith("source:") && (
              <details>
                <summary>Choose a different target for this link</summary>
                <p>
                  Compare the old and new target before saving. This changes
                  only this plan’s link.
                </p>
                <input
                  className="text-input"
                  aria-label={`Replacement target for link ${i + 1}`}
                  list="architecture-record-targets"
                  value={replacementTargets[i] ?? ""}
                  onChange={(e) =>
                    setReplacementTargets((old) => ({
                      ...old,
                      [i]: e.target.value,
                    }))
                  }
                />
                <button
                  className="button secondary"
                  disabled={!replacementTargets[i]?.trim()}
                  onClick={() =>
                    links.ask(
                      replacementTargets[i]!,
                      (old, id) => ({
                        ...old,
                        links: old.links.map((entry, j) =>
                          j === i ? { ...entry, target: id } : entry,
                        ),
                      }),
                      () =>
                        setPreviousTargets((old) => ({
                          ...old,
                          [i]: old[i] ?? link.target,
                        })),
                      false,
                    )
                  }
                >
                  Replace link {i + 1}
                </button>
              </details>
            )}
            {!link.target.startsWith("source:") && (
              <LinkedTargetComparison
                beforeTarget={previousTargets[i]}
                target={link.target}
                before={linkComparisonBase(item, link.target).revision}
                label={linkComparisonBase(item, link.target).label}
                after={entitiesRevision}
                initiallyOpen={item.links.length === 1}
              />
            )}
          </div>
        ))}
        <SourcePlanLinks
          item={item}
          revision={entitiesRevision}
          onChange={setItem}
          onOpenSource={onOpenSource}
          onBusyChange={setSourceBusy}
        />
      </fieldset>
      <details>
        <summary>Record supporting evidence</summary>
        <p>
          Status is your recorded claim. Pymtheg does not automatically prove
          it. Identify the source and the exact revision checked.
        </p>
        <label>
          Evidence or review notes
          <textarea
            aria-label="Evidence or review notes"
            rows={3}
            value={item.evidence}
            onChange={(e) => change("evidence", e.target.value)}
          />
        </label>
        {revisions.length > 50 && (
          <label>
            Find an evidence revision
            <input
              value={revisionQuery}
              onChange={(e) => setRevisionQuery(e.target.value)}
              placeholder="Revision name or date"
            />
          </label>
        )}
        <label>
          Revision the evidence concerns
          <select
            aria-label="Revision the evidence concerns"
            value={item.evidenceRevision}
            onChange={(e) => change("evidenceRevision", e.target.value)}
          >
            <option value="">Choose a saved revision</option>
            {item.evidenceRevision && !evidenceRevision && (
              <option value={item.evidenceRevision}>
                Unavailable saved revision ·{" "}
                {item.evidenceRevision.slice(0, 12)}
              </option>
            )}
            {matchingRevisions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} · {r.created} · {r.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {evidenceRevision && (
          <p>
            Evidence concerns “{evidenceRevision.label}”, saved{" "}
            {evidenceRevision.created}.
          </p>
        )}
        <button
          className="text-link"
          onClick={() => change("evidenceRevision", entitiesRevision)}
        >
          Use currently viewed revision
        </button>
      </details>
      <details>
        <summary>Record identity</summary>
        <p>
          Links use this ID. Changing it does not silently redirect existing
          links.
        </p>
        <label>
          Record ID
          <input
            className="text-input"
            value={item.id}
            maxLength={120}
            placeholder={editing ? "" : "Assigned when saved (R1, R2, …)"}
            onChange={(e) => change("id", e.target.value)}
          />
        </label>
      </details>
      {idConflict && (
        <p role="alert">
          This record ID already exists. Choose another ID for the new record.
          Changing this field never loads an existing record.
        </p>
      )}
    </section>
  );
}
