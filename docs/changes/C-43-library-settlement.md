# D24 library settlement and query attribution

A stored library answer is reported as `decidedBy: "toolchain"` only when
its retained `toolchainLibrary` offer matches its stored library key and the
stored evidence is `toolchain-declaring-path`. CLI text and MCP projections
use this shared query attribution. An offer that source-only resolution keeps
out does not receive this label.

Applied library offers use the checkout answer's settlement cleanup. Open
facts (`uncertainty`, `targets`, `targetCount`, `opaqueAttributes`, `cause`,
`assumes`, `blocked`, `receiverGap`, `stdFallbackBlocked`) are removed only
when the stored link takes the answer. Its complete `routeOff` copy remains;
reanalysis restores that copy before recomputing source-only facts. Kept
answers retain their route-off data exactly, plus the existing outcome.
The same parse-fact restoration applies to settled checkout answers.

Library offers now mirror the checkout gate for a complete listed target set
with `conditional-name-may-be-absent`: an external item cannot be one of those
checkout declarations, so no offer is made. The link retains its source-only
answer and records `library:kept:outside-candidate-set`.

The module version remains 51, introduced by the immediately preceding owner
repair. These are fixes to the D24 contract, not a broader coverage claim.
Validation is recorded in `evidence/c-43-owner/settlement-checks.md`.
