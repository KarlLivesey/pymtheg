// SPDX-License-Identifier: MIT
import { newPlanItem } from "../../src/architecture/planning";
import {
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { RecordPicker } from "./RecordPicker";
import type { EntityLookup } from "./useEntityLookup";
import { LinkedTargetComparison } from "./LinkedTargetComparison";
import { SourcePlanLinks } from "./SourcePlanLinks";
import { ArchitectureConflictReview } from "./ArchitectureConflictReview";
import { PlanStructureFields } from "./PlanStructureFields";
import {
  codeKinds,
  keptCodeStatuses,
  statusFromCode,
} from "../../src/architecture/plan-status";
import { useCodeStatus } from "./ArchitectureViewBrowser";
import { api, ApiError } from "./api";
import {
  linkComparisonBase,
  planItemSchema,
  planKinds,
  planConnectionKinds,
  type PlanItem,
} from "../../src/architecture/schema";

export function PlanEditor({
  revision,
  entitiesRevision,
  revisions,
  lookup,
  initial,
  targetRecord,
  onSaved,
  onCancel,
  onDraft,
  onBaseChanged,
  onOpenSource,
}: {
  revision: string;
  entitiesRevision: string;
  revisions: { id: string; label: string; created: string }[];
  /** Records looked up by ID: the overview carries no records. */
  lookup: EntityLookup;
  initial?: PlanItem | undefined;
  targetRecord?:
    | { document: string; originalId: string; itemIndex?: number | undefined }
    | undefined;
  onSaved: (id: string) => Promise<void>;
  onCancel: () => void;
  onDraft: (item: PlanItem) => void;
  onBaseChanged: (revision: string) => void;
  onOpenSource?: ((file: string) => void) | undefined;
}) {
  const [item, setItem] = useState<PlanItem>(
    // A new record's ID is assigned when it is saved (R1, R2, …) unless
    // one is typed.
    initial ?? newPlanItem(""),
  );
  const initialItem = useRef(JSON.stringify(item));
  // A code item's (or built component's) status comes from its code links:
  // show it read-only beside the design status this form records.
  const shownStatus = useCodeStatus(entitiesRevision)({
    id: "plan:" + item.id,
    status: item.status,
  });
  const derivedStatus =
    initial && statusFromCode(item.kind) && shownStatus !== item.status
      ? shownStatus
      : "";
  const hasEdited = useRef(false);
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
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const reportDraft = useEffectEvent(onDraft);
  useEffect(() => {
    if (JSON.stringify(item) !== initialItem.current) hasEdited.current = true;
    if (!hasEdited.current) return;
    reportDraft(item);
  }, [item, revision, targetRecord]);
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
  /** A typed target resolved by Studio as an exact ID, or the one record
   * with that key or name. */
  const resolveTarget = async (text: string) =>
    (await api(
      "architecture/resolve?revision=" +
        encodeURIComponent(entitiesRevision) +
        "&target=" +
        encodeURIComponent(text),
    )) as { ok: true; id: string } | { ok: false; message: string };
  const change = (field: keyof PlanItem, value: unknown) =>
    setItem((old) => ({ ...old, [field]: value }));
  // The pinned Save row's height, kept on the page while the form is open:
  // whichever element scrolls leaves that much at its bottom when it brings
  // a focused control into view (`--plan-actions-height`, style.css).
  const actions = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = actions.current,
      page = document.documentElement;
    if (!row) return;
    const keep = () =>
      page.style.setProperty("--plan-actions-height", `${row.offsetHeight}px`);
    keep();
    const watch = new ResizeObserver(keep);
    watch.observe(row);
    return () => {
      watch.disconnect();
      page.style.removeProperty("--plan-actions-height");
    };
  }, []);
  return (
    <section
      // A browser scrolls a focused control only when it is wholly out of
      // view: one partly under the pinned row moves clear of it, once the
      // browser's own focus scrolling is done.
      onFocus={(event) => {
        const row = actions.current,
          target = event.target;
        if (!row || row.contains(target)) return;
        requestAnimationFrame(() => {
          if (
            document.activeElement === target &&
            target.getBoundingClientRect().bottom >
              row.getBoundingClientRect().top
          )
            target.scrollIntoView({ block: "nearest" });
        });
      }}
      className="architecture-import"
      aria-label="Planning record"
      inert={busy}
      aria-busy={busy}
    >
      <h2>
        {editing ? "Edit planning record" : "What does this design need?"}
      </h2>
      <p>
        Keep one requirement, decision or open question here. Link it to the
        parts it affects. Saving keeps the previous revision.
      </p>
      {item.originRevision && (
        <p>
          Proposal based on stored revision{" "}
          <code>{item.originRevision.slice(0, 12)}</code>. Saving this decision
          leaves the imported contract unchanged.
        </p>
      )}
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
      <div className="plan-form-grid">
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
          Short title
          <input
            className="text-input"
            autoFocus
            value={item.title}
            onChange={(e) => change("title", e.target.value)}
          />
        </label>
        <label>
          Owner or team
          <input
            className="text-input"
            value={item.owner}
            onChange={(e) => change("owner", e.target.value)}
          />
        </label>
      </div>
      <PlanStructureFields
        item={item}
        byId={byId}
        revision={revision}
        onChange={setItem}
      />
      <label>
        What and why
        <textarea
          aria-label="What and why"
          rows={3}
          value={item.detail}
          onChange={(e) => change("detail", e.target.value)}
          placeholder="Describe the intended behaviour, reason or question."
        />
      </label>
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
        <select
          aria-label="Relationship"
          value={relation}
          onChange={(e) => setRelation(e.target.value as typeof relation)}
        >
          {planConnectionKinds.map((r) => (
            <option key={r} value={r}>
              {r.replaceAll("-", " ")}
            </option>
          ))}
        </select>
        <RecordPicker
          label="Planning record or document"
          scope="targets"
          revision={revision}
          value={target}
          onChange={setTarget}
          onPick={(r) => setTarget(r.id)}
          placeholder="Find a planning record or document"
        />
        <button
          className="button secondary"
          disabled={!target.trim()}
          onClick={() =>
            void (async () => {
              if (target.trim().startsWith("source:")) {
                setError(
                  "Use Connect to a checked component below to select current source.",
                );
                return;
              }
              const resolved = await resolveTarget(target);
              if (!resolved.ok) {
                setError(resolved.message);
                return;
              }
              if (
                !item.links.some(
                  (link) =>
                    link.kind === relation && link.target === resolved.id,
                )
              )
                change("links", [
                  ...item.links,
                  { kind: relation, target: resolved.id },
                ]);
              setTarget("");
              setError("");
            })()
          }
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
                    void (async () => {
                      const resolved = await resolveTarget(
                        replacementTargets[i]!,
                      );
                      if (!resolved.ok) {
                        setError(resolved.message);
                        return;
                      }
                      setPreviousTargets((old) => ({
                        ...old,
                        [i]: old[i] ?? link.target,
                      }));
                      change(
                        "links",
                        item.links.map((entry, j) =>
                          j === i ? { ...entry, target: resolved.id } : entry,
                        ),
                      );
                      setError("");
                    })()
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
      {idConflict && (
        <p role="alert">
          This record ID already exists. Choose another ID for the new record.
          Changing this field never loads an existing record.
        </p>
      )}
      {conflict && (
        <ArchitectureConflictReview
          path={targetRecord?.document ?? "architecture/plan.json"}
          recordId={targetRecord?.originalId ?? item.id}
          itemIndex={targetRecord?.itemIndex}
          baseRevision={revision}
          local={item}
          onChoose={(revision, current, useCurrent) => {
            onBaseChanged(revision);
            if (useCurrent && current && typeof current !== "string")
              setItem(current);
            setError("");
            setConflict(false);
          }}
        />
      )}
      {/* Save and Cancel stay in view at the bottom of the form, beside
          whichever field was just changed. */}
      <div className="plan-editor-actions" ref={actions}>
        {/* Why a save failed, where Save was pressed. */}
        {error && <p role="alert">{error}</p>}
        <button
          className="button primary"
          disabled={
            busy ||
            sourceBusy ||
            idConflict ||
            (editing && !item.id.trim()) ||
            !item.title.trim() ||
            !item.owner.trim()
          }
          onClick={() => {
            if (target.trim()) {
              setError(
                "There is an unfinished link. Choose Add link, or clear its target, before saving this record.",
              );
              return;
            }
            setBusy(true);
            setError("");
            void api("architecture/plan", {
              revision,
              target: targetRecord,
              item: item.id.trim()
                ? planItemSchema.parse(item)
                : {
                    id: "",
                    ...planItemSchema
                      .omit({ id: true })
                      .parse(
                        Object.fromEntries(
                          Object.entries(item).filter(([key]) => key !== "id"),
                        ),
                      ),
                  },
              label:
                (editing ? "Update: " : "Add: ") + item.title.slice(0, 140),
              answer: "saved",
            })
              .then((raw) => onSaved((raw as { record: string }).record))
              .catch((e) => {
                setError(String(e));
                if (
                  e instanceof ApiError &&
                  e.status === 409 &&
                  e.conflictKind !== "request"
                )
                  setConflict(true);
              })
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Saving record…" : "Save planning record"}
        </button>
        <button className="button secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
