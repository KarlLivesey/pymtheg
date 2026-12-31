// SPDX-License-Identifier: MIT
// What was found in the files, by what becomes of it: nothing is taken out or
// replaced without its name.
import {
  claimsNotice,
  noRecordsNotice,
  type SkipReason,
} from "../../../src/architecture/import-policy";
import { AnalysisList } from "../AnalysisList";
import { ImportPaths } from "../ImportPaths";
import { headingOf } from "../markdown-words";
import type { Counts } from "./bringing";
import type { LeftOut } from "./read-files";
import type { Bringing, Preview } from "./useBringing";

const shown = 5;
const n = (count: number) => count.toLocaleString("en");

export function Found({
  bring,
  counts,
  preview,
  asked,
}: {
  bring: Bringing;
  counts: Counts;
  preview: Preview;
  asked: ReadonlySet<string>;
}) {
  const { added, changed, removed, same, stay, elsewhere } = counts;
  const texts = bring.read?.texts;
  const broken = preview.newlyBrokenAuthoredLinks;
  /** What was decided above is told there. */
  const others = (paths: string[]) => paths.filter((path) => !asked.has(path));
  return (
    <>
      <Names
        title="New"
        isAlone={!asked.size && !changed.length && !removed.length}
        paths={added}
        texts={texts}
      />
      <Names
        title="Changed in your files, and replaced here"
        paths={others(changed)}
        texts={texts}
      />
      <Names
        title="No longer among your files, and taken out here too (the history keeps them)"
        paths={others(removed)}
      />
      <Names title="Changed only here, and they stay" paths={others(stay)} />
      <Names
        title="Not among your files, but from elsewhere too, so they stay"
        paths={elsewhere}
      />
      {same.length > 0 && (added.length > 0 || changed.length > 0) && (
        <p>
          {same.length === 1
            ? "One is the same: nothing to do."
            : `${n(same.length)} are the same: nothing to do.`}
        </p>
      )}
      {broken.length > 0 && (
        <div role="alert">
          <p>
            After this,{" "}
            {broken.length === 1
              ? "a link of your plan leads"
              : `${n(broken.length)} links of your plan lead`}{" "}
            nowhere:
          </p>
          <ul>
            {broken.map((link, i) => (
              <li key={i}>
                {link.name}: {link.target}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Noticed warnings={preview.warnings} />
    </>
  );
}

/** What was noticed in the files, without what is said of every plan. */
export function Noticed({ warnings }: { warnings: readonly string[] }) {
  const noticed = warnings.filter(
    (one) => one !== claimsNotice && one !== noRecordsNotice,
  );
  if (!noticed.length) return null;
  return (
    <details open={noticed.length <= 3}>
      <summary>Noticed while reading ({n(noticed.length)})</summary>
      <AnalysisList label="Import notices" rows={noticed}>
        {(warning, i) => <p key={i}>{warning}</p>}
      </AnalysisList>
    </details>
  );
}

/** The first of them by what they are called, and all on demand. */
export function Names({
  title,
  isAlone,
  paths,
  texts,
}: {
  title: string;
  /** The line above says what they are. */
  isAlone?: boolean;
  paths: string[];
  texts?: ReadonlyMap<string, string> | undefined;
}) {
  if (!paths.length) return null;
  return (
    <div className="bring-names">
      {!isAlone && <p>{title}:</p>}
      <ul aria-label={title}>
        {paths.slice(0, shown).map((path) => {
          const text = /\.md$/i.test(path) ? texts?.get(path) : undefined,
            called = text && headingOf(text);
          return (
            <li key={path}>
              {called && <strong>{called}</strong>} <code>{path}</code>
            </li>
          );
        })}
      </ul>
      {paths.length > shown && (
        <ImportPaths title="All of them" paths={paths} />
      )}
    </div>
  );
}

const reasons: Record<SkipReason, string> = {
  "unsupported-type": "Hidden, or of a kind that is not read",
  excluded: "Left out by a pattern",
  "too-large": "Larger than 16 MiB",
  "outside-selection": "Not among the chosen ones",
  "generated-private": "In a folder that is generated or hidden",
  "symbolic-link": "A link to another file",
  "special-file": "No ordinary file",
};
const reasonsShown = 50;

/** What does not come in, by name, and why. */
export function StaysOut({
  bring: { folder },
  leftOut,
}: {
  bring: Bringing;
  leftOut: LeftOut[];
}) {
  const inventory = folder && !("trouble" in folder) ? folder.inventory : null;
  const skipped = inventory?.skipped,
    attached = inventory?.attachments ?? [];
  return (
    <>
      {leftOut.length > 0 && (
        <div className="bring-names">
          <p>
            {leftOut.length === 1
              ? "One stays out:"
              : `${n(leftOut.length)} stay out:`}
          </p>
          <ul aria-label="Files that stay out">
            {leftOut.slice(0, reasonsShown).map(({ path, why }) => (
              <li key={path}>
                <code>{path}</code> {why}
              </li>
            ))}
          </ul>
          {leftOut.length > reasonsShown && (
            <p>and {n(leftOut.length - reasonsShown)} more</p>
          )}
        </div>
      )}
      {attached.length > 0 && (
        <p>
          {attached.length === 1
            ? "One file is only noted, by its name, size and hash. It stays"
            : `${n(attached.length)} files are only noted, by name, size and hash. They stay`}{" "}
          in your folder.
        </p>
      )}
      {!!skipped?.total && (
        <details>
          <summary>
            {n(skipped.total)}{" "}
            {skipped.total === 1 ? "other file is" : "other files are"} not
            taken
          </summary>
          <ul aria-label="Skipped files by reason">
            {Object.entries(skipped.counts).map(([reason, count]) => (
              <li key={reason}>
                {reasons[reason as SkipReason]} ({n(count)})
              </li>
            ))}
          </ul>
          <ul aria-label="Skipped file paths">
            {skipped.paths.slice(0, reasonsShown).map(({ path, reason }) => (
              <li key={path}>
                <code>{path}</code> {reasons[reason]}
              </li>
            ))}
          </ul>
          {skipped.total > reasonsShown && (
            <p>These are the first {reasonsShown}.</p>
          )}
        </details>
      )}
    </>
  );
}
