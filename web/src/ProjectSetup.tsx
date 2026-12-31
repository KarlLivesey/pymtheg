// SPDX-License-Identifier: MIT
import { capacitySummary } from "../../src/architecture/import-policy";
import { useState } from "react";
import {
  projectSetupSchema,
  type ProjectSetup as Setup,
} from "../../src/shared/project-setup";
import type { WorkspaceIdentity } from "../../src/shared/workspace";
import { api, ApiError } from "./api";
import { ImportPaths } from "./ImportPaths";
import { answerFor, type Said } from "./documents/answers";
import type { Conflict } from "./documents/useBringing";
import { WhichStays } from "./documents/WhichStays";
import { Button } from "./ui/Button";
import type { z } from "zod";
import type { importResolutionSchema } from "../../src/architecture/schema";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";

/** Documents that are here with other words than in the project's files. */
function TwoVersions({
  conflicts,
  busy,
  onSaid,
}: {
  conflicts: Conflict[];
  busy: boolean;
  onSaid: (choices: z.infer<typeof importResolutionSchema>[]) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Said>>({});
  const said = conflicts.flatMap((one) => {
    const { path, localHash, incomingHash } = one,
      choice = answerFor(one, choices[path]);
    return choice ? [{ path, localHash, incomingHash, choice }] : [];
  });
  return (
    <section
      className="setup-versions"
      aria-label="Documents with two versions"
    >
      <WhichStays
        conflicts={conflicts}
        choices={choices}
        onChoose={(more) => setChoices({ ...choices, ...more })}
        isRenewed
      />
      <Button
        look="primary"
        disabled={busy}
        reason={
          said.length < conflicts.length
            ? conflicts.length === 1
              ? "First say which one stays"
              : "First say which ones stay"
            : undefined
        }
        onClick={() => onSaid(said)}
      >
        See what that does
      </Button>
    </section>
  );
}

function SetupPaths({ title, paths }: { title: string; paths: string[] }) {
  if (!paths.length) return null;
  if (paths.length > 20) return <ImportPaths title={title} paths={paths} />;
  return (
    <div>
      <strong>{title}</strong>
      <ul>
        {paths.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
    </div>
  );
}

export function ProjectSetup({
  name,
  workspace,
  trust: current,
  onUpdate,
  onClose,
}: {
  name: string;
  workspace: WorkspaceIdentity | null;
  /** D22: the trust that applies on this machine (null before init). */
  trust: "trusted" | "source-only" | "unanswered" | null;
  onUpdate: (value: Setup) => void;
  onClose: () => void;
}) {
  const [projectName, setProjectName] = useState(workspace?.name ?? name),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<Setup | null>(null);
  const [allowBrokenLinks, setAllowBrokenLinks] = useState(false);
  // D22: asked when this checkout has no answer on this machine (a new
  // project, or a clone of an initialised one); trusted is preselected.
  const [trust, setTrust] = useState<"trusted" | "source-only">("trusted");
  const ask = !workspace || current === "unanswered";
  async function run(
    importDocuments: boolean,
    resolutions?: z.infer<typeof importResolutionSchema>[],
  ) {
    setBusy(true);
    setError("");
    try {
      const value = projectSetupSchema.parse(
        await api("project/initialize", {
          name: projectName,
          importDocuments,
          allowBrokenLinks,
          ...(ask ? { trust } : {}),
          ...(resolutions ? { resolutions } : {}),
          ...(importDocuments || resolutions
            ? { previewToken: result?.documentation.previewToken }
            : {}),
        }),
      );
      setResult(value);
      if (!importDocuments) setAllowBrokenLinks(false);
      onUpdate(value);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setResult(null);
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  const docs = result?.documentation;
  return (
    <Dialog
      title="Set up this project"
      onClose={() => {
        if (!busy) onClose();
      }}
      actions={
        <>
          <button
            className="button secondary"
            disabled={busy}
            onClick={onClose}
          >
            {result ? "Continue designing" : "Close"}
          </button>
        </>
      }
    >
      <p>
        Start empty or bring in design documents; your code and plans are kept.
      </p>
      <p>Project identity and design files can be committed.</p>
      <p>
        Planning history stays local; Plan → More → Export all history saves a
        file to share.
      </p>
      <Field label="Project name">
        <input
          className="text-input"
          autoFocus
          value={projectName}
          maxLength={160}
          disabled={busy || !!workspace || !!result}
          onChange={(event) => setProjectName(event.target.value)}
        />
      </Field>
      {ask && !result && (
        <fieldset className="trust-question">
          <legend>Do you trust this repository?</legend>
          <label>
            <input
              type="radio"
              name="trust"
              checked={trust === "trusted"}
              disabled={busy}
              onChange={() => setTrust("trusted")}
            />{" "}
            Trusted: the languages' official tools may run on it, which runs its
            build scripts and macros as building it would.
          </label>
          <label>
            <input
              type="radio"
              name="trust"
              checked={trust === "source-only"}
              disabled={busy}
              onChange={() => setTrust("source-only")}
            />{" "}
            Source only: Pymtheg runs none of the repository's code (no build
            scripts, macros or tests) and no Git on it; as your download answer
            allows, a package tool may fetch its declared dependencies into your
            package cache from a copy of the manifests.
          </label>
        </fieldset>
      )}
      {result?.trust && result.trust !== "unanswered" && (
        <p>
          {result.trust === "trusted"
            ? "Trusted: the languages' official tools may run on this project."
            : "Source only: none of the repository's code or Git runs on it; its declared dependencies may be fetched into your package cache, as your download answer allows."}{" "}
          Kept for this checkout in your own Pymtheg configuration, never in the
          repository; run pymtheg trust --revoke to answer again.
        </p>
      )}
      {!result && (
        <button
          className="button primary"
          disabled={busy || !projectName.trim()}
          onClick={() => void run(false)}
        >
          {busy
            ? "Preparing project…"
            : workspace
              ? "Review project setup"
              : "Create project workspace"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {docs && (
        <section
          aria-label="Existing documentation"
          key={docs.previewToken ?? docs.revision}
        >
          {docs.status === "none" ? (
            <p>
              Your workspace is ready. There are no existing design documents to
              import; start with a requirement or a component.
            </p>
          ) : docs.status === "unavailable" ? (
            <p>
              Workspace ready. Documentation could not be previewed:{" "}
              {docs.message}
            </p>
          ) : (
            <>
              <p>
                {docs.total === 0 ? (
                  "No upstream design documents remain. Review the changes below."
                ) : (
                  <>
                    {docs.total} existing{" "}
                    {docs.total === 1 ? "document" : "documents"}
                    {docs.status === "imported"
                      ? " imported into this project"
                      : docs.status === "unchanged"
                        ? ` already ${docs.total === 1 ? "matches" : "match"} the saved architecture`
                        : " found; nothing imported yet"}
                    .
                  </>
                )}
              </p>
              {docs.changes && (
                <section aria-label="Documentation changes">
                  <p>
                    {docs.status === "imported"
                      ? `${docs.changes.added.length} added, ${docs.changes.changed.length} changed, ${docs.changes.removed.length} removed.`
                      : `Importing would add ${docs.changes.added.length}, change ${docs.changes.changed.length} and remove ${docs.changes.removed.length}.`}
                  </p>
                  <SetupPaths
                    title={docs.status === "imported" ? "Added" : "Would add"}
                    paths={docs.changes.added}
                  />
                  <SetupPaths
                    title={
                      docs.status === "imported" ? "Changed" : "Would change"
                    }
                    paths={docs.changes.changed}
                  />
                  <SetupPaths
                    title={
                      docs.status === "imported" ? "Removed" : "Would remove"
                    }
                    paths={docs.changes.removed}
                  />
                </section>
              )}
              {docs.files && (
                <SetupPaths title="Discovered documents" paths={docs.files} />
              )}
              {docs.filesTruncated && (
                <p>Showing the first {docs.files?.length} document paths.</p>
              )}
              {docs.warnings?.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
              {docs.previewToken &&
                docs.review?.capacity &&
                capacitySummary(docs.review.capacity).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              {!!docs.review?.conflicts.length && (
                <TwoVersions
                  key={docs.previewToken}
                  conflicts={docs.review.conflicts}
                  busy={busy}
                  onSaid={(choices) => void run(false, choices)}
                />
              )}
              {!!docs.review?.newlyBrokenAuthoredLinks.length && (
                <section aria-label="Planning links affected by setup">
                  <h3>This import breaks planning links</h3>
                  <ul>
                    {docs.review.newlyBrokenAuthoredLinks.map((link, i) => (
                      <li key={i}>
                        {link.name}: {link.target}
                      </li>
                    ))}
                  </ul>
                  <label>
                    <input
                      type="checkbox"
                      checked={allowBrokenLinks}
                      onChange={(e) => setAllowBrokenLinks(e.target.checked)}
                    />
                    Keep the old revisions and import with these unresolved
                    links
                  </label>
                </section>
              )}
              {(docs.status === "preview" || docs.status === "needs_review") &&
                !docs.review?.capacity?.blockedBy &&
                !docs.review?.conflicts.length && (
                  <button
                    className="button primary"
                    disabled={
                      busy ||
                      (!!docs.review?.newlyBrokenAuthoredLinks.length &&
                        !allowBrokenLinks)
                    }
                    onClick={() => void run(true)}
                  >
                    {busy
                      ? "Importing documents…"
                      : docs.total === 0
                        ? "Apply document removals"
                        : `Import ${docs.total} ${docs.total === 1 ? "document" : "documents"}`}
                  </button>
                )}
              <p>
                Imported text is retained in full. Importing does not verify its
                claims.
              </p>
            </>
          )}
        </section>
      )}
    </Dialog>
  );
}
