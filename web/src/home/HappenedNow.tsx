// SPDX-License-Identifier: MIT
// What is happening in the project, for whoever looks: one sentence, and what
// is quietly true beside it.
import type { Happened } from "../../../src/architecture/happened";
import { counted } from "../app-helpers";
import { moment } from "./moment";
import "./happened.css";

export function HappenedNow({
  isAwaited,
  sentence,
  found,
  cleanDesigns,
}: {
  /** Not all it says is read yet: only its place is there. */
  isAwaited: boolean;
  sentence: string;
  found: Happened | null;
  /** The designs whose last check found nothing; none where one found
   * something, which is said where one looks for what is wrong. */
  cleanDesigns: number;
}) {
  const last =
    found && "latest" in found.changes ? found.changes.latest[0] : undefined;
  const facts = [
    last && "branch" in found!.changes && (
      <>
        The last change reached {found!.changes.branch}{" "}
        <time dateTime={last.at}>{moment(last.at)}</time>
      </>
    ),
    cleanDesigns > 0 &&
      `${counted(cleanDesigns, "design passes its", "designs pass their")} last check`,
  ].filter(Boolean);
  if (isAwaited)
    return (
      <div className="home-now home-awaited" aria-hidden="true">
        <span />
      </div>
    );
  if (!sentence && !facts.length) return null;
  return (
    <div className="home-now">
      {sentence && <p>{sentence}</p>}
      <small>
        {facts.map((fact, i) => (
          <span key={i}>
            {i > 0 && " · "}
            {fact}
          </span>
        ))}
      </small>
    </div>
  );
}
