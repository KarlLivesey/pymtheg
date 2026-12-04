// SPDX-License-Identifier: MIT
import { StudioError } from "./service.js";
import { object, body, abortOnClose, type StudioRoute } from "./server-http.js";
// Architecture POST routes: drafts, imports, history, reviews, plans and documents.
export async function architectureWriteRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method === "POST" && url.pathname.startsWith("/api/architecture/")) {
    const data = await body(req, 70 * 1024 * 1024);
    if (url.pathname === "/api/architecture/draft") {
      if (!object(data) || !Number.isSafeInteger(data.version))
        throw new StudioError(400, "Draft revision is required");
      return send(
        await service.saveArchitectureDraft(Number(data.version), data.draft),
      );
    }
    if (url.pathname === "/api/architecture/import-commit") {
      if (!object(data) || typeof data.token !== "string")
        throw new StudioError(400, "Import preview token is required");
      const cancel = abortOnClose(res);
      return send(
        await service.commitPreparedArchitectureImport(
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
          await service.previewArchitectureHistory(data, cancel.signal),
        );
      if (!object(data) || typeof data.token !== "string")
        throw new StudioError(400, "History preview is required");
      return send(
        await service.commitArchitectureHistory(data.token, cancel.signal),
      );
    }
    if (url.pathname === "/api/architecture/history") {
      const cancel = abortOnClose(res);
      return send(await service.importArchitectureHistory(data, cancel.signal));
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
          ? await service.withdrawArchitectureReview(
              data.tip,
              data.active,
              cancel.signal,
              metadata,
            )
          : await service.reviewArchitectureBranch(
              data.tip,
              data.active,
              cancel.signal,
              metadata,
            ),
      );
    }
    if (!object(data) || typeof data.label !== "string")
      throw new StudioError(400, "Name this architecture revision");
    const cancel = abortOnClose(res);
    if (url.pathname === "/api/architecture/import-preview")
      return send(
        await service.previewArchitectureImport(
          data.label,
          data,
          cancel.signal,
        ),
      );
    if (url.pathname === "/api/architecture/import") {
      if (data.bundle)
        return send(
          await service.importArchitectureBundle(
            data.label,
            data.bundle,
            cancel.signal,
          ),
        );
      if (!Array.isArray(data.documents))
        throw new StudioError(400, "Choose documents to import");
      return send(
        await service.importArchitecture(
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
        await service.nameArchitectureVersion(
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
              Number(data.target.itemIndex) < 0)))
      )
        throw new StudioError(400, "Planning record source is invalid");
      return send(
        await service.savePlanItem(
          data.revision,
          data.item,
          data.label,
          cancel.signal,
          data.target as
            | {
                document: string;
                originalId: string;
                itemIndex?: number | undefined;
              }
            | undefined,
        ),
      );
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
      return send(
        await service.editArchitectureDocument(
          data.revision,
          data.path,
          data.text,
          data.label,
          cancel.signal,
          data.createOnly === true,
        ),
      );
    }
  }
  return false;
}
