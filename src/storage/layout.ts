// SPDX-License-Identifier: MIT
/** Project-relative storage names, safe to share with browser clients. */
export const layout = {
  marker: ".pymtheg/project.json",
  settings: ".pymtheg/settings.json",
  planning: ".pymtheg/shared/architecture.sqlite",
  drafts: ".pymtheg/shared/drafts.sqlite",
  /** Held while design data is written or loaded (`design-lock.ts`). */
  designLock: ".pymtheg/shared/design.lock",
  graph: ".pymtheg/rebuildable/graph.sqlite",
  /** Which process keeps the graph current (graph/sync-lease.ts). */
  graphSync: ".pymtheg/rebuildable/graph-sync.lease",
  runs: ".pymtheg/rebuildable/runs.sqlite",
} as const;
export type StorageItem = keyof typeof layout;
/** The committed design folder and the two files `init` starts it with:
 * union merges for the plan order, and an ignore file that keeps Pymtheg's
 * own staging files out of Git while re-including design documents that end
 * in `.tmp` (the parent `.pymtheg/.gitignore` ignores `*.tmp`). */
export const designFolder = ".pymtheg/design";
export const designFolderFiles = {
  ".gitattributes": "plan/order merge=union\n",
  ".gitignore":
    "# Pymtheg's own staging files only; design documents may end in .tmp.\n!*.tmp\n.????????-????-????-????-????????????.tmp\n",
} as const;
/** A staging file the design writer makes beside its target (see `designFolderFiles`). */
export const designStagingName =
  /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
