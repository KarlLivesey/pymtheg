// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { keepAnswers } from "./service-overview.js";
import { personInStudio } from "../architecture/recent-saves.js";
import { architectureLimits } from "../architecture/limits.js";
import { revisionIndex } from "./service-revision-index.js";
import { answerOf, doneOnce, sentOnce } from "./done-once.js";
import { changeDesignCall } from "./design-call.js";
import {
  CodeLinkError,
  createCodeLink,
  refreshCodeLink,
  removeCodeLink,
} from "../architecture/code-links.js";
import {
  linkTargetDigest,
  restoreCodeLink,
} from "../architecture/code-links-edit.js";
import type { StoredCodeLink } from "../architecture/code-links-types.js";
import { StudioError } from "./service.js";
import { namedRecords } from "./service-search.js";
import { planVersionStudioError } from "./server-plan-versions.js";
import { z } from "zod";
import { draftKeySchema } from "../architecture/draft.js";
import { mostFitting } from "../shared/plan-list.js";
import { sayStillFits, takeBackFits } from "./plan-still-fits.js";
import { object, body, abortOnClose, type StudioRoute } from "./server-http.js";
import * as studio from "./service.js";
import * as queries from "./service-architecture-queries.js";
import * as edits from "../architecture/edits.js";
import * as imports from "../architecture/imports.js";
const fitting = z.array(z.string()).min(1).max(mostFitting);
const stillFits = z.object({
  revision: z.string(),
  cause: z.string(),
  records: fitting,
});
const fitsBack = z.object({ saved: z.string(), records: fitting });
const intoVersion = z
  .object({
    version: z.string().min(1).max(60).nullable(),
    group: z.string().max(120).optional(),
  })
  .strict()
  .optional();
/** Reload the links if the one Studio showed has changed or disappeared. */
function linkChanged(error: unknown): never {
  if (error instanceof CodeLinkError) {
    if (error.code === "link-changed")
      throw new StudioError(409, error.message);
    if (error.code === "link-not-found")
      throw new StudioError(
        409,
        "This link no longer exists. Review the current linked code.",
      );
  }
  throw error;
}

/** A save's paths the shared design and a private source both hold. */
async function conflictsOf(service: studio.StudioService) {
  const conflicts = await queries.architecturePrivateConflicts(
    service.architecture,
  );
  return conflicts.length ? { privateConflicts: conflicts } : {};
}
/** What the last changes of code links replaced, to be put back while the
 * page still offers it. */
type LinkChange = { before: StoredCodeLink; after: StoredCodeLink };
const linksBefore = new WeakMap<
  studio.StudioService,
  Map<string, LinkChange>
>();
const linksKept = 20;
function keepLinkBefore(
  service: studio.StudioService,
  before: StoredCodeLink,
  after: StoredCodeLink,
) {
  const kept = linksBefore.get(service) ?? new Map<string, LinkChange>();
  linksBefore.set(service, kept);
  const undo = randomUUID();
  kept.set(undo, { before, after });
  if (kept.size > linksKept) kept.delete(kept.keys().next().value!);
  return undo;
}

/** A link write's answer with the paths the shared design and a private
 * source both hold, read after the write. */
async function withConflicts<T extends object>(
  service: studio.StudioService,
  answer: T,
) {
  return { ...answer, ...(await conflictsOf(service)) };
}

// Architecture POST routes: drafts, imports, history, reviews, plans and documents.
export async function architectureWriteRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method === "POST" && url.pathname === "/api/design-keep")
    return send(
      await keepAnswers(service, await body(req), abortOnClose(res).signal),
    );
  if (req.method === "POST" && url.pathname.startsWith("/api/architecture/")) {
    const upload =
      url.pathname === "/api/architecture/import-preview" ||
      url.pathname === "/api/architecture/import";
    const data = await body(req, {
      maxBytes: upload ? architectureLimits.uploadBytes : 70 * 1024 * 1024,
    });
    // Requirement links: the record's code, linked from the last code index.
    if (url.pathname === "/api/architecture/code-links/add") {
      if (
        !object(data) ||
        typeof data.record !== "string" ||
        typeof data.selector !== "string"
      )
        throw new StudioError(400, "Choose a record and the code to link.");
      const result = await createCodeLink({
        root: service.root,
        record: data.record,
        selector: data.selector,
        noSync: true,
        signal: abortOnClose(res).signal,
      });
      return send(
        await withConflicts(service, {
          status: result.status,
          message: result.message,
          // What takes it back again.
          ...(result.status === "created" && result.link
            ? {
                link: result.link.id,
                target: linkTargetDigest(result.link),
                // The link is made, whether its name can be read or not.
                title: await namedRecords(service.architecture, [
                  result.link.record,
                ]).then(
                  ({ items }) => items[0]?.name,
                  () => undefined,
                ),
              }
            : {}),
        }),
      );
    }
    if (url.pathname === "/api/architecture/code-links/remove") {
      if (
        !object(data) ||
        typeof data.link !== "string" ||
        (data.expectedTarget !== undefined &&
          typeof data.expectedTarget !== "string")
      )
        throw new StudioError(400, "Choose the link to remove.");
      // The link's target as the page showed it: a changed link is kept.
      await removeCodeLink({
        root: service.root,
        link: data.link,
        signal: abortOnClose(res).signal,
        ...(data.expectedTarget !== undefined
          ? { expectedTarget: data.expectedTarget }
          : {}),
      }).catch(linkChanged);
      return send(await withConflicts(service, { status: "removed" }));
    }
    if (url.pathname === "/api/architecture/code-links/refresh") {
      // A replacement must name the exact search hit and the target reviewed.
      if (
        !object(data) ||
        typeof data.link !== "string" ||
        (data.expectedSource !== undefined &&
          (typeof data.expectedSource !== "string" ||
            !/^[a-f0-9]{64}$/.test(data.expectedSource) ||
            data.to !== undefined)) ||
        (data.expectedRecord !== undefined &&
          typeof data.expectedRecord !== "string") ||
        (data.expectedTarget !== undefined &&
          typeof data.expectedTarget !== "string")
      )
        throw new StudioError(400, "Choose the link to accept.");
      if (
        data.to !== undefined &&
        (typeof data.to !== "string" ||
          !/^symbol:[a-f0-9]{64}$/.test(data.to) ||
          !data.expectedTarget)
      )
        throw new StudioError(400, "Choose the link and its replacement.");
      // The link's target as the page showed it: a changed link is kept.
      const result = await refreshCodeLink({
        root: service.root,
        link: data.link,
        ...(data.expectedSource !== undefined
          ? { expectedSource: data.expectedSource }
          : {}),
        ...(data.expectedRecord !== undefined
          ? { expectedRecord: data.expectedRecord }
          : {}),
        ...(data.to !== undefined ? { to: data.to } : {}),
        noSync: true,
        signal: abortOnClose(res).signal,
        ...(data.expectedTarget !== undefined
          ? { expectedTarget: data.expectedTarget }
          : {}),
      }).catch(linkChanged);
      const undo =
        result.status === "refreshed"
          ? keepLinkBefore(service, result.before.link, result.link)
          : undefined;
      return send(
        await withConflicts(service, {
          status: result.status,
          message: result.message,
          ...(undo ? { undo } : {}),
        }),
      );
    }
    if (url.pathname === "/api/architecture/code-links/undo") {
      const kept =
        object(data) && typeof data.undo === "string"
          ? linksBefore.get(service)?.get(data.undo)
          : undefined;
      if (!kept)
        throw new StudioError(
          409,
          "Studio no longer has what it was before. Nothing was changed.",
        );
      await restoreCodeLink({ root: service.root, ...kept }).catch(linkChanged);
      return send(await withConflicts(service, { status: "restored" }));
    }
    if (url.pathname === "/api/architecture/draft") {
      if (!object(data) || !Number.isSafeInteger(data.version))
        throw new StudioError(400, "Draft revision is required");
      // `tab`: the tab whose draft this is; `adopt`: the other tab whose
      // draft it takes over.
      const tab = draftKeySchema.optional().safeParse(data.tab),
        adopt = z
          .object({ tab: draftKeySchema, version: z.number().int().min(0) })
          .optional()
          .safeParse(data.adopt);
      if (!tab.success || !adopt.success || (adopt.data && !tab.data))
        throw new StudioError(400, "Invalid draft tab");
      return send(
        await studio.saveArchitectureDraft(
          service,
          Number(data.version),
          data.draft,
          tab.data,
          adopt.data,
        ),
      );
    }
    if (url.pathname === "/api/architecture/import-commit") {
      if (!object(data) || typeof data.token !== "string")
        throw new StudioError(400, "Import preview token is required");
      const cancel = abortOnClose(res);
      return send(
        await imports.commitPreparedArchitectureImport(
          service.imports,
          data.token,
          cancel.signal,
        ),
      );
    }
    if (
      url.pathname === "/api/architecture/history-preview" ||
      url.pathname === "/api/architecture/history-commit"
    ) {
      const cancel = abortOnClose(res);
      if (url.pathname.endsWith("preview"))
        return send(
          await imports.previewArchitectureHistory(
            service.imports,
            data,
            cancel.signal,
          ),
        );
      if (!object(data) || typeof data.token !== "string")
        throw new StudioError(400, "History preview is required");
      return send(
        await imports.commitArchitectureHistory(
          service.imports,
          data.token,
          cancel.signal,
        ),
      );
    }
    if (url.pathname === "/api/architecture/history") {
      const cancel = abortOnClose(res);
      return send(
        await imports.importArchitectureHistory(
          service.architecture,
          data,
          cancel.signal,
        ),
      );
    }
    if (
      url.pathname === "/api/architecture/review-branch" ||
      url.pathname === "/api/architecture/withdraw-review"
    ) {
      if (
        !object(data) ||
        typeof data.tip !== "string" ||
        typeof data.active !== "string"
      )
        throw new StudioError(400, "Choose a branch and current version");
      if (
        (data.reviewer !== undefined &&
          (typeof data.reviewer !== "string" || data.reviewer.length > 200)) ||
        (data.reason !== undefined &&
          (typeof data.reason !== "string" || data.reason.length > 4000))
      )
        throw new StudioError(
          400,
          "Keep the reviewer under 200 characters and review notes under 4,000",
        );
      const metadata = {
        ...(typeof data.reviewer === "string"
          ? { reviewer: data.reviewer }
          : {}),
        ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
      };
      const cancel = abortOnClose(res);
      return send(
        url.pathname.endsWith("withdraw-review")
          ? await edits.withdrawArchitectureReview(
              service.architecture,
              data.tip,
              data.active,
              cancel.signal,
              metadata,
            )
          : await edits.reviewArchitectureBranch(
              service.architecture,
              data.tip,
              data.active,
              cancel.signal,
              metadata,
            ),
      );
    }
    if (url.pathname === "/api/architecture/restore") {
      if (!object(data) || typeof data.revision !== "string")
        throw new StudioError(400, "Choose the version to restore");
      return send(
        await edits.restoreArchitectureRevision(
          service.architecture,
          data.revision,
          abortOnClose(res).signal,
          personInStudio,
          typeof data.expected === "string" ? data.expected : undefined,
        ),
      );
    }
    if (url.pathname === "/api/architecture/design-call")
      return send(
        await changeDesignCall(service, data, abortOnClose(res).signal),
      );
    if (url.pathname === "/api/architecture/still-fits") {
      const given = stillFits.safeParse(data);
      if (!given.success) throw new StudioError(400, "Choose what still fits");
      const { signal } = abortOnClose(res),
        by = { ...given.data, source: personInStudio };
      return send(await sayStillFits(service, by, signal));
    }
    if (url.pathname === "/api/architecture/still-fits/undo") {
      const given = fitsBack.safeParse(data);
      if (!given.success)
        throw new StudioError(400, "Choose what to take back");
      const { signal } = abortOnClose(res),
        by = { ...given.data, source: personInStudio };
      return send(await takeBackFits(service, by, signal));
    }
    if (!object(data) || typeof data.label !== "string")
      throw new StudioError(400, "Name this architecture revision");
    const cancel = abortOnClose(res);
    if (url.pathname === "/api/architecture/import-preview")
      return send(
        await imports.previewArchitectureImport(
          service.imports,
          data.label,
          data,
          cancel.signal,
        ),
      );
    if (url.pathname === "/api/architecture/import") {
      if (data.bundle)
        return send(
          await imports.importArchitectureBundle(
            service.architecture,
            data.label,
            data.bundle,
            cancel.signal,
          ),
        );
      if (!Array.isArray(data.documents))
        throw new StudioError(400, "Choose documents to import");
      return send(
        await imports.importArchitecture(
          service.architecture,
          data.label,
          data.documents as import("../architecture/schema.js").ArchitectureDocument[],
          cancel.signal,
        ),
      );
    }
    if (url.pathname === "/api/architecture/checkpoint") {
      if (typeof data.revision !== "string")
        throw new StudioError(400, "Choose the current architecture version");
      return send(
        await edits.nameArchitectureVersion(
          service.architecture,
          data.revision,
          data.label,
          cancel.signal,
        ),
      );
    }
    if (url.pathname === "/api/architecture/plan") {
      if (typeof data.revision !== "string")
        throw new StudioError(400, "Previous revision is required");
      if (
        data.target !== undefined &&
        (!object(data.target) ||
          typeof data.target.document !== "string" ||
          typeof data.target.originalId !== "string" ||
          (data.target.itemIndex !== undefined &&
            (!Number.isSafeInteger(data.target.itemIndex) ||
              Number(data.target.itemIndex) < 0)) ||
          (data.target.backTo !== undefined &&
            typeof data.target.backTo !== "string"))
      )
        throw new StudioError(400, "Planning record source is invalid");
      const target = data.target as
        | {
            document: string;
            originalId: string;
            itemIndex?: number;
            backTo?: string;
          }
        | undefined;
      const into = intoVersion.safeParse(data.into);
      if (!into.success || (into.data && target))
        throw new StudioError(400, "Choose the version for the new record");
      const once = sentOnce.optional().safeParse(data.once);
      if (!once.success) throw new StudioError(400, "The key is invalid");
      const save = (signal: AbortSignal) =>
        studio
          .savePlanItem(
            service,
            data.revision as string,
            data.item,
            data.label as string,
            signal,
            target,
            personInStudio,
            into.data,
          )
          .catch((error: unknown) => {
            throw planVersionStudioError(error);
          });
      if (once.data) {
        const done = await doneOnce(service, once.data, async () => {
          // It goes on when the page is left: its answer is asked for again.
          const { id, entity, contentHash, place } = await save(
            new AbortController().signal,
          );
          if (!entity)
            throw Error("Saved record is not present in the returned revision");
          const { title } = data.item as { title: string };
          const entry = place?.entry ?? null;
          return { id, record: entity, title, contentHash, entry };
        });
        return send({ ...answerOf(done), ...(await conflictsOf(service)) });
      }
      const saved = await save(cancel.signal);
      // `answer: "saved"`: only the new revision and the saved record's ID,
      // not the whole index (megabytes for a large plan); Studio reloads
      // what it shows.
      if (data.answer !== "saved")
        return send(
          await withConflicts(service, {
            ...(await revisionIndex(service.architecture, saved.id))!.index,
            record: saved.record,
          }),
        );
      if (!saved.entity)
        throw new StudioError(
          500,
          "Saved record is not present in the returned revision",
        );
      return send({
        id: saved.id,
        record: saved.entity,
        ...(await conflictsOf(service)),
      });
    }
    if (url.pathname === "/api/architecture/document") {
      if (
        typeof data.revision !== "string" ||
        typeof data.path !== "string" ||
        typeof data.text !== "string"
      )
        throw new StudioError(
          400,
          "Document and previous revision are required",
        );
      const saved = await edits.editArchitectureDocument(
        service.architecture,
        data.revision,
        data.path,
        data.text,
        data.label,
        cancel.signal,
        data.createOnly === true,
        undefined,
        personInStudio,
      );
      // `answer: "saved"`: only the new revision, not the whole index (tens
      // of megabytes for a large design); Studio reloads what it shows.
      return send(
        await withConflicts(
          service,
          data.answer === "saved"
            ? { id: saved.id }
            : (await revisionIndex(service.architecture, saved.id))!.index,
        ),
      );
    }
  }
  return false;
}
