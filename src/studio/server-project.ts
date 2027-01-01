// SPDX-License-Identifier: MIT
import { designLeftOut } from "../architecture/left-out.js";
import { decodeUtf8 } from "../shared/text.js";
import { setupProject } from "../project/setup.js";
import { importResolutionSchema } from "../architecture/schema.js";
import {
  projectSetupSchema,
  type ProjectSetup,
} from "../shared/project-setup.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { hash } from "../shared/identity.js";
import { StudioError } from "./service.js";
import { withoutRunBuffers } from "./protocol.js";
import {
  object,
  body,
  abortOnClose,
  omitRunBuffers,
  type StudioRoute,
} from "./server-http.js";
import * as studio from "./service.js";
import { architectureHead } from "../architecture/access.js";
import * as imports from "../architecture/imports.js";
// Project setup, project details and editor recovery. The setup preview is
// kept between requests so an import commits only the reviewed documents.
export function projectRoutes(root: string) {
  let setupPreview: {
    token: string;
    files: { path: string; hash: string }[];
    result: ProjectSetup;
  } | null = null;
  return async ({
    req,
    res,
    url,
    service,
    send,
  }: StudioRoute): Promise<boolean> => {
    if (req.method === "POST" && url.pathname === "/api/project/initialize") {
      const data = await body(req);
      if (
        !object(data) ||
        Object.keys(data).some(
          (key) =>
            ![
              "name",
              "importDocuments",
              "previewToken",
              "resolutions",
              "allowBrokenLinks",
              "trust",
            ].includes(key),
        ) ||
        (data.trust !== undefined &&
          data.trust !== "trusted" &&
          data.trust !== "source-only") ||
        (data.name !== undefined && typeof data.name !== "string") ||
        (data.importDocuments !== undefined &&
          typeof data.importDocuments !== "boolean") ||
        (data.allowBrokenLinks !== undefined &&
          typeof data.allowBrokenLinks !== "boolean")
      )
        throw new StudioError(
          400,
          "Choose a project name and an explicit documentation import option",
        );
      const abort = abortOnClose(res);
      if (data.importDocuments === true || data.resolutions !== undefined) {
        const prepared = setupPreview;
        if (!prepared || data.previewToken !== prepared.token)
          throw new StudioError(
            409,
            "Review the project documentation preview before importing it.",
          );
        for (const file of prepared.files) {
          abort.signal.throwIfAborted();
          try {
            if (
              hash(
                decodeUtf8(await readFile(resolve(root, file.path)), file.path),
              ) !== file.hash
            )
              throw Error("changed");
          } catch {
            throw new StudioError(
              409,
              "Documentation changed after this preview. Review project setup again before importing.",
            );
          }
        }
        if (data.importDocuments === true) {
          if (prepared.result.documentation.review?.capacity?.blockedBy)
            throw new StudioError(
              409,
              "The import exceeds the available design storage.",
            );
          if (prepared.result.documentation.review?.conflicts.length)
            throw new StudioError(
              409,
              "Resolve each document conflict before importing.",
            );
          if (
            prepared.result.documentation.review?.newlyBrokenAuthoredLinks
              .length &&
            !data.allowBrokenLinks
          )
            throw new StudioError(
              409,
              "Review the broken planning links and explicitly accept them before importing.",
            );
          const active = await architectureHead(service.architecture);
          const saved = await imports.commitPreparedArchitectureImport(
            service.imports,
            prepared.token,
            abort.signal,
          );
          setupPreview = null;
          return send(
            projectSetupSchema.parse({
              ...prepared.result,
              documentation: {
                ...prepared.result.documentation,
                previewToken: undefined,
                status: saved.id === active ? "unchanged" : "imported",
                committed: saved.id !== active,
                revision: saved.id,
              },
            }),
          );
        }
      }
      const captured: {
        token: string;
        files: { path: string; hash: string }[];
      }[] = [];
      setupPreview = null;
      const result = projectSetupSchema.parse(
        await setupProject(
          root,
          typeof data.name === "string" ? data.name : undefined,
          false,
          abort.signal,
          {
            imports: service.imports,
            // D22: the setup dialog's answer; none records nothing.
            ...(data.trust === "trusted" || data.trust === "source-only"
              ? { trust: data.trust, by: { kind: "Studio" as const } }
              : {}),
            resolutions:
              data.resolutions === undefined
                ? []
                : importResolutionSchema.array().parse(data.resolutions),
            onPreview: (preview) => {
              captured.push({
                token: preview.token,
                files: preview.documents.map((d) => ({
                  path: d.path,
                  hash: hash(d.text),
                })),
              });
            },
          },
        ),
      );
      const capture = captured.at(-1);
      if (capture) setupPreview = { ...capture, result };
      return send(result);
    }
    if (req.method === "GET" && url.pathname === "/api/project") {
      const project = await studio.project(service);
      if (omitRunBuffers(req))
        project.runs = project.runs.map(withoutRunBuffers);
      return send(project);
    }
    if (req.method === "GET" && url.pathname === "/api/left-out")
      return send({ leftOut: designLeftOut(service.root) ?? null });
    if (req.method === "GET" && url.pathname === "/api/recovery")
      return send(studio.readRecovery(service));
    if (req.method === "POST" && url.pathname === "/api/recovery") {
      const data = await body(req);
      if (!object(data) || !Number.isSafeInteger(data.expectedRevision))
        throw new StudioError(400, "Expected recovery revision");
      return send(
        await studio.saveRecovery(
          service,
          Number(data.expectedRevision),
          data.workspace,
          typeof data.owner === "string" && data.owner.length <= 120
            ? data.owner
            : null,
        ),
      );
    }
    return false;
  };
}
