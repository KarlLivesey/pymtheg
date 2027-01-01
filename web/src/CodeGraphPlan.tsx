// SPDX-License-Identifier: MIT
// Progress and drift between the plan and the code.
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { PlanDrift as DriftResult } from "../../src/architecture/plan-drift";
import { howFar } from "../../src/shared/version-progress";
import { writeAddress } from "./address";
import { api } from "./api";
import type { PlanStatus } from "./code-graph-plan";
import { counted } from "./code/tie-words";
import { driftEvidence } from "./display";
import { GraphReadError } from "./GraphReadError";
import { useOneAction } from "./OneAction";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { usePanelRead } from "./usePanelRead";
import { follow } from "./Rail";
import { SaveButton } from "./SaveButton";
import { shownState } from "./ui/state";
import { StateMark } from "./ui/StateMark";

/** The version and how far it is, in one line: Versions says the rest. */
export function PlanProgress({
  plan,
  onVersions,
}: {
  plan: PlanStatus;
  onVersions: () => void;
}) {
  const version = plan.version;
  if (!version) return null;
  const { unverified } = version.progress,
    { done, total } = howFar(version.progress);
  return (
    <p className="plan-line">
      <a
        href={writeAddress({ view: "plan", show: "versions" })}
        onClick={(event) => follow(event, onVersions)}
      >
        {version.title || version.id}
      </a>{" "}
      {version.status === "finished" && "finished, "}
      {done.toLocaleString("en")} of {total.toLocaleString("en")} done
      {unverified > 0 && `, ${unverified.toLocaleString("en")} not checked`}
    </p>
  );
}

interface Drift {
  compared: number;
  /** How many there are of each list (the lists hold the first few). */
  totals?: { unplanned: number; missing: number; unconfirmed: number };
  unplanned: {
    from: string;
    to: string;
    via: { path: string; kind: string }[];
    next?: string;
  }[];
  missing: (DriftResult["missing"][number] & { next?: string })[];
  unconfirmed: (DriftResult["unconfirmed"][number] & { next?: string })[];
  /** The listed records' titles, by record ID. */
  titles?: Record<string, string>;
  /** The record edit that would make the plan say what the code does:
   * offered, applied only when the user confirms it. */
  change?: {
    revision: string;
    items: {
      item: string;
      connections?: { kind: string; to: string }[];
      disconnect?: { kind: string; to: string }[];
    }[];
    partial: boolean;
  };
}
const differs = shownState("changed");
interface DriftLeft {
  unplanned: number;
  missing: number;
  unconfirmed: number;
}

const countsOf = (drift: Drift): DriftLeft => ({
  unplanned: drift.unplanned.length,
  missing: drift.missing.length,
  unconfirmed: drift.unconfirmed.length,
});

/** What differs, in one line, by its kind where there is only one. */
function differsInWords({ unplanned, missing, unconfirmed }: DriftLeft) {
  const links = (n: number, of = "link") => counted(n, of),
    be = (n: number) => (n === 1 ? "is" : "are");
  const open =
    unconfirmed &&
    `${links(unconfirmed, "planned link")} ${be(unconfirmed)} not confirmed`;
  const known =
    unplanned && missing
      ? `${links(unplanned + missing)} ${unplanned + missing === 1 ? "differs" : "differ"} from the plan`
      : unplanned
        ? `${links(unplanned)} in the code ${be(unplanned)} not in the plan`
        : missing
          ? `${links(missing, "planned link")} ${be(missing)} not in the code`
          : "";
  return [known, open].filter(Boolean).join(", ");
}

/** Where the code and the plan disagree about what connects to what: a line
 * that asks to be looked at, with the lists behind it. Nothing where nothing
 * differs. */
export function PlanDrift({
  plan,
  codeChanges,
  onSelect,
  isAsked = false,
  rest,
}: {
  plan: PlanStatus;
  /** Another number whenever the code was read again. */
  codeChanges: number;
  onSelect: (id: string) => void;
  /** One came to look at it: its lists are open. */
  isAsked?: boolean;
  /** What else is to be said, given the records that are told of here. */
  rest?: ((told: ReadonlySet<string>) => ReactNode) | undefined;
}) {
  const read = usePanelRead<Drift>(
    "code-graph/drift",
    `${plan.revision ?? ""} ${codeChanges}`,
  );
  // What differed stays in sight while it is read again, but not where that
  // failed: nobody knows then whether it still does. Only what was just read
  // can be applied.
  const drift = read.previous;
  const section = useRef<HTMLElement>(null);
  const leaving = useFocusOnRemoval(section);
  // Kept while it is read again, when the lists are away.
  const [isOpen, setOpen] = useState(false);
  const [left, setLeft] = useState<DriftLeft | null>(null);
  const [error, setError] = useState("");
  const result = useRef<HTMLDivElement>(null);
  const focusResult = useRef(false);
  useEffect(() => {
    if (focusResult.current && result.current) {
      result.current.focus();
      focusResult.current = false;
    }
  });
  const outcome = (
    <div key="outcome" ref={result} tabIndex={-1}>
      {left && (
        <p role="status">
          Applied. Drift left: {left.unplanned} unplanned, {left.missing}{" "}
          missing, {left.unconfirmed} unconfirmed.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
  const failure = (
    <GraphReadError
      error={read.error}
      label="Retry drift comparison"
      retry={read.retry}
      focusTarget={section}
    />
  );
  const said = drift ? differsInWords(drift.totals ?? countsOf(drift)) : "";
  const region = {
    ref: section,
    tabIndex: -1,
    // With nothing in it, it is no place to go to.
    "aria-label":
      said || left || error || read.error ? "Plan and code drift" : undefined,
  };
  if (!drift)
    return (
      <section {...region}>
        {outcome}
        {failure}
        {/* That nothing differs is not known yet. */}
        {!read.error && (
          <p className="muted" role="status">
            Comparing the plan with the code…
          </p>
        )}
      </section>
    );
  const change = read.data?.change;
  const apply = (offer: NonNullable<Drift["change"]>) =>
    api("code-graph/drift-fix", {
      revision: offer.revision,
      items: offer.items,
    })
      .then((value) => {
        setLeft((value as { driftAfter: DriftLeft }).driftAfter);
        setError("");
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => {
        focusResult.current = true;
        read.retry();
      });
  // Titles from the drift itself, then of the items this level shows.
  const titles = new Map<string, string>([
    ...Object.entries(drift.titles ?? {}),
    ...plan.toBuild.map((i) => ["plan:" + i.item, i.title] as const),
    ...plan.planned.map((i) => [i.record, i.title || i.item] as const),
    ...Object.values(plan.nodes).flatMap((n) =>
      n.list.map((i) => [i.record, i.title || i.item] as const),
    ),
  ]);
  const titled = (id: string) => {
    const title = titles.get("plan:" + id);
    return title ? `${id} (${title})` : id;
  };
  const named = (record: string) =>
    titles.get(record) ?? record.replace(/^plan:/, "");
  const item = (record: string) => (
    <button className="text-link" onClick={() => onSelect(record)}>
      {named(record)}
    </button>
  );
  const offer = change && (
    <div key={change.revision} ref={leaving}>
      <DriftOffer
        change={change}
        titled={titled}
        onOpen={() => setLeft(null)}
        onApply={apply}
      />
    </div>
  );
  const lists = (
    <>
      {drift.unplanned.length > 0 && (
        <>
          <p>In the code, not in the plan:</p>
          <ul className="code-graph-plan-items">
            {drift.unplanned.map((d, i) => (
              <li key={i}>
                {item(d.from)} → {item(d.to)}{" "}
                <span className="muted">
                  {d.via.map((v) => `${v.kind} in ${v.path}`).join("; ")}
                </span>
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.unplanned ?? 0) > drift.unplanned.length && (
              <li>… {drift.totals!.unplanned - drift.unplanned.length} more</li>
            )}
          </ul>
        </>
      )}
      {drift.missing.length > 0 && (
        <>
          <p>Planned, not in the code:</p>
          <ul className="code-graph-plan-items">
            {drift.missing.map((d, i) => (
              <li key={i}>
                {item(d.from)} {d.kind} {item(d.to)}
                {driftEvidence(d, named)}
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.missing ?? 0) > drift.missing.length && (
              <li>… {drift.totals!.missing - drift.missing.length} more</li>
            )}
          </ul>
        </>
      )}
      {drift.unconfirmed.length > 0 && (
        <>
          <p>Not confirmed either way:</p>
          <ul className="code-graph-plan-items">
            {drift.unconfirmed.map((d, i) => (
              <li key={i}>
                {item(d.from)} {d.kind} {item(d.to)}{" "}
                <span className="muted">{d.reason}</span>
                {driftEvidence(d, named)}
                {d.next && (
                  <details className="drift-next">
                    <summary>What to do</summary>
                    <p className="muted">{d.next}</p>
                  </details>
                )}
              </li>
            ))}
            {(drift.totals?.unconfirmed ?? 0) > drift.unconfirmed.length && (
              <li>
                … {drift.totals!.unconfirmed - drift.unconfirmed.length} more
              </li>
            )}
          </ul>
        </>
      )}
    </>
  );
  return (
    <section {...region}>
      {outcome}
      {failure}
      {said &&
        (isAsked ? (
          <>
            <p className="folder-look">{said}.</p>
            {lists}
          </>
        ) : (
          <details
            className="plan-differs"
            open={isOpen}
            onToggle={(event) => setOpen(event.currentTarget.open)}
          >
            <summary>
              <StateMark state={differs}>{said}</StateMark>
            </summary>
            {offer}
            {lists}
          </details>
        ))}
      {rest?.(
        new Set([...drift.unplanned, ...drift.missing].map(({ from }) => from)),
      )}
      {said && isAsked && offer}
    </section>
  );
}

/** A fresh comparison must have its own confirmation. When the offer
 * leaves, its claim on the primary action leaves with it. */
function DriftOffer({
  change,
  titled,
  onOpen,
  onApply,
}: {
  change: NonNullable<Drift["change"]>;
  titled: (id: string) => string;
  onOpen: () => void;
  onApply: (change: NonNullable<Drift["change"]>) => Promise<void>;
}) {
  const action = useOneAction();
  const [stage, setStage] = useState<"idle" | "confirm" | "cancelled">("idle");
  return stage === "confirm" ? (
    <div role="group" aria-label="Apply these plan changes?">
      <p>
        Apply these changes to the plan? They make it say what the code does
        {change.partial ? " for the records listed" : ""}.
      </p>
      <ul aria-label="Plan changes">
        {change.items.flatMap((c) => [
          ...(c.connections ?? []).map((x) => (
            <li key={`+${c.item}${x.kind}${x.to}`}>
              Connect {titled(c.item)} {x.kind} {titled(x.to)}
            </li>
          )),
          ...(c.disconnect ?? []).map((x) => (
            <li key={`-${c.item}${x.kind}${x.to}`}>
              Disconnect {titled(c.item)} {x.kind} {titled(x.to)}
            </li>
          )),
        ])}
      </ul>
      <SaveButton
        type="button"
        look={action.primary ? "primary" : "secondary"}
        onClick={() => void onApply(change)}
      >
        Apply
      </SaveButton>{" "}
      <button
        type="button"
        className="button secondary"
        onClick={() => {
          action.release();
          setStage("cancelled");
        }}
      >
        Cancel
      </button>
    </div>
  ) : (
    <button
      autoFocus={stage === "cancelled"}
      type="button"
      className={`button ${action.idle ? "primary" : "secondary"}`}
      onClick={() => {
        onOpen();
        action.claim();
        setStage("confirm");
      }}
    >
      Apply to plan
    </button>
  );
}
