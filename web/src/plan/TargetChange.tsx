// SPDX-License-Identifier: MIT
// What is different in something a record is connected with, since it was
// looked at; or, where it is gone, what it was.
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  edgeSchema,
  entitySchema,
  planItemSchema,
} from "../../../src/architecture/schema";
import { writeAddress } from "../address";
import { api, ApiError } from "../api";
import { ChangedLines } from "./ChangedLines";
import { whatChanged, type Version } from "./what-changed";

const versionSchema = z.object({
  entity: entitySchema,
  data: z.unknown(),
  edges: edgeSchema.array().default([]),
});
/** As it was in one revision; null where it was not there. */
async function readVersion(
  revision: string | undefined,
  id: string,
  signal: AbortSignal,
): Promise<Version | null> {
  if (!revision) return null;
  try {
    return versionSchema.parse(
      await api(
        "architecture/record?" +
          new URLSearchParams({ revision, id }).toString(),
        undefined,
        signal,
      ),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function TargetChange({
  target,
  before,
  after,
  onShown,
  nameOf,
}: {
  target: string;
  /** The revision it was looked at in, where that is known. */
  before: string | undefined;
  after: string;
  /** What is shown is of this revision: a newer one can still be read. */
  onShown: (after: string) => void;
  nameOf: (target: string) => string;
}) {
  const [attempt, setAttempt] = useState(0);
  // The same comparison with a newer version keeps what it shows until then.
  const of = `${before} ${target}`;
  const [read, setRead] = useState<{
    of: string;
    was?: Version | null;
    now?: Version | null;
    trouble?: string;
  }>();
  useEffect(() => {
    const request = new AbortController(),
      { signal } = request;
    Promise.all([
      readVersion(before, target, signal),
      readVersion(after, target, signal),
    ]).then(
      ([was, now]) => {
        if (signal.aborted) return;
        setRead({ of, was, now });
        onShown(after);
      },
      (error: unknown) => {
        if (!signal.aborted)
          setRead((old) => ({
            ...(old?.of === of ? old : {}),
            of,
            trouble: error instanceof Error ? error.message : String(error),
          }));
      },
    );
    return () => request.abort();
  }, [of, target, before, after, attempt, onShown]);
  const { was, now, trouble } = read?.of === of ? read : {};
  return (
    <div className="target-change" role="group" aria-label="What is different">
      {trouble && (
        <p role="alert">
          What changed could not be read. {trouble}{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </p>
      )}
      {was === undefined ? (
        !trouble && <p role="status">Reading what changed…</p>
      ) : !was ? (
        <p>How it was then is not kept.</p>
      ) : now ? (
        <Differences
          target={target}
          was={was}
          now={now}
          since={before!}
          nameOf={nameOf}
        />
      ) : (
        <AsItWas version={was} />
      )}
    </div>
  );
}

function Differences({
  target,
  was,
  now,
  since,
  nameOf,
}: {
  target: string;
  was: Version;
  now: Version;
  /** The revision of `was`. */
  since: string;
  nameOf: (target: string) => string;
}) {
  const { told, isMore } = whatChanged(was, now, nameOf);
  return (
    <>
      {told.map((one, i) =>
        "says" in one && one.isText ? (
          <WasAndIs key={i} of={one.of!} was={one.was!} now={one.now!} />
        ) : "says" in one ? (
          <p key={i}>{one.says}</p>
        ) : (
          <div key={i}>
            <p>{one.of} has other words now:</p>
            <ChangedLines was={one.was} now={one.now} />
          </div>
        ),
      )}
      {(isMore !== false || !told.length) && (
        <p>
          {told.length && !isMore
            ? "What it uses and how it is stored can be different too."
            : `${told.length ? "More" : "Something"} is different that this page has no words for: in what it uses, or in how it is stored.`}{" "}
          <a
            className="text-link"
            href={writeAddress({ view: "plan", record: target, rev: since })}
          >
            See it as it was then
          </a>
        </p>
      )}
    </>
  );
}

/** Beside each other, so that one sees what is another without reading twice. */
const WasAndIs = ({
  of,
  was,
  now,
}: {
  of: string;
  was: string;
  now: string;
}) => (
  <div className="was-and-is" role="group" aria-label={of}>
    <p>{of}</p>
    <div>
      <div>
        <small>It was</small>
        <p className="diff-removed">{was}</p>
      </div>
      <div>
        <small>It is now</small>
        <p className="diff-added">{now}</p>
      </div>
    </div>
  </div>
);

function AsItWas({ version: { entity, data } }: { version: Version }) {
  const text =
    typeof data === "string"
      ? data
      : (planItemSchema.safeParse(data).data?.detail ?? entity.summary);
  return (
    <>
      <p>
        It was “{entity.name}” in {entity.document}.
      </p>
      {text && <pre>{text}</pre>}
    </>
  );
}
