// SPDX-License-Identifier: MIT
// The page of a record that a design or a document has and the plan does not:
// what it says there, and what is connected with it. It is changed in the
// plan, by a decision.
import type { ReactNode } from "react";
import type { ArchitectureEntity } from "../../../src/architecture/schema";
import { object, type Detail } from "../ArchitectureViewData";
import { RecordTitle } from "../RecordTitle";
import { proseSummary, TextBody } from "../TextGist";
import { StateMark } from "../ui/StateMark";
import { saysOnlyWhence, shownDesignState, shownItemState } from "../ui/state";
import { DefinedTwice } from "./DefinedTwice";
import { Few } from "./Few";
import { Named, tellApart } from "./Named";
import { RecordIssues, useRecordIssues } from "./RecordIssues";
import { verbOf } from "./verb-of";
import "./inspector.css";

/** Those that are shown as they were written. */
const asWritten = new Set([
  "type",
  "document",
  "heading",
  "route",
  "command",
  "review",
  "profile",
  "release",
]);
/** What a design can say of a function beyond what it is given and gives back.
 * The names are fields of the design. */
const besides = [
  ["errors", "Can fail with"],
  ["allowedErrors", "Allowed errors"],
  ["state", "What it changes"],
  ["mode", "How it runs"],
  ["scope", "Scope"],
  ["profile", "Owner, cancelling and trying again"],
  ["tests", "Tests"],
  ["suite", "Test suite"],
  ["contractRevision", "Version of the design"],
] as const;

/** An empty list says nothing. */
const isSaid = (value: unknown) =>
  value !== undefined && !(Array.isArray(value) && !value.length);

const json = (value: unknown) => JSON.stringify(value, null, 2);
/** Words as words, a list of them line by line; anything else as it is. */
const inWords = (value: unknown) =>
  typeof value === "string" ? (
    value
  ) : Array.isArray(value) && value.every((one) => typeof one === "string") ? (
    value.map((one, i) => <div key={i}>{one}</div>)
  ) : (
    <pre>{json(value)}</pre>
  );

export function DesignRecord({
  detail,
  status,
  revision,
  changes,
  byId,
  impactCount,
  setImpactCount,
  blocked,
  inspect,
  openDocument,
  onOpenCopy,
  onOpenSource,
  onPropose,
}: {
  detail: Detail;
  status: string;
  revision: string;
  changes: number;
  byId: Map<string, ArchitectureEntity>;
  impactCount: number;
  setImpactCount: (next: (now: number) => number) => void;
  blocked: boolean;
  inspect: (id: string) => Promise<unknown>;
  openDocument: (path: string) => Promise<unknown>;
  onOpenCopy: (record: string) => void;
  onOpenSource: ((file: string) => void) | undefined;
  onPropose: (entity: ArchitectureEntity) => void;
}) {
  const { entity, edges, impact } = detail;
  const data = object(detail.data) ? detail.data : {};
  const { kind } = entity;
  const issues = useRecordIssues(entity.id, revision, changes);
  const lists = [
    ["Needed by", impact.direct],
    ["Needed further on", impact.transitive],
    ["In the plan", impact.planning],
  ] as const;
  const apart = tellApart(
    [
      ...edges.map(({ to }) => to),
      ...lists.flatMap(([, ids]) => ids.slice(0, impactCount)),
    ],
    byId,
  );
  const link = (id: string) => (
    <button
      type="button"
      className="text-link opens"
      onClick={() => void inspect(id)}
    >
      <Named id={id} record={byId.get(id)} apart={apart(id)} />
    </button>
  );
  const isNeeded = lists.some(([, ids]) => ids.length > 0);
  return (
    <>
      <p className="inspector-top">
        {kind === "document" || kind === "heading"
          ? "From a document"
          : "From a design"}
      </p>
      <div data-field="title">
        <h2>
          <RecordTitle record={entity} />
        </h2>
      </div>
      {entity.conflictOf && (
        <DefinedTwice id={entity.conflictOf} document={entity.document} />
      )}
      {proseSummary(entity) ? (
        <TextBody text={entity.summary} />
      ) : (
        <p className="record-summary">{entity.summary}</p>
      )}
      {!saysOnlyWhence(status) && (
        <p className="record-state">
          <StateMark state={shownDesignState(status)}>
            {shownItemState(status, "").word +
              (data.status === status ? ", as it says itself" : "")}
          </StateMark>
        </p>
      )}
      <RecordIssues read={issues} onOpenCopy={onOpenCopy} />
      <button
        className="button primary"
        disabled={blocked}
        onClick={() => onPropose(entity)}
      >
        Propose a change
      </button>
      <p className="muted">
        The design stays as it is. Your change becomes a decision in the plan.
      </p>
      {entity.id.startsWith("source:") ? (
        <KeptSource data={data} onOpen={onOpenSource} />
      ) : asWritten.has(kind) ? (
        <>
          <h3>
            {kind === "type" ? "What it is made of" : "As it is written there"}
          </h3>
          <pre>
            {typeof detail.data === "string" ? detail.data : json(detail.data)}
          </pre>
        </>
      ) : (
        <GivenAndBack data={data} />
      )}
      {kind === "function" &&
        besides.some(([field]) => isSaid(data[field])) && (
          <details>
            <summary>When it fails, and what it changes</summary>
            <dl>
              {besides
                .filter(([field]) => isSaid(data[field]))
                .map(([field, word]) => (
                  <div key={field}>
                    <dt>{word}</dt>
                    <dd>{inWords(data[field])}</dd>
                  </div>
                ))}
            </dl>
          </details>
        )}
      {edges.length > 0 && (
        <Few label="Connected with">
          {edges.map((edge, i) => (
            <li key={i}>
              <small className="verb">{verbOf(edge.kind)} </small>
              {edge.unresolved ? (
                <span>
                  {edge.targetName}{" "}
                  <small className="warn">
                    not found, or there is more than one
                  </small>
                </span>
              ) : (
                link(edge.to)
              )}
            </li>
          ))}
        </Few>
      )}
      {Array.isArray(data.edges) && data.edges.length > 0 && (
        <details>
          <summary>How it calls them</summary>
          {data.edges.map((edge, i) => (
            <div key={i}>
              <h4>Call {i + 1}</h4>
              <pre>{json(edge)}</pre>
            </div>
          ))}
        </details>
      )}
      {lists.map(
        ([label, all]) =>
          all.length > 0 && (
            <Few
              key={label}
              label={label}
              total={all.length}
              onMore={() => setImpactCount((n) => n + 100)}
            >
              {all.slice(0, impactCount).map((id) => (
                <li key={id}>{link(id)}</li>
              ))}
            </Few>
          ),
      )}
      {!isNeeded && (
        <p>Nothing in the plan or the designs is known to need it.</p>
      )}
      <p className="muted">
        Read from the designs. What they do not say is missing here.
      </p>
      <Everything detail={detail} byId={byId} apart={apart} />
      <button
        className="text-link"
        onClick={() => void openDocument(entity.document)}
      >
        Open the document
      </button>
    </>
  );
}

function KeptSource({
  data,
  onOpen,
}: {
  data: Record<string, unknown>;
  onOpen: ((file: string) => void) | undefined;
}) {
  const { source, file } = data;
  return (
    <>
      <h3>Its text, as it was kept with the plan</h3>
      <p>The file may have changed since.</p>
      <pre>{typeof source === "string" ? source : "It was not kept."}</pre>
      {typeof file === "string" && onOpen && (
        <button className="button secondary" onClick={() => onOpen(file)}>
          Open {file}
        </button>
      )}
    </>
  );
}

/** In the words of a record's own page (HowItWorks.tsx). */
function GivenAndBack({ data }: { data: Record<string, unknown> }) {
  const given = object(data.args) ? Object.entries(data.args) : [];
  const said: [string, ReactNode][] = [];
  if (given.length)
    said.push([
      "Given",
      given.map(([name, type]) => (
        <div key={name}>
          {name}: {typeof type === "string" ? type : JSON.stringify(type)}
        </div>
      )),
    ]);
  if (data.returns !== undefined)
    said.push(["Gives back", inWords(data.returns)]);
  if (!said.length) return null;
  return (
    <dl>
      {said.map(([word, what]) => (
        <div key={word}>
          <dt>{word}</dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}

/** All that was recorded, also what the page has other words for. */
function Everything({
  detail,
  byId,
  apart,
}: {
  detail: Detail;
  byId: Map<string, ArchitectureEntity>;
  apart: ReturnType<typeof tellApart>;
}) {
  const text = json(detail.data);
  const passes = detail.edges.filter(
    ({ binding }) => binding !== "not-applicable",
  );
  return (
    <details>
      <summary>Everything in the design</summary>
      <dl>
        <div>
          <dt>Recorded as</dt>
          <dd>{detail.entity.status.replaceAll("-", " ")}</dd>
        </div>
        {passes.map((edge, i) => (
          <div key={i}>
            <dt>
              What it passes to{" "}
              <Named
                id={edge.to}
                record={byId.get(edge.to) ?? { name: edge.targetName }}
                apart={apart(edge.to)}
              />
            </dt>
            <dd>{edge.binding}</dd>
          </div>
        ))}
      </dl>
      {text.includes("$exactNumber") && (
        <p>
          A number too exact to show here is marked <code>$exactNumber</code>.
          The document has it as it was written.
        </p>
      )}
      <pre>{text}</pre>
    </details>
  );
}
