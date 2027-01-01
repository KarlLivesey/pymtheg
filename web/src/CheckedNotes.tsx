// SPDX-License-Identifier: MIT
// What stands below the results of "What was checked": what they take for
// granted, and the notes for somebody who compares two runs.
import type { ReactNode } from "react";
import {
  type CheckedSaid,
  notRecorded,
} from "../../src/reporting/checked-said";
import {
  takesAllInReach,
  takesForGranted,
} from "../../src/reporting/taken-sentence";
import type { AnalysisResult } from "../../src/reporting/report";
import { displayProjectPaths } from "../../src/shared/display-paths";
import type { Span } from "../../src/shared/identity";
import { useAnalysisPage } from "./AnalysisList";
import { Bracketed, fewRows, Rows } from "./CheckedParts";
import { ProgressAssumptions } from "./ProgressAssumptions";

/** So many lines stand behind one sentence; the others can be found by it. */
const mostPlaces = 12;

/** Never folded away: if one of these is wrong, so is what holds. */
export function Taken({
  said: { takes, isAllInReach, isUnrecorded },
  place,
  rules,
}: {
  said: CheckedSaid;
  place: (span: Span | undefined) => ReactNode;
  rules: readonly AnalysisResult[];
}) {
  if (!takes.length && !isUnrecorded && !rules.length) return null;
  return (
    <section className="your-word" aria-label={takesForGranted}>
      {takes.length > 0 && (
        <>
          <h3>{takesForGranted}</h3>
          <Rows
            rows={takes}
            most={fewRows}
            label="What it takes for granted: pages"
          >
            {({ says, taken }) => {
              const places = taken
                .slice(0, mostPlaces)
                .map(({ span }) => place(span))
                .filter(Boolean);
              return (
                <>
                  {says}{" "}
                  <Bracketed
                    all={places}
                    more={taken.length > mostPlaces && ", …"}
                  />
                </>
              );
            }}
          </Rows>
          {isAllInReach && <p>{takesAllInReach}</p>}
        </>
      )}
      {rules.map((result) => (
        <ProgressAssumptions key={result.propertyId} result={result} />
      ))}
      {isUnrecorded && <p>{notRecorded}</p>}
    </section>
  );
}

/** What nobody needs who reads the panel, and somebody who compares two runs. */
export function Details({
  results,
  notes,
  projectRoot,
}: {
  results: readonly AnalysisResult[];
  notes: readonly string[];
  projectRoot: string;
}) {
  const [{ scope, toolVersions }] = results as [AnalysisResult],
    seeds = new Set(results.flatMap((one) => one.scope.seed ?? [])),
    limits = new Set(
      results.flatMap((one) =>
        Object.entries(one.scope.bounds ?? {}).map(
          ([name, value]) => `${name} ${value}`,
        ),
      ),
    );
  const { page, pager } = useAnalysisPage({
    label: "Notes of the checker: pages",
    rows: notes,
    pageSize: 30,
  });
  return (
    <details className="checked-details">
      <summary>Details</summary>
      <p>
        Snapshot <code>{scope.snapshotHash.slice(0, 12)}</code>
      </p>
      <p>
        {Object.entries(toolVersions)
          .map(([name, version]) => `${name} ${version}`)
          .join(" · ")}
      </p>
      {seeds.size > 0 && <p>Seed: {[...seeds].join(", ")}</p>}
      {limits.size > 0 && <p>{[...limits].join(" · ")}</p>}
      {notes.length > 0 && (
        <>
          <h4>What the checker notes</h4>
          {pager}
          <ul>
            {page.map((note) => (
              <li key={note}>{displayProjectPaths(note, projectRoot)}</li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
