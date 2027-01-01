// SPDX-License-Identifier: MIT
import { scenarioStatus } from "./run-coverage.js";
import { agentLimits } from "./limits.js";
import {
  evidencePage,
  evidenceSections,
  isEvidenceSection,
  isEventEvidence,
  selectProperties,
} from "./run-evidence.js";
import {
  compareRuns,
  comparisonSections,
  fileChangeKinds,
  findingChangeKinds,
  isComparisonSection,
} from "./run-comparison.js";
import { emissionSections } from "./emissions.js";
import { agentSource, propertyOutput } from "./identities.js";
import { contractDocument } from "../contracts/document.js";
import { emitOutput } from "../contracts/registry.js";
import {
  emitImplementationCheck,
  implementationCheckOptionsSchema,
} from "../contracts/implementation-check.js";
import {
  scaffoldBodyModes,
  outputModes,
  defaultScaffoldBodyMode,
} from "../shared/outputs.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { analysisMethods } from "../reporting/report.js";
import { traceSummary } from "../reporting/trace.js";
import { traceResult } from "./run-trace.js";
import { findingPages, readFindings } from "./check-findings.js";
import type { AgentWorkspace } from "./workspace.js";
import { registerDetailTools } from "./server-details.js";
import {
  page,
  output,
  annotations,
  responseBytes,
  textRange,
} from "./server-shared.js";
import * as agentWorkspace from "./workspace.js";
import * as emissionStore from "./emissions.js";

// Generated implementation checks and scaffolds, and paged run results.
export function registerResultTools(
  server: McpServer,
  workspace: AgentWorkspace,
) {
  const findingsFor = findingPages(workspace.root);
  server.registerTool(
    "emit_implementation_check",
    {
      description:
        "Generate a separate compiler-check file for a named handwritten implementation and its generated contracts. TypeScript checks exact inputs; Go checks pointer method signatures; Rust checks its trait bound. Include this file in the normal build. No files are written and no compiler result is claimed.",
      inputSchema: implementationCheckOptionsSchema
        .extend({ runId: z.string() })
        .strict(),
      annotations,
    },
    async (a, ctx) => {
      const run = await agentWorkspace.get(
        workspace,
        a.runId,
        ctx.mcpReq.signal,
      );
      const ir = await agentWorkspace.typedModel(
        workspace,
        run,
        ctx.mcpReq.signal,
      );
      if (!ir)
        throw Error(
          run.report.diagnostics.some((d) => d.severity === "error")
            ? "This run has error findings and no typed model. Fix the design, check it again and use the new runId."
            : "The typed model for this run cannot be derived again because its source changed. Check the design again and use the new runId.",
        );
      const errors = run.report.diagnostics.filter(
        (d) => d.severity === "error",
      ).length;
      if (errors)
        throw Error(
          `This run has ${errors} error finding${errors === 1 ? "" : "s"}. Fix them, check the design again, then generate its implementation check from the new runId.`,
        );
      const contracts = await emitOutput(
        workspace.outputs,
        contractDocument(ir),
        a.target,
        "fail-fast",
        ctx.mcpReq.signal,
        "contracts",
      );
      return output(emitImplementationCheck(contracts, a));
    },
  );
  server.registerTool(
    "emit_scaffold",
    {
      description:
        "Generate TypeScript, Rust or Go types and function signatures with fail-fast stubs by default (or explicitly empty bodies) from an existing checked run. Does not write files or invent unresolved contracts. This is incomplete scaffolding, not working or verified application code. Large outputs return an emissionId; retrieve exact text with read_scaffold.",
      inputSchema: z
        .object({
          runId: z.string(),
          target: z
            .string()
            .regex(/^[a-z][a-z0-9_-]{0,39}$/)
            .default("typescript"),
          body: z.enum(scaffoldBodyModes).default(defaultScaffoldBodyMode),
          mode: z.enum(outputModes).default("stubs"),
        })
        .strict(),
      annotations,
    },
    async (a, ctx) => {
      const run = await agentWorkspace.get(
        workspace,
        a.runId,
        ctx.mcpReq.signal,
      );
      const ir = await agentWorkspace.typedModel(
        workspace,
        run,
        ctx.mcpReq.signal,
      );
      if (!ir)
        throw Error(
          "No typed model is available for this run. Re-run check_design, then use the new run ID.",
        );
      const emitted = await emitOutput(
        workspace.outputs,
        contractDocument(ir, a.body),
        a.target,
        a.body,
        ctx.mcpReq.signal,
        a.mode,
      );
      const generated = {
        ...emitted,
        symbols: emitted.symbols.map((symbol) => ({
          ...symbol,
          symbolId: agentSource(workspace.root, symbol.symbolId),
          span: {
            ...symbol.span,
            file: agentSource(workspace.root, symbol.span.file),
          },
        })),
      };
      if (ctx.mcpReq.signal.aborted)
        throw Error("Scaffold generation cancelled");
      const artifact = emissionStore.put(
        workspace.emissions,
        run.id,
        generated,
      );
      const errorCount = run.report.diagnostics.filter(
        (d) => d.severity === "error",
      ).length;
      const omitted = generated.contractManifest?.omitted ?? [];
      const baselineReady =
        generated.contractManifest !== undefined &&
        omitted.length === 0 &&
        errorCount === 0;
      const partialReasons = [
        ...(errorCount
          ? [
              `the design has ${errorCount} error finding${errorCount === 1 ? "" : "s"}`,
            ]
          : []),
        ...(generated.contractManifest === undefined
          ? ["this target produced no contract manifest"]
          : []),
        ...(omitted.length
          ? [
              `${omitted.length} declaration${omitted.length === 1 ? " is" : "s are"} omitted from it (${omitted
                .slice(0, 5)
                .map((o) => `${o.name}: ${o.reason}`)
                .join("; ")}${omitted.length > 5 ? "; …" : ""})`,
            ]
          : []),
      ];
      const baseline = {
        complete: baselineReady,
        meaning: baselineReady
          ? "Complete declared-interface coverage. This does not establish implementation behaviour."
          : `Partial contract baseline: ${partialReasons.join(", and ")}. Keep this limitation when comparing later versions.`,
      };
      const complete = {
        ...generated,
        baseline,
        emissionId: artifact.emissionId,
        requiresPaging: false,
        run: agentWorkspace.summary(workspace, run),
      };
      if (responseBytes(complete) <= agentLimits.responseBytes)
        return output(complete);
      return output({
        ...artifact,
        baseline,
        requiresPaging: true,
        readTool: "read_scaffold",
        message:
          "Retrieve source, manifest and details with read_scaffold. Concatenate text pages in nextOffset order; use contentHash to check the complete text.",
        run: agentWorkspace.summary(workspace, run),
      });
    },
  );
  server.registerTool(
    "read_scaffold",
    {
      description:
        "Read exact pages from an immutable generated artifact. Sections: source text, manifest JSON, or details JSON (symbol mappings, notes, dependencies and omissions). This never executes the emitter or writes files. Use nextOffset until null; contentHash covers the complete UTF-8 section.",
      inputSchema: z
        .object({
          emissionId: z.string().min(1).max(80),
          section: z.enum(emissionSections).default("source"),
          ...textRange,
        })
        .strict(),
      annotations,
    },
    (a) =>
      output(
        emissionStore.read(
          workspace.emissions,
          a.emissionId,
          a.section,
          a.offset,
          a.limit,
        ),
      ),
  );
  registerDetailTools(server, workspace);
  server.registerTool(
    "read_run",
    {
      description:
        "Read the summary or a bounded page of findings, costs, property evidence or source-mapped counterexample steps from a prior run. Includes snapshot and current staleness. Use property_index to discover property IDs, outcomes, evidence counts and trace lengths (trace.total) without full derivations. When a finding includes trace.propertyId, use that propertyId in the trace section. Use trace_events with propertyId and an optional exact eventName for recorded operations without state values. Use trace_changes with propertyId and an exact stateName for changes after step zero. Add an exact eventName to select only changes made by that operation. Follow nextOffset by trace step. To read the source of a trace event or event_path step with a span, pass span.file and span.line as file and startLine to read_source with the same runId. For an eventually counterexample, each trace page includes the zero-based loop start (loopsTo) or stops:true when recorded. Use event_coverage for enabled state and transition counts per declared event after complete machine verification. Use event_path for the shortest sequence reaching the required event. Optionally filter by exact eventName including bindings. Follow nextOffset by path step. Find neverEnabledCount in property_index and each B019 notice in findings. Use sampled_events for execution counts per declared event after simulation. Zero means unobserved in these samples. For event_coverage, sampled_events and event_comparison, filter by exact declared eventName without bindings. When event.span.line is present, use event.span.file and event.span.line with read_source on that run. Sections assumptions, obligations, budget_checks and replay_examples page individual entries even when a full property is too large. For replayExampleCount, call try_inputs with this runId and example {propertyId, index} to rerun a recorded example directly. Use a zero-based index within that property. Supply previousRunId with section comparison for findings added or no longer reported, comparison_index for their runId and findingIndex without full details, search_comparison for changed bounds, seeds and tool versions on the same behaviour entry, event_comparison for changed event counts, requirements and shortest paths on the same entry and method, cost_comparison for matching work estimates, unmatched_costs for estimates in only one run, or file_comparison for changed paths and hashes to inspect with read_source.",
      inputSchema: z
        .object({
          runId: z.string(),
          section: z
            .enum([
              "summary",
              "findings",
              "properties",
              ...evidenceSections,
              "costs",
              "trace",
              "trace_changes",
              "trace_events",
              "consumer_findings",
              "consumer_properties",
              ...comparisonSections,
              "plan_impact",
            ])
            .default("summary"),
          propertyId: z.string().optional(),
          analysisMethod: z
            .enum(analysisMethods)
            .optional()
            .describe(
              "For property_index only, page results with this recorded method.",
            ),
          traceOnly: z
            .boolean()
            .optional()
            .describe(
              "In property_index, return only properties with a recorded trace, optionally with analysisMethod. In findings, comparison or comparison_index, return only findings linked to a recorded trace. In file_comparison, combine with findingChange to select and count only linked findings.",
            ),
          stateName: z.string().min(1).optional(),
          eventName: z.string().min(1).optional(),
          zeroTransitionsOnly: z
            .boolean()
            .optional()
            .describe(
              "For event_coverage or sampled_events only, return events with zero recorded transitions. A sample can miss reachable events.",
            ),
          previousRunId: z.string().min(1).optional(),
          file: z
            .string()
            .min(1)
            .optional()
            .describe(
              "Match an exact project-relative path in findings, consumer_findings, comparison, comparison_index or file_comparison. Match a finding’s primary location. Filtered findings include the original findingIndex. Omit file when reading that index. In file_comparison, combine with fileChange or use firstDifference line numbers for read_source when available.",
            ),
          fileChange: z
            .enum(fileChangeKinds)
            .optional()
            .describe(
              "For file_comparison only, select a change kind. Offsets and total refer to all changed paths.",
            ),
          findingChange: z
            .enum(findingChangeKinds)
            .optional()
            .describe(
              "For comparison or comparison_index, select added or no longer reported findings. In file_comparison, select changed files with those findings at their primary location and return the matching findingCount per file. Totals and offsets cover all changes.",
            ),
          findingCode: z
            .string()
            .min(1)
            .optional()
            .describe(
              "Match an exact diagnostic code in findings, consumer_findings, comparison or comparison_index. Combine with file and severity. Omit all filters when reading a findingIndex.",
            ),
          severity: z
            .enum(["error", "warning", "info"])
            .optional()
            .describe(
              "Match this severity in findings, consumer_findings, comparison or comparison_index, optionally with file. Use comparison_index for each change’s runId and findingIndex. Omit all filters when reading a findingIndex.",
            ),
          findingIndex: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe(
              "For findings or consumer_findings, select one zero-based finding and page its related locations with offset and limit.",
            ),
          ...page,
        })
        .strict(),
      annotations,
    },
    async (a, ctx) => {
      const run = agentWorkspace.keptRun(workspace, a.runId);
      const findingSection =
        a.section === "findings" || a.section === "consumer_findings";
      const findingComparison =
        a.section === "comparison" || a.section === "comparison_index";
      if (
        a.findingChange !== undefined &&
        !findingComparison &&
        a.section !== "file_comparison"
      )
        throw Error(
          "Use findingChange only with comparison, comparison_index or file_comparison.",
        );
      const byDiagnostic =
        a.severity !== undefined || a.findingCode !== undefined;
      if (byDiagnostic && !findingSection && !findingComparison)
        throw Error(
          "Use severity or findingCode only with findings, consumer_findings, comparison or comparison_index.",
        );
      if (
        a.file !== undefined &&
        !findingSection &&
        !findingComparison &&
        a.section !== "file_comparison"
      )
        throw Error(
          "Use file only with file_comparison, comparison, comparison_index, findings or consumer_findings.",
        );
      if (
        findingSection &&
        (a.file !== undefined || byDiagnostic || a.traceOnly !== undefined) &&
        (a.findingIndex !== undefined || a.propertyId !== undefined)
      )
        throw Error(
          "Filter findings by file, severity, findingCode or traceOnly without findingIndex or propertyId.",
        );
      if (a.fileChange !== undefined && a.section !== "file_comparison")
        throw Error("Use fileChange only with file_comparison.");
      if (a.analysisMethod !== undefined && a.section !== "property_index")
        throw Error("Use analysisMethod only with property_index.");
      if (
        a.traceOnly !== undefined &&
        a.section !== "property_index" &&
        a.section !== "findings" &&
        !findingComparison &&
        !(a.section === "file_comparison" && a.findingChange !== undefined)
      )
        throw Error(
          "Use traceOnly with property_index, findings, comparison, comparison_index or file_comparison with findingChange.",
        );
      if (
        a.zeroTransitionsOnly !== undefined &&
        a.section !== "event_coverage" &&
        a.section !== "sampled_events"
      )
        throw Error(
          "Use zeroTransitionsOnly only with event_coverage or sampled_events.",
        );
      if (a.section === "trace_events") {
        if (!a.propertyId) throw Error("Supply propertyId for trace_events.");
      } else if (
        a.eventName !== undefined &&
        a.section !== "trace_changes" &&
        a.section !== "event_comparison" &&
        !isEventEvidence(a.section)
      ) {
        throw Error(
          "Use eventName only with trace_events, trace_changes, event_path, event_coverage, sampled_events or event_comparison.",
        );
      }
      if (a.section === "trace_changes") {
        if (!a.stateName || !a.propertyId)
          throw Error(
            "Supply propertyId and an exact stateName for trace_changes.",
          );
      } else if (a.stateName !== undefined) {
        throw Error("Use stateName only with trace_changes.");
      }
      if (
        a.findingIndex !== undefined &&
        (!findingSection || a.propertyId !== undefined)
      )
        throw Error(
          "Use findingIndex only with findings or consumer_findings, without propertyId.",
        );
      if (isComparisonSection(a.section)) {
        if (!a.previousRunId || a.previousRunId === a.runId)
          throw Error("Supply a different previousRunId to compare runs.");
        if (a.propertyId !== undefined)
          throw Error("Omit propertyId when comparing runs.");
        const previous = agentWorkspace.keptRun(workspace, a.previousRunId);
        await agentWorkspace.refreshSources(run, ctx.mcpReq.signal, previous);
        return output(
          compareRuns(workspace.root, run, previous, a.section, a, findingsFor),
          false,
          a.section === "comparison"
            ? "use section comparison_index with the same run IDs and filters, then read findings with each runId and findingIndex without filters."
            : undefined,
        );
      }
      if (a.previousRunId !== undefined)
        throw Error(
          `Use previousRunId only with these sections: ${comparisonSections.join(", ")}.`,
        );
      await agentWorkspace.refreshSources(run, ctx.mcpReq.signal);
      if (isEvidenceSection(a.section)) {
        const result = evidencePage(workspace.root, run, a.section, a);
        const first = result.items[0];
        return output(
          result,
          false,
          first && "example" in first
            ? `the example at offset ${a.offset} is too large for one reply. Use read_replay_example with the same runId, propertyId ${JSON.stringify(first.propertyId)} and index ${first.index} to read it, try_inputs with runId and example {propertyId, index} to rerun it, or offset ${a.offset + 1} to skip it.`
            : undefined,
        );
      }
      const summary = agentWorkspace.summary(workspace, run);
      if (a.section === "summary") {
        if (run.scenario && summary.scenario)
          summary.scenario.status = await scenarioStatus(
            workspace.root,
            run.scenario,
          );
        return output(summary);
      }
      if (a.section === "plan_impact") {
        if (!run.planImpact)
          return output({
            complete: false,
            reason:
              run.planImpactError ??
              "Planning impact was not checked for this run.",
          });
        const { items, ...details } = run.planImpact;
        return output({
          ...details,
          total: items.length,
          offset: a.offset,
          items: items.slice(a.offset, a.offset + a.limit),
          nextOffset:
            a.offset + a.limit < items.length ? a.offset + a.limit : null,
        });
      }
      const allProperties =
        a.section === "consumer_properties"
          ? (run.report.consumers?.results ?? [])
          : run.report.results;
      const properties = selectProperties(
        workspace.root,
        allProperties,
        a.propertyId || undefined,
      );
      if (
        a.section === "trace" ||
        a.section === "trace_changes" ||
        a.section === "trace_events"
      ) {
        const property = properties.find(
          (r) =>
            r.witnessOrDerivation &&
            typeof r.witnessOrDerivation === "object" &&
            "states" in r.witnessOrDerivation,
        );
        if (
          a.section !== "trace" &&
          (properties.length !== 1 || !property || !traceSummary(property))
        )
          throw Error(
            "Choose a unique property with a trace from property_index.",
          );
        if (!property)
          throw Error(
            "No counterexample trace is available for this selection",
          );
        return output(
          traceResult(
            workspace.root,
            run,
            summary,
            property,
            a.offset,
            a.limit,
            a.section === "trace_events"
              ? { eventName: a.eventName }
              : a.stateName !== undefined
                ? { stateName: a.stateName, eventName: a.eventName }
                : undefined,
          ),
        );
      }
      if (a.section === "findings" || a.section === "consumer_findings")
        return readFindings(
          workspace.root,
          run.report,
          summary,
          a.section,
          a,
          findingsFor,
        );
      const end = a.offset + a.limit;
      let overflowHint: string | undefined;
      if (a.section === "costs")
        overflowHint =
          "request a smaller page or a specific property. For individual checks, use section budget_checks.";
      if (a.section === "properties")
        overflowHint =
          "use property_index to find a property, then read individual entries with findings, takes (what it takes for granted), open (why something is not known), assumptions, obligations, budget_checks, event_coverage, event_path, sampled_events or replay_examples.";
      const results =
        a.section === "costs"
          ? properties.filter((r) => r.analysisKind === "cost")
          : properties;
      const total = results.length;
      const items = results
        .slice(a.offset, end)
        .map((r) => propertyOutput(workspace.root, r));
      return output(
        {
          summary,
          total,
          offset: a.offset,
          items,
          nextOffset: end < total ? end : null,
        },
        false,
        overflowHint,
      );
    },
  );
}
