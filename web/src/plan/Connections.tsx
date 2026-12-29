// SPDX-License-Identifier: MIT
// What a record is connected with: what it needs, then the rest, each with
// its direction said. Where the other has changed since, that stands beside
// it, with the way to look at it and to say that it still fits.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { waitsForTarget } from "../../../src/architecture/waiting-kinds";
import { notKept } from "../api";
import {
  linkComparisonBase,
  type PlanConnectionKind,
  type PlanItem,
} from "../../../src/architecture/schema";
import type { WorkIssue } from "../../../src/architecture/work";
import type { Detail } from "../ArchitectureViewData";
import { shownRecordId } from "../display";
import { IconButton } from "../ui/IconButton";
import { verbOf } from "./verb-of";
import { aboutPart } from "./DesignParts";
import { isFocusFree } from "./focus-free";
import { TargetChange } from "./TargetChange";
import { useSavingWaits } from "../SaveButton";

/** Its ID, or what a part of a design is called there. */
const shortName = (target: string) =>
  target.startsWith("source:")
    ? target.slice(target.lastIndexOf("#") + 1)
    : shownRecordId(target);
/** One record can be connected with another in two ways: a line for each. */
const lineOf = ({ kind, to }: Detail["edges"][number]) => `${kind} ${to}`;
/** The design a part is in: it has no ID to tell it by. */
const fileOf = (target: string) =>
  target.startsWith("source:") &&
  `in ${target.slice("source:".length, target.lastIndexOf("#"))}`;
/** Told beside the connection they are about, not in the list of faults. */
const said: Partial<Record<WorkIssue["kind"], string>> = {
  "changed-target": "changed",
  "moved-target": "moved",
  "retitled-target": "renamed",
};
export const besideLink = (issue: WorkIssue, edges: Detail["edges"]) =>
  // What a design says is told in a place of its own (DesignParts.tsx).
  !aboutPart(issue) &&
  issue.kind in said &&
  edges.some(({ to, unresolved }) => to === issue.target && !unresolved);

export function Connections({
  edges,
  all,
  issues,
  revision,
  item,
  editable,
  onFits,
  onRemove,
  nameOf,
  link,
  few,
}: {
  edges: Detail["edges"];
  /** With what it is part of, which stands elsewhere. */
  all: Detail["edges"];
  issues: readonly WorkIssue[];
  revision: string;
  item: PlanItem;
  editable: boolean;
  /** Each fails where it was not kept. */
  onFits: (shown: string) => Promise<void>;
  onRemove: (link: PlanItem["links"][number]) => Promise<void>;
  nameOf: (target: string) => string;
  link: (target: string, note?: string) => ReactNode;
  few: (label: string, rows: ReactNode[]) => ReactNode;
}) {
  const [looking, setLooking] = useState(""),
    /** The revision that the open comparison shows. */
    [shown, setShown] = useState("");
  const look = (line: string) => {
    setLooking(line);
    setShown("");
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const place = useRef<HTMLSpanElement>(null);
  const changed = issues.filter((issue) => besideLink(issue, all));
  const savingWaits = useSavingWaits();
  /** The button that took a line off, while it has the focus, and which it was:
   * the next one gets it, once that is gone. */
  const taken = useRef<{
    at: number;
    button: HTMLElement;
    record: Element | null;
  }>(undefined);
  useLayoutEffect(() => {
    if (!taken.current || taken.current.button.isConnected) return;
    const { at, record } = taken.current;
    // The line can be gone before one knows that it was kept: until then the
    // focus is on the question.
    const asks = record?.querySelector<HTMLElement>(".not-known button");
    if (asks) {
      if (document.activeElement === document.body)
        asks.focus({ preventScroll: true });
      return;
    }
    taken.current = undefined;
    if (!isFocusFree()) return;
    const left = record?.querySelectorAll<HTMLElement>(".connection-off");
    (
      left?.[Math.min(at, left.length - 1)] ?? record?.querySelector("h2")
    )?.focus({ preventScroll: true });
  });
  async function remove(
    edge: Detail["edges"][number],
    button: HTMLButtonElement,
  ) {
    const record = button.closest(".architecture-detail"),
      lines = record?.querySelectorAll(".connection-off") ?? [];
    taken.current =
      button === document.activeElement
        ? { at: [...lines].indexOf(button), button, record }
        : undefined;
    setSaving(true);
    setError("");
    try {
      await onRemove({
        kind: edge.kind as PlanConnectionKind,
        target: edge.to,
      });
      if (looking === lineOf(edge)) look("");
    } catch (e) {
      taken.current = undefined;
      if (isFocusFree()) button.focus();
      setError(notKept(e));
    } finally {
      setSaving(false);
    }
  }
  /** Every connection is looked at with one word: that is what is stored. */
  async function stillFits() {
    setSaving(true);
    setError("");
    try {
      const record = place.current?.closest(".architecture-detail");
      await onFits(shown);
      look("");
      // The button goes with what it was about.
      if (place.current?.contains(document.activeElement) || isFocusFree())
        record?.querySelector("h2")?.focus({ preventScroll: true });
    } catch (e) {
      setError(notKept(e));
    } finally {
      setSaving(false);
    }
  }
  /** Under the one it is about; of several, under all of them. */
  const fits = (
    <span className="still-fits" ref={place}>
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
    </span>
  );
  /** Written in this record, and not in a document it came from. */
  const isOwn = ({ kind, to }: Detail["edges"][number]) =>
    item.links.some((link) => link.kind === kind && link.target === to);
  const off = (edge: Detail["edges"][number]) =>
    editable &&
    isOwn(edge) && (
      <IconButton
        className="connection-off"
        label={`Take off: ${verbOf(edge.kind)} ${shortName(edge.to)}`}
        title={savingWaits ?? "Take this connection off"}
        aria-disabled={saving || !!savingWaits || undefined}
        onClick={({ currentTarget }) => {
          if (!saving && !savingWaits) void remove(edge, currentTarget);
        }}
      >
        ×
      </IconButton>
    );
  const row = (edge: Detail["edges"][number], needs: boolean) => {
    const words = verbOf(edge.kind);
    if (edge.unresolved) {
      const was = linkComparisonBase(item, edge.to);
      return (
        <li key={`${edge.kind} ${edge.to} ${edge.targetName}`}>
          {!needs && <small className="verb">{words}</small>} {edge.targetName}{" "}
          <small className="warn">not found, or there twice</small>{" "}
          {isOwn(edge) && was.revision && (
            <button
              type="button"
              className="text-link"
              aria-expanded={looking === lineOf(edge)}
              onClick={() => look(looking === lineOf(edge) ? "" : lineOf(edge))}
            >
              {looking === lineOf(edge) ? "Close it" : "Look at what it was"}
            </button>
          )}
          {off(edge)}
          {looking === lineOf(edge) && (
            <TargetChange
              target={edge.to}
              before={was.revision}
              after={revision}
              onShown={setShown}
              nameOf={nameOf}
            />
          )}
        </li>
      );
    }
    const about = changed.find(({ target }) => target === edge.to);
    const open = looking === lineOf(edge);
    const base = linkComparisonBase(item, edge.to);
    const fitsHere = about && changed.length === 1 && editable && fits;
    return (
      <li key={`${edge.kind} ${edge.to} ${edge.targetName}`}>
        {!needs && <small className="verb">{words} </small>}
        {link(
          edge.to,
          [needs && edge.kind !== "depends-on" && words, fileOf(edge.to)]
            .filter(Boolean)
            .join(", ") || undefined,
        )}
        {off(edge)}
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
              onClick={() => look(open ? "" : lineOf(edge))}
            >
              {open ? "Close the change" : "Look at the change"}
            </button>
            {!open && fitsHere}
          </small>
        )}
        {open && (
          <TargetChange
            target={edge.to}
            before={base.revision}
            after={revision}
            onShown={setShown}
            nameOf={nameOf}
          />
        )}
        {/* One reads what is different first. */}
        {open && fitsHere && <small className="link-changed">{fitsHere}</small>}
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
      {changed.length > 1 && editable && fits}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
