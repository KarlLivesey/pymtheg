# Plan versions: what exists and the design on top of it

## What exists

- **Planned items** are records in the native plan document
  `architecture/plan.json` (`pymtheg.plan/v1`): id, kind, title, owner,
  status, `detail` (the note), acceptance, evidence and `links` to other
  records (`depends-on`, `satisfies`, `implements`, …). Every save is a
  checkpoint of the whole architecture (revisions with parent lineage), so
  history comes for free. Writes: `savePlanItem` (one record) and
  `editArchitectureDocument` (a whole document, checked against the revision
  the edit started from).
- **Drafts** (`authoring_draft`, `draft-writer.ts`) hold one unsaved Studio
  form for crash recovery; `finishCommittedDraft` clears it after a confirmed
  save. They are local recovery state, not a set of planned changes, so plan
  versions do not use them.
- **Code links** (`code_links` table, `code-links*.ts`) tie a planning record
  (`plan:R1`) to a graph symbol by path + scoped identity + kind + ordinal,
  verified by a text fingerprint. `resolveAll` computes each link's state
  against the synced graph: ok, changed, moved, ambiguous, missing,
  unverifiable. Every add/refresh/remove is a recorded change.
- **MCP** `requirement_links` runs those link functions as jobs.

## Design

- A version lives in the plan document under `versions` (same file, same
  checkpoints, no new table). Shape: `src/architecture/plan-versions.ts`.
  One open version at most, always the last.
- Entry state stored: `planned`, `dropped`, `carried`; `built` is stored only
  when a version finishes, with the link IDs that built it.
- While open, **built is computed from code links**: at least one link whose
  symbol is present (ok/changed/moved) and that is new or changed since the
  item entered the version (its fingerprint is recorded as a baseline), and no
  link the graph cannot confirm (missing/ambiguous/unverifiable gives
  `unverified`).
- **Finish** refuses while any item is planned or unverified. It records the
  outcome, then starts the next version from the current revision; carried
  items are planned again in it.
- History: every finished version keeps its entries and outcomes; its plan
  text is the plan at the next version's `startedFrom` revision.
- Progress: counts per version and per `group` (a free label per entry).
- Drift (`plan-drift.ts`): planned record links versus resolved graph links
  from code inside one record's linked symbols to another record's; absence is
  `unconfirmed` when an unresolved link or failed file could hide it.

API for Studio and agents: `planVersionStatus({root, version?})`,
`planItemDetail({root, item})` and `changePlanVersion({root, action, …})` in
`src/architecture/plan-versions-store.ts`; `planDrift({root})` in
`src/architecture/plan-drift.ts`. MCP: `plan_versions`.
