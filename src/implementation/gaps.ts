// SPDX-License-Identifier: MIT
import { dependencyHashes } from "./dependencies.js";
import { implementationPlanHashes } from "./plan-hash.js";
import type {
  ImplementationBinding,
  ImplementationState,
} from "./workspace.js";

export const gapStates = [
  "unlinked",
  "missing",
  "unknown",
  "unparsed",
  "declaration-only",
  "empty",
  "fail-fast",
  "body-present",
  "plan-changed",
  "design-missing",
  "design-changed",
  "design-unknown",
  "code-changed",
  "dependency-changed",
] as const;
export type GapState = (typeof gapStates)[number];
export interface GapRow {
  id: string;
  name: string;
  kind: string;
  status: GapState;
  statuses: GapState[];
  reason: string;
  planHash: string;
  binding: ImplementationBinding | null;
  linkCount: number;
  codeLinks: {
    nodeId: string;
    name: string;
    file: string;
    status: GapState;
    statuses: GapState[];
    reason: string;
    body: string | null;
    reviewedRevision?: string;
  }[];
  code: {
    id: string;
    name: string;
    file: string;
    start: number;
    signature: string;
    body: string;
  } | null;
}
export function compareImplementation(
  plan: ImplementationState,
  code: ImplementationState | null,
): GapRow[] {
  const nodes = new Map(
    code?.graph?.nodes.map((node) => [node.id, node]) ?? [],
  );
  const dependencies = dependencyHashes(code?.graph);
  const unresolvedCalls = new Map<string, number>();
  for (const edge of code?.graph?.edges ?? [])
    if (edge.kind === "calls" && edge.resolution === "unresolved")
      unresolvedCalls.set(edge.from, (unresolvedCalls.get(edge.from) ?? 0) + 1);
  const byPlan = new Map<string, ImplementationBinding[]>();
  for (const binding of plan.bindings) {
    const group = byPlan.get(binding.planId) ?? [];
    group.push(binding);
    byPlan.set(binding.planId, group);
  }
  const designByPlan = new Map<
    string,
    NonNullable<ImplementationState["designAttention"]>["issues"]
  >();
  for (const issue of plan.designAttention?.issues ?? []) {
    const group = designByPlan.get(issue.id) ?? [];
    group.push(issue);
    designByPlan.set(issue.id, group);
  }
  const planHash = implementationPlanHashes(plan.documents);
  const order: GapState[] = [
    "missing",
    "unknown",
    "unparsed",
    "design-missing",
    "design-unknown",
    "design-changed",
    "plan-changed",
    "code-changed",
    "dependency-changed",
    "fail-fast",
    "empty",
    "declaration-only",
    "body-present",
  ];
  return plan.index.entities
    .filter((e) => !["document", "owner", "heading"].includes(e.kind))
    .map((e) => {
      const currentPlanHash = planHash(e);
      const evaluated = (byPlan.get(e.id) ?? []).map((binding) => {
        const node = nodes.get(binding.nodeId);
        const findings: { status: GapState; reason: string }[] = [];
        const add = (status: GapState, reason: string) => {
          findings.push({ status, reason });
        };
        for (const issue of designByPlan.get(e.id) ?? []) {
          add(
            issue.kind === "unknown-link-review"
              ? "design-unknown"
              : issue.kind === "broken-link"
                ? "design-missing"
                : "design-changed",
            issue.message,
          );
        }
        if (
          e.status === "source-snapshot-incomplete" ||
          e.status === "source-snapshot-ambiguous"
        ) {
          add(
            "unknown",
            "The linked design is incomplete or ambiguous. Code presence does not resolve the missing design obligations.",
          );
        }
        if (node && code?.graph?.staleFiles.includes(node.span.file)) {
          add(
            "unknown",
            "This source changed during observation. Capture a consistent code version before reviewing the link.",
          );
        }
        if (
          (binding.planHashMode === "intent-v1"
            ? currentPlanHash
            : e.contentHash) !== binding.planHash
        ) {
          add(
            "plan-changed",
            "The plan changed since this implementation link was reviewed.",
          );
        }
        if (!node) {
          const covered =
            (code?.graph?.files.find((f) => f.path === binding.sourceFile)
              ?.coverage?.declarations ??
              code?.graph?.coverage.declarations) === "complete" &&
            code?.graph?.scope.files.includes(binding.sourceFile) &&
            !code?.graph?.staleFiles.includes(binding.sourceFile);
          add(
            covered ? "missing" : "unknown",
            covered
              ? "The linked declaration is absent in the selected covered code version."
              : "The selected observation cannot establish whether this declaration exists. Check its source scope and coverage.",
          );
        } else {
          if (
            node.declarationHash !== binding.declarationHash ||
            node.bodyHash !== binding.bodyHash
          ) {
            add(
              "code-changed",
              "The linked code changed since it was reviewed. Compare it before accepting the new version.",
            );
          }
          if (
            binding.dependencyHash &&
            dependencies.get(node.id) &&
            binding.dependencyHash !== dependencies.get(node.id)
          ) {
            add(
              "dependency-changed",
              "An observed dependency changed since review. Compare captured bindings and resolved callees before accepting this version; dynamic dependencies remain unknown.",
            );
          }
          if (node.body !== "present") {
            add(
              node.body,
              node.body === "fail-fast"
                ? "Only a fail-fast stub is present."
                : node.body === "unparsed"
                  ? "Source syntax is incomplete; implementation body status cannot be established. Inspect the retained source and parse diagnostics."
                  : node.body === "empty"
                    ? "The code body is empty."
                    : "A signature is declared, with no implementation body.",
            );
          }
        }
        if (!findings.length)
          add(
            "body-present",
            "A code body exists. Its behaviour and conformance to the plan are not established.",
          );
        findings.sort(
          (a, b) => order.indexOf(a.status) - order.indexOf(b.status),
        );
        return {
          binding,
          node,
          status: findings[0]!.status,
          statuses: [...new Set(findings.map((f) => f.status))],
          reason:
            findings.map((f) => f.reason).join(" ") +
            (node && unresolvedCalls.get(node.id)
              ? ` ${unresolvedCalls.get(node.id)} outgoing call${unresolvedCalls.get(node.id) === 1 ? " is" : "s are"} unresolved; changes behind ${unresolvedCalls.get(node.id) === 1 ? "this call" : "these calls"} cannot be tracked by this link.`
              : ""),
        };
      });
      const designFindings = designByPlan.get(e.id) ?? [];
      const primary = [...evaluated].sort(
        (a, b) => order.indexOf(a.status) - order.indexOf(b.status),
      )[0];
      const statuses = [
        ...new Set([
          ...evaluated.flatMap((r) => r.statuses),
          ...designFindings.map((i) =>
            i.kind === "unknown-link-review"
              ? ("design-unknown" as const)
              : i.kind === "broken-link"
                ? ("design-missing" as const)
                : ("design-changed" as const),
          ),
        ]),
      ].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const node = primary?.node;
      return {
        id: e.id,
        name: e.name,
        kind: e.kind,
        status: statuses[0] ?? "unlinked",
        statuses: statuses.length ? statuses : ["unlinked"],
        reason: primary
          ? (evaluated.length > 1
              ? `${evaluated.length} linked declarations. `
              : "") + primary.reason
          : [
              designFindings.map((i) => i.message).join(" "),
              "No explicit link to observed code. Any implementation status on this record remains an authored claim.",
            ]
              .filter(Boolean)
              .join(" "),
        planHash: currentPlanHash,
        binding: primary?.binding ?? null,
        code: node
          ? {
              id: node.id,
              name: node.qualifiedName,
              file: node.span.file,
              start: node.span.start,
              signature: node.signature,
              body: node.body,
            }
          : null,
        linkCount: evaluated.length,
        codeLinks: evaluated.slice(0, 20).map((result) => ({
          ...(result.binding.reviewedRevision
            ? { reviewedRevision: result.binding.reviewedRevision }
            : {}),
          nodeId: result.binding.nodeId,
          name: result.node?.qualifiedName ?? result.binding.nodeId,
          file: result.node?.span.file ?? result.binding.sourceFile,
          status: result.status,
          statuses: result.statuses,
          reason: result.reason,
          body: result.node?.body ?? null,
        })),
      };
    });
}
