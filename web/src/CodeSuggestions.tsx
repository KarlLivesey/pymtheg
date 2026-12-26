// SPDX-License-Identifier: MIT
// Code that may be a record's, by the words they share: suggestions, which
// look like none of its links and say why they are made. Where none fits
// clearly that is said first, and what comes nearest only when asked for.
import { Fragment, useState, type RefObject } from "react";
import type {
  RecordCandidates,
  RecordCodeLinks,
} from "../../src/shared/record-code-links";
import { CodeLinkActions, type OpenCode } from "./CodeLinkActions";
import { SaveButton, useSavingWaits } from "./SaveButton";

type Link = RecordCodeLinks["links"][number];

export function CodeSuggestions({
  found: { clear, candidates },
  linked,
  lost,
  onOpenCode,
  fallback,
  previewOf,
  onLink,
  onRelink,
}: {
  found: RecordCandidates;
  /** The record has a link already: these are further code. */
  linked: boolean;
  /** The record's links whose place one of these can take. */
  lost: readonly Link[];
  onOpenCode: OpenCode;
  fallback: RefObject<HTMLElement | null>;
  previewOf: (ref: string) => {
    open: boolean;
    onToggle: () => void;
    onSource: (digest: string) => void;
  };
  onLink: (ref: string, name: string) => Promise<void>;
  onRelink: (link: Link, ref: string, name: string) => Promise<void>;
}) {
  const [asked, setAsked] = useState(false);
  const savingWaits = useSavingWaits();
  return (
    <section aria-label="Candidate code">
      {clear ? (
        <>
          <h4>Suggested, not linked</h4>
          <p className="muted">
            They share words with this record. Nothing is linked until you
            choose.
          </p>
        </>
      ) : (
        <p>
          No {linked && "other "}code clearly fits this record. Search for it
          below
          {candidates.length > 0 && (
            <>
              , or{" "}
              <button
                type="button"
                className="text-link"
                aria-expanded={asked}
                onClick={() => setAsked(!asked)}
              >
                {asked ? "hide what comes nearest" : "see what comes nearest"}
              </button>
            </>
          )}
          .
        </p>
      )}
      {(clear || asked) && (
        <ul className="code-suggestions">
          {candidates.map((c) => (
            <li key={c.ref}>
              <code>{c.identity}</code> ({c.kind}) in{" "}
              <code>
                {c.path}
                {c.line ? ":" + c.line : ""}
              </code>
              {/* Why it is suggested, apart from where it is. */}
              <small className="muted">{c.reason}</small>
              <CodeLinkActions
                id={c.ref}
                onOpenCode={onOpenCode}
                label={`${c.identity} in ${c.path}`}
                fallback={fallback}
                {...previewOf(c.ref)}
              >
                <button
                  type="button"
                  className="text-link"
                  title={savingWaits}
                  aria-disabled={!!savingWaits}
                  onClick={() => void (savingWaits || onLink(c.ref, c.name))}
                >
                  Link {c.name}
                </button>
                {lost.map((link) => (
                  <Fragment key={link.id}>
                    {" "}
                    <SaveButton
                      bar
                      aria-label={`Use ${c.name} for ${link.name}`}
                      onClick={() => void onRelink(link, c.ref, c.name)}
                    >
                      Use it for {link.name}
                    </SaveButton>
                  </Fragment>
                ))}
              </CodeLinkActions>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
