// SPDX-License-Identifier: MIT
// A decision that was accepted and is worded another way now: both, one below
// the other, with what is new marked, and what one can do about it.
import { useState } from "react";
import {
  planItemSchema,
  type PlanItem,
} from "../../../src/architecture/schema";
import { notKept } from "../api";
import { Button } from "../ui/Button";
import { usePanelRead } from "../usePanelRead";

const fields = [
  ["title", "Its title"],
  ["detail", "What it is"],
  ["acceptance", "Done when"],
] as const;
export type Agreed = Pick<PlanItem, (typeof fields)[number][0]>;

export function AgreedWords({
  item,
  previous,
  waits,
  onAccept,
  onPutBack,
}: {
  item: PlanItem;
  previous: NonNullable<PlanItem["previousDecision"]>;
  /** Why nothing can be changed now. */
  waits: string | undefined;
  onAccept: () => void;
  /** Fails where it was not kept. */
  onPutBack: (words: Agreed) => Promise<void>;
}) {
  const { data, error, retry } = usePanelRead<{ data: unknown }>(
    "architecture/record?" +
      new URLSearchParams({
        revision: previous.revision,
        id: `plan:${previous.id}`,
      }).toString(),
    previous.revision,
  );
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const read = planItemSchema.safeParse(data?.data).data;
  // The one it says it was: another could have its ID there.
  const old =
    read?.kind === "decision" &&
    read.id === previous.id &&
    read.status === previous.status
      ? read
      : undefined;
  const changed = old ? fields.filter(([key]) => old[key] !== item[key]) : [];
  async function putBack({ title, detail, acceptance }: PlanItem) {
    setSaving(true);
    setTrouble("");
    try {
      await onPutBack({ title, detail, acceptance });
    } catch (reason) {
      setTrouble(notKept(reason));
      setSaving(false);
    }
  }
  return (
    <section className="next-step agreed-words" aria-label="Its accepted words">
      <strong>It was accepted in other words</strong>
      {/* Before the words, which come later: nothing moves under a press. */}
      <div className="agreed-actions">
        <Button look="primary" reason={waits} onClick={onAccept}>
          Accept it again
        </Button>
        <Button
          reason={
            waits ??
            (isSaving
              ? "They are being put back"
              : old
                ? undefined
                : "The old words are not read yet")
          }
          onClick={() => {
            if (old) void putBack(old);
          }}
        >
          Put the old words back
        </Button>
      </div>
      {!old ? (
        !data && !error ? (
          <p role="status">Reading them…</p>
        ) : (
          <p role="alert">
            The words it was accepted in could not be read. {error}{" "}
            <button type="button" className="text-link" onClick={retry}>
              Try again
            </button>
          </p>
        )
      ) : (
        <dl>
          {changed.map(([key, label]) => {
            const [start, was, now, end] = difference(old[key], item[key]);
            return (
              <div key={key}>
                {/* What it is needs no name where nothing else changed. */}
                <dt
                  className={
                    changed.length === 1 && key === "detail"
                      ? "sr-only"
                      : undefined
                  }
                >
                  {label}
                </dt>
                <dd>
                  <p>
                    <span>Then</span>
                    <span>
                      {start}
                      {was && <del>{was}</del>}
                      {end || (!start && !was && "nothing")}
                    </span>
                  </p>
                  <p>
                    <span>Now</span>
                    <span>
                      {start}
                      {now && <ins>{now}</ins>}
                      {end || (!start && !now && "nothing")}
                    </span>
                  </p>
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {trouble && <p role="alert">{trouble}</p>}
    </section>
  );
}

/** What two texts begin and end with, by whole words, and what is between. */
export function difference(
  was: string,
  now: string,
): [start: string, was: string, now: string, end: string] {
  const a = was.split(/(?<=\s)/),
    b = now.split(/(?<=\s)/);
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a.at(-1 - end) === b.at(-1 - end)
  )
    end++;
  return [
    a.slice(0, start).join(""),
    a.slice(start, a.length - end).join(""),
    b.slice(start, b.length - end).join(""),
    a.slice(a.length - end).join(""),
  ];
}
