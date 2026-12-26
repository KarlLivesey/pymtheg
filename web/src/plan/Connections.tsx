// SPDX-License-Identifier: MIT
// What a record is connected with: what it needs, then the rest, each with
// its direction said. Where the other has changed since, that stands beside
// it, with the way to look at it and to say that it still fits.
import { useRef, useState, type ReactNode } from "react";
import { waitsForTarget } from "../../../src/architecture/waiting-kinds";
import {
  linkComparisonBase,
  type PlanItem,
} from "../../../src/architecture/schema";
import type { WorkIssue } from "../../../src/architecture/work";
import type { Detail, PlanTarget } from "../ArchitectureViewData";
import { api } from "../api";
import { shownRecordId } from "../display";
import { LinkedTargetComparison } from "../LinkedTargetComparison";
import { useSavingWaits } from "../SaveButton";
import { tellDone } from "../ui/undo";

/** Told beside the connection they are about, not in the list of faults. */
const said: Partial<Record<WorkIssue["kind"], string>> = {
  "changed-target": "changed",
  "moved-target": "moved",
  "retitled-target": "renamed",
};
export const besideLink = (issue: WorkIssue, edges: Detail["edges"]) =>
  issue.kind in said &&
  edges.some(({ to, unresolved }) => to === issue.target && !unresolved);

/** What the record does with the other, where that is no waiting. */
const verbs: Record<string, string> = {
  supports: "supports",
  satisfies: "satisfies",
  supersedes: "replaces",
  references: "refers to",
};

export function Connections({
  edges,
  all,
  issues,
  revision,
  edit,
  editable,
  link,
  few,
}: {
  edges: Detail["edges"];
  /** With what it is part of, which stands elsewhere. */
  all: Detail["edges"];
  issues: readonly WorkIssue[];
  revision: string;
  edit: { item: PlanItem; target: PlanTarget };
  editable: boolean;
  link: (target: string, note?: string) => ReactNode;
  few: (label: string, rows: ReactNode[]) => ReactNode;
}) {
  const [looking, setLooking] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const place = useRef<HTMLParagraphElement>(null);
  const changed = issues.filter((issue) => besideLink(issue, all));
  const savingWaits = useSavingWaits();
  const { item, target: document } = edit;
  /** Every connection is looked at with one word: that is what is stored. */
  async function stillFits() {
    setSaving(true);
    setError("");
    try {
      const record = place.current?.closest(".architecture-detail");
      const saved = (await api("architecture/plan", {
        revision,
        target: document,
        item: { ...item, linkReviewRevision: revision },
        label: `Its connections still fit: ${item.title}`.slice(0, 150),
        answer: "saved",
      })) as { id: string };
      setLooking("");
      const focus = () =>
        record?.querySelector("h2")?.focus({ preventScroll: true });
      tellDone({
        text: `Said that what ${item.id} is connected with still fits`,
        undo: async () => {
          await api("architecture/plan", {
            revision: saved.id,
            target: { ...document, backTo: revision },
            item,
            label: `Undo: ${item.title}`.slice(0, 150),
            answer: "saved",
          });
        },
        here: () => !!record?.getClientRects().length,
        focus,
      });
      // The button goes with what it was about.
      if (place.current?.contains(window.document.activeElement)) focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  const row = (edge: Detail["edges"][number], needs: boolean) => {
    const words = verbs[edge.kind] ?? edge.kind.replaceAll("-", " ");
    if (edge.unresolved)
      return (
        <li key={`${edge.kind} ${edge.to} ${edge.targetName}`}>
          {!needs && <small className="verb">{words}</small>} {edge.targetName}{" "}
          <small className="warn">not found, or there twice</small>
        </li>
      );
    const about = changed.find(({ target }) => target === edge.to);
    const open = looking === edge.to;
    const base = linkComparisonBase(item, edge.to);
    return (
      <li key={`${edge.kind} ${edge.to} ${edge.targetName}`}>
        {!needs && <small className="verb">{words} </small>}
        {link(edge.to, needs && edge.kind !== "depends-on" ? words : undefined)}
        {about && (
          <small className="link-changed" data-changed={edge.to}>
            {said[about.kind]} since{" "}
            {about.linkReview === "reviewed"
              ? "it was looked at"
              : "it was connected"}
            .{" "}
            <button
              type="button"
              className="text-link"
              aria-expanded={open}
              onClick={() => setLooking(open ? "" : edge.to)}
            >
              {open ? "Close the change" : "Look at the change"}
            </button>
          </small>
        )}
        {open && (
          <LinkedTargetComparison
            target={edge.to}
            before={base.revision}
            label={base.label}
            after={revision}
            initiallyOpen
          />
        )}
      </li>
    );
  };
  // What changed comes first: only the first few are shown.
  const isChanged = ({ to }: Detail["edges"][number]) =>
    changed.some(({ target }) => target === to);
  const ordered = [
    ...edges.filter(isChanged),
    ...edges.filter((edge) => !isChanged(edge)),
  ];
  const waiting = ordered.filter(({ kind }) => waitsForTarget.has(kind)),
    others = ordered.filter(({ kind }) => !waitsForTarget.has(kind));
  return (
    <>
      {waiting.length > 0 &&
        few(
          "Needs",
          waiting.map((edge) => row(edge, true)),
        )}
      {others.length > 0 &&
        few(
          "Connected with",
          others.map((edge) => row(edge, false)),
        )}
      {changed.length > 0 && editable && (
        <p className="still-fits" ref={place}>
          <button
            type="button"
            className="text-link"
            title={savingWaits}
            aria-disabled={saving || !!savingWaits}
            onClick={() => {
              if (!saving && !savingWaits) void stillFits();
            }}
          >
            {changed.length === 1
              ? `${shownRecordId(changed[0]!.target!)} still fits`
              : `All ${changed.length} still fit`}
          </button>{" "}
          <small>Changes after this are shown again.</small>
          {error && <span role="alert"> Not saved: {error}</span>}
        </p>
      )}
    </>
  );
}
