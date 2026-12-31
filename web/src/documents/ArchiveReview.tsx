// SPDX-License-Identifier: MIT
// What an archive of a whole plan and its history carries.
import type { Archive } from "./useBringing";

function count(value: number, label: string) {
  return `${value} ${label}${value === 1 ? "" : "s"}`;
}
export function ArchiveReview({ archive }: { archive: Archive }) {
  return (
    <section aria-label="History import preview">
      <p>
        {count(archive.revisions, "named revision")} ·{" "}
        {count(archive.activeDocuments, "active document")} ·{" "}
        {count(archive.versions, "plan version")} ·{" "}
        {count(archive.codeLinks, "active code link")} ·{" "}
        {count(archive.verificationRuns, "saved verification run")} ·{" "}
        {archive.hasDraft ? "unfinished draft included" : "no unfinished draft"}
      </p>
      <details>
        <summary>Archive checkpoint and document hash</summary>
        <p>
          Active checkpoint <code>{archive.active}</code>
        </p>
        <p>
          Document set hash <code>{archive.contentHash}</code>
        </p>
      </details>
      <p>
        {archive.keepsCurrent
          ? "Your current architecture stays active. Archived revisions become available in history."
          : "The archive’s current revision becomes active."}{" "}
        Conflicting revision metadata or recovery text will stop the import
        without discarding either version.
      </p>
    </section>
  );
}
