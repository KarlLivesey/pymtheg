// SPDX-License-Identifier: MIT
import type { Page } from "./SourcePlanLinksCard";

// One page of source components that can be linked or compared.
export function SourcePlanLinksChoices({
  page,
  linked,
  busy,
  comparing,
  onChoose,
  onOffset,
}: {
  page: Page;
  linked: (id: string) => boolean;
  busy: boolean;
  comparing: boolean;
  onChoose: (id: string) => void;
  onOffset: (offset: number) => void;
}) {
  return (
    <>
      {!page.complete && (
        <p role="status">
          This source check has scope limits or incomplete information. These
          choices do not establish a passing check.{" "}
          {page.notices.map((n) => `${n.file}: ${n.message}`).join(" ")}
        </p>
      )}
      {!page.total && (
        <p>
          No matching source components. Create a design in the source
          workspace, save it, then refresh these choices.
        </p>
      )}
      {page.items.map((entry) => (
        <div className="source-link-choice" key={entry.id}>
          <div>
            <code>{entry.signature}</code>
            <p>
              {entry.file} ·{" "}
              {entry.modelStatus === "checked"
                ? "Typed source"
                : entry.modelStatus}
            </p>
          </div>
          <button
            type="button"
            className="button secondary"
            disabled={
              entry.modelStatus === "ambiguous" || busy || linked(entry.id)
            }
            onClick={() => onChoose(entry.id)}
          >
            {comparing ? "Compare " : "Link "}
            {entry.name}
          </button>
        </div>
      ))}
      <p>
        {page.total
          ? `${page.offset + 1}–${page.offset + page.items.length} of ${page.total} matching components`
          : ""}
      </p>
      {page.offset > 0 && (
        <button
          type="button"
          className="button secondary"
          onClick={() => onOffset(Math.max(0, page.offset - 10))}
        >
          Previous components
        </button>
      )}
      {page.nextOffset !== null && (
        <button
          type="button"
          className="button secondary"
          onClick={() => onOffset(page.nextOffset!)}
        >
          More components
        </button>
      )}
    </>
  );
}
