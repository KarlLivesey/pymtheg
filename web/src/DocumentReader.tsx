// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { DocumentLineJump, type SourceLine } from "./DocumentLineJump";
import { DocumentTable, markdownDocument } from "./TextGist";
import { documentLink } from "../../src/studio/document-links";
import { documentMatch } from "../../src/shared/document-search";
import { isComposing } from "./search-keys";
import { offsetsToMatch, sourcePage } from "./document-match";
import { textPageCharacters } from "../../src/shared/text-pages";

const maxQueryLength = 256;
type Target = SourceLine | NonNullable<ReturnType<typeof documentMatch>>;

export function DocumentReader({
  path,
  text,
  query: search = "",
  paths,
  fragment,
  onOpen,
}: {
  path: string;
  text: string;
  query?: string;
  paths: ReadonlySet<string>;
  fragment?: string;
  onOpen: (path: string, fragment?: string) => void;
}) {
  const markdown = markdownDocument(path);
  const [source, setSource] = useState(!markdown);
  const [offsets, setOffsets] = useState([0]);
  const [notice, setNotice] = useState("");
  const [jump, setJump] = useState<Target>();
  const [localQuery, setLocalQuery] = useState<string>();
  const projectQuery = search.length <= maxQueryLength ? search : "";
  const query = localQuery ?? projectQuery;
  const [miss, setMiss] = useState("");
  const mark = useRef<HTMLElement>(null);
  const page = sourcePage(text, offsets.at(-1)!, jump);
  const match =
    jump && "query" in jump && jump.query === query ? jump : undefined;
  const target = jump && "line" in jump ? jump : match;
  const visible =
    target &&
    target.start >= page.offset &&
    target.end <= page.offset + page.text.length &&
    target.start !== page.nextOffset;
  function showTarget(found: Target) {
    setMiss("");
    setJump(found);
    setOffsets(offsetsToMatch(text, found));
    setSource(true);
    setNotice("");
  }
  function showMatch(term: string, at?: number) {
    if (at !== undefined && at < 0) return;
    const found = documentMatch(
      text,
      term,
      match && at !== undefined ? { lower: match.lower, at } : undefined,
    );
    // A miss must leave the current source page boundaries intact.
    if (!found) {
      setMiss(term);
      return;
    }
    showTarget(found);
  }
  useEffect(() => {
    if (!jump) return;
    mark.current?.focus({ preventScroll: true });
    mark.current?.scrollIntoView({
      block: "line" in jump ? "start" : "center",
    });
  }, [jump]);
  const preview = useMemo(() => {
    let end = Math.min(text.length, 128000);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    return text.slice(0, end);
  }, [text]);
  const reader = useRef<HTMLElement | null>(null);
  // Generated DOM anchors belong to this reading view, not architecture identities.
  const slug = (children: unknown): string => {
    const content = (value: unknown): string => {
      if (typeof value === "string" || typeof value === "number")
        return String(value);
      if (Array.isArray(value)) return value.map(content).join("");
      if (value && typeof value === "object" && "props" in value)
        return content(
          (value as { props: { children?: unknown } }).props.children,
        );
      return "";
    };
    const base =
      content(children)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-|-$/g, "") || "section";
    return base;
  };
  useEffect(() => {
    if (fragment && !source) setNotice(showFragment(reader.current, fragment));
  }, [fragment, source, text]);
  return (
    <section className="document-reader" aria-label="Retained document">
      <div className="document-reader-toolbar">
        {markdown && (
          <div role="group" aria-label="Document view">
            <button
              type="button"
              className="button secondary"
              aria-pressed={!source}
              onClick={() => setSource(false)}
            >
              Read document
            </button>
            <button
              type="button"
              className="button secondary"
              aria-pressed={source}
              onClick={() => setSource(true)}
            >
              Exact source
            </button>
          </div>
        )}
        {projectQuery.trim() && (
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setLocalQuery(undefined);
              showMatch(projectQuery);
            }}
          >
            Show match in source
          </button>
        )}
        {source && match && (match.previous >= 0 || match.next >= 0) && (
          <>
            <button
              type="button"
              className="button secondary"
              disabled={match.previous < 0}
              onClick={() => showMatch(query, match.previous)}
            >
              Previous match
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={match.next < 0}
              onClick={() => showMatch(query, match.next)}
            >
              Next match
            </button>
          </>
        )}
        <button
          type="button"
          className="text-link"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([text], { type: "text/plain;charset=utf-8" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = path.split("/").at(-1)!;
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download original
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {miss && miss === query && (source || localQuery === undefined) && (
        <p role="status">No match in the document text.</p>
      )}
      {source ? (
        <>
          <form
            className="trace-jump"
            onSubmit={(event) => {
              event.preventDefault();
              if (query.trim()) showMatch(query);
            }}
          >
            <label>
              Find in document
              <input
                className="text-input"
                type="search"
                maxLength={maxQueryLength}
                value={query}
                onChange={(event) => {
                  setLocalQuery(event.target.value);
                  setMiss("");
                }}
              />
            </label>
            <button
              type="submit"
              className="button secondary"
              disabled={!query.trim()}
            >
              Find
            </button>
          </form>
          <DocumentLineJump text={text} onJump={showTarget} />
          <p className="muted">
            Original source · characters {page.offset + (text.length ? 1 : 0)}–
            {page.offset + page.text.length} of {text.length}
            {visible && "line" in target && ` · Line ${target.line}`}
          </p>
          <pre
            key={page.offset}
            className="architecture-document"
            role="region"
            aria-label="Document source"
            tabIndex={0}
          >
            {visible ? (
              <>
                {text.slice(page.offset, target.start)}
                <mark
                  ref={mark}
                  tabIndex={-1}
                  aria-keyshortcuts={match ? "Enter Shift+Enter" : undefined}
                  onKeyDown={(event) => {
                    if (
                      !match ||
                      event.key !== "Enter" ||
                      event.altKey ||
                      event.ctrlKey ||
                      event.metaKey ||
                      isComposing(event)
                    )
                      return;
                    event.preventDefault();
                    showMatch(
                      query,
                      event.shiftKey ? match.previous : match.next,
                    );
                  }}
                >
                  {text.slice(target.start, target.end)}
                </mark>
                {text.slice(target.end, page.offset + page.text.length)}
              </>
            ) : (
              page.text
            )}
          </pre>
          {text.length > textPageCharacters && (
            <div className="document-reader-toolbar">
              <button
                type="button"
                className="button secondary"
                disabled={offsets.length === 1}
                onClick={() => setOffsets((previous) => previous.slice(0, -1))}
              >
                Previous source page
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={page.nextOffset === null}
                onClick={() => {
                  if (page.nextOffset !== null)
                    setOffsets((previous) => [...previous, page.nextOffset!]);
                }}
              >
                Next source page
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {preview.length < text.length && (
            <p className="notice">
              Reading preview shows the first {preview.length.toLocaleString()}{" "}
              of {text.length.toLocaleString()} characters. Exact source pages
              and the download contain the complete document.
            </p>
          )}
          <article ref={reader} className="document-prose">
            <Markdown
              remarkPlugins={[remarkGfm]}
              urlTransform={(url) => url}
              components={{
                img: ({ alt }) => (
                  <span className="document-image-note">
                    [Image: {alt || "no description"}; remote content is not
                    loaded]
                  </span>
                ),
                a: ({ href, children }) => {
                  const target = documentLink(path, href ?? "", paths);
                  if (target.kind === "external")
                    return (
                      <a
                        href={target.href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {children}
                        <span className="sr-only"> (opens externally)</span>
                      </a>
                    );
                  if (target.kind === "unavailable")
                    return (
                      <span title={target.reason}>
                        {children} <small>({target.reason})</small>
                      </span>
                    );
                  return (
                    <a
                      href={"#" + target.fragment}
                      onClick={(event) => {
                        event.preventDefault();
                        if (target.path !== path) {
                          onOpen(target.path, target.fragment);
                          return;
                        }
                        setNotice(
                          showFragment(reader.current, target.fragment),
                        );
                      }}
                    >
                      {children}
                    </a>
                  );
                },
                h1: ({ node, children }) => (
                  <h2
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h2>
                ),
                h2: ({ node, children }) => (
                  <h3
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h3>
                ),
                h3: ({ node, children }) => (
                  <h4
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h4>
                ),
                h4: ({ node, children }) => (
                  <h5
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h5>
                ),
                h5: ({ node, children }) => (
                  <h6
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h6>
                ),
                h6: ({ node, children }) => (
                  <h6
                    id={"reader-" + node?.position?.start.offset}
                    data-fragment={slug(children)}
                    tabIndex={-1}
                  >
                    {children}
                  </h6>
                ),
                table: DocumentTable,
              }}
            >
              {preview}
            </Markdown>
          </article>
        </>
      )}
    </section>
  );
}

// Scrolls the reader to a fragment and returns the notice to show: empty when
// the fragment was found.
function showFragment(reader: HTMLElement | null, fragment: string): string {
  if (!fragment) {
    reader?.scrollIntoView({ block: "start" });
    return "";
  }
  for (const element of reader?.querySelectorAll<HTMLElement>("[id]") ?? [])
    if (element.id === fragment) {
      element.scrollIntoView({ block: "start" });
      element.focus();
      return "";
    }
  const used = new Set<string>();
  for (const heading of reader?.querySelectorAll<HTMLElement>(
    "[data-fragment]",
  ) ?? []) {
    const base = heading.dataset.fragment!;
    let candidate = base,
      suffix = 2;
    while (used.has(candidate)) candidate = `${base}-${suffix++}`;
    used.add(candidate);
    if (candidate === fragment) {
      heading.scrollIntoView({ block: "start" });
      heading.focus();
      return "";
    }
  }
  return `Section “${fragment}” is not in the reading preview. Use Exact source to find it.`;
}
