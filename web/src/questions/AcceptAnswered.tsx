// SPDX-License-Identifier: MIT
// Right where somebody has answered: the decisions and risks that the question
// is about and that are still open, each with what it says and the press that
// accepts it in the plan.
import { useEffect, useRef, useState } from "react";
import type { AnsweredAbout } from "../../../src/shared/answered-line";
import { object } from "../../../src/shared/guards";
import { writeAddress } from "../address";
import { readRecord, type Detail } from "../ArchitectureViewData";
import { nextMoment } from "../moments";
import { useRecordEdit } from "../plan/useRecordEdit";
import { AnsweredRecord } from "./AnsweredRecord";

export function AcceptAnswered({
  record,
  revision,
  answered,
  you,
  onAccepted,
}: {
  /** By its ID in the plan. */
  record: string;
  revision: string;
  answered: AnsweredAbout;
  you: string | null;
  onAccepted: () => void;
}) {
  const [read, setRead] = useState<{ detail: Detail; began: number }>();
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const request = new AbortController(),
      began = nextMoment();
    readRecord(revision, `plan:${record}`, request.signal)
      .then((detail) => {
        if (request.signal.aborted) return;
        setError("");
        setRead({ detail, began });
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) setError(String(reason));
      });
    return () => request.abort();
  }, [record, revision, again]);
  if (error)
    return (
      <p role="alert">
        {record} could not be read, so it cannot be accepted here.{" "}
        <button
          type="button"
          className="text-link"
          onClick={() => setAgain((n) => n + 1)}
        >
          Try again
        </button>
      </p>
    );
  return (
    read && (
      <Accept
        key={record}
        {...read}
        answered={answered}
        you={you}
        onAccepted={onAccepted}
      />
    )
  );
}

function Accept({
  detail,
  began,
  answered,
  you,
  onAccepted,
}: {
  detail: Detail;
  began: number;
  answered: AnsweredAbout;
  you: string | null;
  onAccepted: () => void;
}) {
  const top = useRef<HTMLElement>(null);
  const { keep, refused, valueOf } = useRecordEdit(
    detail,
    undefined,
    top,
    false,
    { record: began, place: 0 },
    onAccepted,
  );
  const { entity, data } = detail,
    status = valueOf("status", entity.status),
    note =
      object(data) && typeof data.detail === "string" ? data.detail.trim() : "";
  return (
    <section ref={top} className="accept-answered" aria-label="Still to decide">
      <AnsweredRecord
        answered={answered}
        you={you}
        title={entity.name}
        note={note}
        isAccepting={status === "accepted"}
        onAccept={() => keep("status", "accepted", status)}
      >
        <a
          className="button secondary"
          href={writeAddress({ view: "plan", record: entity.id })}
        >
          Change it
        </a>
      </AnsweredRecord>
      {refused && (
        <p role="alert">
          {!refused.isUnknown && "It was not accepted."} {refused.reason}
        </p>
      )}
    </section>
  );
}
