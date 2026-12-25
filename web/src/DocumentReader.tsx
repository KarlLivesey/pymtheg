// SPDX-License-Identifier: MIT
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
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
            <FollowLink
              value={(href) => {
                const target = documentLink(path, href, paths);
                return {
                  target,
                  follow: () => {
                    if (target.kind === "external") return;
                    if (target.kind === "unavailable") return;
                    if (target.path !== path)
                      onOpen(target.path, target.fragment);
                    else
                      setNotice(showFragment(reader.current, target.fragment));
                  },
                };
              }}
            >
              <Markdown
                remarkPlugins={[remarkGfm]}
                urlTransform={(url) => url}
                components={prose}
              >
                {preview}
              </Markdown>
            </FollowLink>
          </article>
        </>
      )}
    </section>
  );
}

/** Where a link of the document leads, and going there. */
const FollowLink = createContext<
  (href: string) => {
    target: ReturnType<typeof documentLink>;
    follow: () => void;
  }
>(() => ({
  target: { kind: "unavailable", reason: "no document" },
  follow: () => {},
}));

function ProseLink({
  href,
  children,
}: {
  href?: string | undefined;
  children?: ReactNode;
}) {
  const { target, follow } = useContext(FollowLink)(href ?? "");
  if (target.kind === "external")
    return (
      <a href={target.href} target="_blank" rel="noopener noreferrer">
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
        follow();
      }}
    >
      {children}
    </a>
  );
}

// Generated DOM anchors belong to this reading view, not architecture identities.
function slug(children: unknown): string {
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
  return (
    content(children)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "section"
  );
}
/** A heading of the document, one level below its own: the page has one. */
const heading = (Level: "h2" | "h3" | "h4" | "h5" | "h6") =>
  function ProseHeading({ node, children }: ExtraProps & Children) {
    return (
      <Level
        id={"reader-" + node?.position?.start.offset}
        data-fragment={slug(children)}
        tabIndex={-1}
      >
        {children}
      </Level>
    );
  };
interface Children {
  children?: ReactNode;
}
// The same for every reading: made anew they would replace what is shown,
// and the focus in it, whenever Studio draws again.
const prose: Components = {
  img: ({ alt }) => (
    <span className="document-image-note">
      [Image: {alt || "no description"}; remote content is not loaded]
    </span>
  ),
  a: ({ href, children }) => <ProseLink href={href}>{children}</ProseLink>,
  h1: heading("h2"),
  h2: heading("h3"),
  h3: heading("h4"),
  h4: heading("h5"),
  h5: heading("h6"),
  h6: heading("h6"),
  table: DocumentTable,
};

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
