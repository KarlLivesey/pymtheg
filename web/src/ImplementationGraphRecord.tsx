// SPDX-License-Identifier: MIT
import type { ImplementationDraft } from "../../src/studio/implementation-draft";
import type { GraphPage } from "../../src/implementation/protocol";
import { ImplementationReview } from "./ImplementationReview";
import type { ImplementationDetail } from "./ImplementationGraphDetailData";
import { ImplementationGraphLinkForm } from "./ImplementationGraphLinkForm";
import { statusText } from "./ImplementationGraphStatus";

/**
 * The selected record: its linked code, retained plan or code source, the
 * connections on this page and, outside the existing-code view, the link form.
 */
export function ImplementationGraphRecord({
  item,
  page,
  detail,
  mode,
  selected,
  planVersion,
  codeVersion,
  busy,
  draft,
  linkTarget,
  note,
  onEdit,
  onLink,
  onUnlink: unlink,
  onReviewRefresh,
  onReviewAccepted,
}: {
  item: GraphPage["items"][number];
  page: GraphPage;
  detail: ImplementationDetail;
  mode: "planned" | "existing" | "gaps";
  selected: string;
  planVersion: string;
  codeVersion: string;
  busy: boolean;
  draft: ImplementationDraft | undefined;
  linkTarget: string;
  note: string;
  onEdit: (
    patch: Partial<Pick<ImplementationDraft, "nodeId" | "note">>,
  ) => void;
  onLink: () => Promise<void>;
  onUnlink: (nodeId: string) => Promise<void>;
  onReviewRefresh: () => Promise<void>;
  onReviewAccepted: () => Promise<void>;
}) {
  const {
    inspectedLink,
    setInspectedLink,
    planDetail,
    detailOffset,
    setDetailOffset,
  } = detail;
  return (
    <>
      <span className="eyebrow">{item.kind}</span>
      <h3>{item.name}</h3>
      <p>{item.reason ?? `Observed ${item.body} in ${item.file}`}</p>
      <code>{item.id}</code>
      {!!item.codeLinks?.length && (
        <section aria-label="Linked implementation declarations">
          <h4>Linked code ({item.linkCount})</h4>
          <ol className="implementation-linked-code">
            {item.codeLinks.map((link) => (
              <li key={link.nodeId}>
                <strong>{link.name}</strong>
                <span>
                  {statusText(link)} · {link.file}
                </span>
                <p>{link.reason}</p>
                <button
                  className="text-link"
                  onClick={() => setInspectedLink(link.nodeId)}
                >
                  Inspect this code
                </button>
                <button
                  className="text-link"
                  disabled={busy || planVersion !== page.activeRevision}
                  onClick={() => void unlink(link.nodeId)}
                  aria-label={`Remove implementation link to ${link.name}`}
                >
                  Remove this link
                </button>
              </li>
            ))}
          </ol>
          {item.linkCount! > item.codeLinks.length && (
            <p>Showing the first {item.codeLinks.length} retained links.</p>
          )}
        </section>
      )}
      {inspectedLink && mode !== "existing" && codeVersion && (
        <ImplementationReview
          key={
            selected +
            ":" +
            inspectedLink +
            ":" +
            planVersion +
            ":" +
            codeVersion
          }
          planId={selected}
          nodeId={inspectedLink}
          planRevision={planVersion}
          codeRevision={codeVersion}
          onClose={() => setInspectedLink("")}
          onRefresh={onReviewRefresh}
          onAccepted={onReviewAccepted}
        />
      )}
      {planDetail?.id === selected && (
        <section aria-label="Retained plan or code source">
          <h4>{mode === "existing" ? "Observed code" : "Retained plan"}</h4>
          {planDetail.fields ? (
            <>
              <dl className="implementation-plan-fields">
                {planDetail.fields.map((field) => (
                  <div key={field.label}>
                    <dt>{field.label}</dt>
                    <dd>
                      {field.text}
                      {field.truncated && (
                        <em> (Shortened; full content below.)</em>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              <details>
                <summary>Original planning record</summary>
                <pre>{planDetail.text}</pre>
              </details>
            </>
          ) : (
            <pre>{planDetail.text}</pre>
          )}
          <p>
            {planDetail.characterOffset + 1}–
            {planDetail.characterOffset + planDetail.text.length} of{" "}
            {planDetail.totalCharacters} characters
          </p>
          <button
            disabled={detailOffset === 0}
            onClick={() => setDetailOffset(Math.max(0, detailOffset - 12000))}
          >
            Previous source
          </button>
          <button
            disabled={planDetail.nextOffset === null}
            onClick={() => setDetailOffset(planDetail.nextOffset!)}
          >
            More source
          </button>
        </section>
      )}
      {(item.signature || item.code?.signature) && (
        <pre>{item.signature ?? item.code?.signature}</pre>
      )}
      <h4>Connections on this page</h4>
      <ul>
        {page.edges
          .filter((e) => e.from === item.id || e.to === item.id)
          .slice(0, 30)
          .map((e, i) => (
            <li key={i}>
              {e.kind} {e.from === item.id ? "to" : "from"}:{" "}
              {e.from === item.id
                ? (e.toName ?? e.to ?? e.targetName ?? "Unnamed target")
                : (e.fromName ?? e.from)}
              {e.unresolved && " (not resolved in this capture)"}
              {e.targetKind &&
                e.targetKind !== "project" &&
                ` · ${e.targetKind.replaceAll("-", " ")}`}
            </li>
          ))}
      </ul>
      {page.edges.filter((e) => e.from === item.id || e.to === item.id).length >
        30 && (
        <p>
          Showing 30 of{" "}
          {
            page.edges.filter((e) => e.from === item.id || e.to === item.id)
              .length
          }{" "}
          connections for this record on this page. Full relationships remain in
          the captured graph export.
        </p>
      )}
      {page.edgesTruncated && (
        <p>
          Only {page.edges.length} of {page.edgeCount} page connections are
          shown.
        </p>
      )}
      {mode !== "existing" && (
        <ImplementationGraphLinkForm
          detail={detail}
          item={item}
          page={page}
          draft={draft}
          linkTarget={linkTarget}
          note={note}
          selected={selected}
          busy={busy}
          planVersion={planVersion}
          onEdit={onEdit}
          onLink={onLink}
        />
      )}
    </>
  );
}
