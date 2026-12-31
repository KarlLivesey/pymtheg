// SPDX-License-Identifier: MIT
import { open, withArchitectureAccess } from "../architecture/access.js";
import {
  sourceRegistry,
  sourceRegistryPath,
} from "../architecture/import-merge.js";
import {
  type ArchitectureImports,
  commitPreparedArchitectureImport,
  createArchitectureImports,
  previewArchitectureImport,
} from "../architecture/imports.js";
import {
  readArchitectureFolder,
  readStoreDocument,
  storeActiveRevisionId,
  storeHasDocument,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { WorkspaceIdentity } from "../shared/workspace.js";
import type { z } from "zod";
import type { importResolutionSchema } from "../architecture/schema.js";
import {
  documentationDirectory,
  projectDocumentationPath,
  documentationChanges,
} from "../shared/document-selection.js";
import { withImportInventory } from "../architecture/import-policy.js";
/** Default discovery is intentionally documentation-focused. Other locations use explicit folder import. */
export async function projectDocumentation(root: string, signal?: AbortSignal) {
  return readArchitectureFolder(root, {
    ...(signal ? { signal } : {}),
    directory: documentationDirectory,
    file: projectDocumentationPath,
  });
}
export interface DocumentationPreviewOptions {
  resolutions?: z.infer<typeof importResolutionSchema>[] | undefined;
  allowBrokenLinks?: boolean | undefined;
  /** Whoever keeps the preview and may commit it later (Studio's page);
   * without it, the preview ends with this call. */
  imports?: ArchitectureImports;
  onPreview?: (preview: {
    token: string;
    documents: { path: string; text: string }[];
  }) => void;
}
export async function previewProjectDocumentation(
  root: string,
  workspace: WorkspaceIdentity,
  commit: boolean,
  signal: AbortSignal,
  options: DocumentationPreviewOptions = {},
) {
  if (options.imports)
    return previewInto(
      options.imports,
      root,
      workspace,
      commit,
      signal,
      options,
    );
  return withArchitectureAccess(root, undefined, (access) =>
    previewInto(
      createArchitectureImports(access),
      root,
      workspace,
      commit,
      signal,
      options,
    ),
  );
}

/** The active revision, and whether `source` is among its sources. */
function headWith(store: ArchitectureStore | null, source: string) {
  const revision = store ? storeActiveRevisionId(store) : null;
  const registry =
    store && revision && storeHasDocument(store, sourceRegistryPath, revision)
      ? [readStoreDocument(store, revision, sourceRegistryPath)]
      : [];
  return {
    revision,
    tracked: sourceRegistry(registry).sources.some((s) => s.id === source),
  };
}

async function previewInto(
  imports: ArchitectureImports,
  root: string,
  workspace: WorkspaceIdentity,
  commit: boolean,
  signal: AbortSignal,
  options: DocumentationPreviewOptions,
) {
  const found = await projectDocumentation(root, signal);
  // Studio pages through the captured paths. Keep the CLI summary compact.
  const listed = options.imports
    ? found.documents
    : found.documents.slice(0, 100);
  const base = {
    total: found.documents.length,
    files: listed.map((d) => d.path),
    filesTruncated: listed.length < found.documents.length,
  };
  const source = {
    id: "project-docs:" + workspace.id,
    label: workspace.name + " documentation",
    kind: "folder" as const,
    selection: "project-documents" as const,
  };
  const { revision, tracked } = headWith(
    await open(imports.architecture),
    source.id,
  );
  if (!found.documents.length && !tracked)
    return { ...base, status: "none" as const, committed: false };
  const preview = await previewArchitectureImport(
    imports,
    "Project documentation",
    {
      // The project itself; its machine path never reaches the design.
      documents: withImportInventory(
        found.documents,
        ".",
        found.excluded,
        source.id,
        found.excludedOmitted,
      ),
      source,
      mode: tracked ? "refresh" : "add",
      resolutions: options.resolutions ?? [],
    },
    signal,
  );
  options.onPreview?.({ token: preview.token, documents: found.documents });
  const blocked =
    !!preview.capacity?.blockedBy ||
    preview.conflicts.length > 0 ||
    (preview.newlyBrokenAuthoredLinks.length > 0 && !options.allowBrokenLinks);
  if (commit && !blocked) {
    const saved = await commitPreparedArchitectureImport(
      imports,
      preview.token,
      signal,
    );
    return {
      ...base,
      status:
        saved.id === revision ? ("unchanged" as const) : ("imported" as const),
      committed: saved.id !== revision,
      revision: saved.id,
      changes: documentationChanges(preview.summary),
      warnings: preview.warnings,
    };
  }
  return {
    ...base,
    status: blocked ? ("needs_review" as const) : ("preview" as const),
    ...(options.imports ? { previewToken: preview.token } : {}),
    committed: false,
    changes: documentationChanges(preview.summary),
    conflicts: preview.conflicts,
    newlyBrokenAuthoredLinks: preview.newlyBrokenAuthoredLinks,
    warnings: preview.warnings,
    review: { ...preview, unchanged: undefined, broughtBefore: undefined },
  };
}
