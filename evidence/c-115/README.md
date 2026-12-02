# C-115 Avoid building a project model for a retry that cannot match

An unchanged index retries a readable TypeScript failure whose content is
uncertified. The retry shortcut can only reconstruct the single diagnostic
from a broken configuration. A stored failure with richer diagnostics or
analysis metadata cannot equal that result. The preflight declines this
shortcut before building its project model. Full analysis still retries the
file and reads the installed declarations normally.

The pinned Node 24.21.0 control indexes four fixtures twice. The warm
model count falls from two to one for the JavaScript syntax failure,
with and without a local installed declaration. It stays at one for a
broken configuration and zero for a clean warm index. Every compared
graph row, diagnostic, and analysis path matches across builds. The
broken-configuration re-index control and all six analysis-path tests
pass, along with the core build and formatting.

The full Microsoft TypeScript pin has not been replayed for this change.
The measured result is one avoided model construction, with full analysis
still required for the syntax failures.
[Counts and installed context proof](model-counts.json)

Use the pinned server and two disposable builds with their own
dependencies. Put their `dist` directories at `before/dist` and
`after/dist` under the same scratch directory. Keep the workspace that
holds `scripts/reindex/dump.mjs` as the second argument. The driver
instruments both compiled copies, leaving the production build alone.

```sh
unset NODE_OPTIONS
node evidence/c-115/model-builds.mjs "$PYM_SCRATCH" "$PWD"
```
