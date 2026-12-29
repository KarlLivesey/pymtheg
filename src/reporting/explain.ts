// SPDX-License-Identifier: MIT
import type { Finding, Span } from "../shared/identity.js";
import { lineOf, lineStarts } from "../shared/lines.js";
import type { Report } from "./report.js";
import type { ProjectIR } from "../semantic/core.js";
import { saidOfAbout } from "./explain-about.js";
import { guidance } from "./explain-guidance.js";
export interface SourceLocation extends Span {
  line: number | null;
  column: number | null;
  excerpt: string | null;
}
export interface ExplainedFinding extends Finding {
  title: string;
  why: string;
  nextStep: string;
  evidenceNote: string;
  location: SourceLocation;
  relatedLocations: SourceLocation[];
}

/** Only offer to edit the scenario for findings about its examples. */
export function scenarioGuidance({ code, message }: Finding) {
  if (code === "B014") return guidance.B014;
  if (code !== "B001") return;
  const reason = message.replace(/^Error: /, "");
  const name =
    /^Provide (?:an explicit finite domain|explicit finite (?:list|map|set) inputs) for (\S+)/.exec(
      reason,
    )?.[1];
  if (name)
    return {
      title: `Choose examples for ${name}`,
      why: `The checker needs a finite set of values for ${name} and cannot determine it automatically.`,
      nextStep: `Add examples for ${name} to the scenario and run again. Include values on both sides of any decision. The result covers only the values you supply.`,
    };
  if (/^Unused (inputs|results) scope key /.test(reason))
    return {
      title: "Check the unused scenario entries",
      why: "The listed examples did not constrain this flow. The checker cannot confirm the scenario you requested.",
      nextStep:
        "Check the input and operation names and which calls the flow reaches. Correct or remove the unused entries in the scope JSON and run again.",
    };
  // The decoder ends value errors with the one-based path used by Studio.
  const example =
    /\((inputs|results)\.([^()\s]+ example \d+(?: \/ [^()]+)?)\)$/.exec(reason);
  if (example)
    return {
      title: `Correct ${example[2]}`,
      why: `The checker could not use this ${example[1] === "inputs" ? "input" : "operation outcome"} in the scenario.`,
      nextStep: `Check ${example[2]} under ${example[1]} against the declared type and bounds. Correct the example and run again.`,
    };
}

// Related files have their own results and share the captured source locations.
function* findingResults(report: Report) {
  yield* report.results;
  if (report.consumers?.diagnostics.length) yield* report.consumers.results;
}

function findingSources(report: Report) {
  // A page can refer to just a few files in a large snapshot.
  const sources = new Map<string, { text: string; starts?: number[] }>();
  for (const { file, text } of report.snapshot.files)
    sources.set(file, { text });
  return (span: Span) => sources.get(span.file);
}

export function findingPresenter(
  report: Report,
  sourceAt = findingSources(report),
) {
  function location(span: Span): SourceLocation {
    const source = sourceAt(span);
    if (!source) return { ...span, line: null, column: null, excerpt: null };
    const starts = (source.starts ??= lineStarts(source.text));
    const line = lineOf(starts, span.start);
    const start = starts[line - 1]!,
      end = starts[line] ?? source.text.length;
    return {
      ...span,
      line,
      column: span.start - start + 1,
      excerpt: source.text.slice(start, Math.min(end, start + 800)).trimEnd(),
    };
  }
  const key = (d: Finding) =>
    JSON.stringify([d.code, d.span.file, d.span.start, d.message]);
  const evidence = new Map<string, Set<string>>();
  for (const result of findingResults(report))
    for (const diagnostic of result.diagnostics) {
      const id = key(diagnostic),
        notes = evidence.get(id) ?? new Set<string>();
      const method = {
        structural: "Derived from the declared types and control flow.",
        abstract_interpretation:
          "A conservative check of the modelled paths; the risk may need a feasibility check.",
        simulation: "Explored through sampled runs within the recorded limits.",
        finite_model_check:
          "Checked within the recorded finite model and bounds.",
        heuristic: "An investigation suggestion, not a proof.",
      }[result.method];
      const completion =
        result.completion === "complete"
          ? "This check finished."
          : result.completion === "incomplete"
            ? "Related checks remain incomplete until their missing conditions are resolved."
            : `This check did not finish: ${result.completion.replaceAll("_", " ")}.`;
      notes.add(
        diagnostic.code === "B001" && result.analysisKind === "behaviour"
          ? "The checker could not build the model. Behaviour checking remains incomplete."
          : `${method} ${completion}`,
      );
      evidence.set(id, notes);
    }
  return (finding: Finding): ExplainedFinding => {
    const notes = [...(evidence.get(key(finding)) ?? [])];
    let help = guidance[finding.code] ?? {
      title: finding.message,
      why: "This finding concerns the declared model at the source location shown.",
      nextStep:
        "Inspect the source, related declarations and property evidence before changing the design.",
    };
    if (finding.code === "E001") {
      const expression = sourceAt(finding.span)?.text.slice(
        finding.span.start,
        finding.span.end,
      );
      if (
        expression &&
        expression.length <= 400 &&
        /^[A-Za-z_][\w.]*\s*\(/.test(expression)
      )
        help = {
          ...help,
          nextStep: `In a flow, use call ${expression} as result; then use result in later expressions. In a pure rule, move this operation to its caller and pass the value into the rule.`,
        };
    }
    if (finding.code === "E002") {
      const effect = finding.message.match(
        /does not cover ([A-Za-z_][\w.]*)/,
      )?.[1];
      if (effect) {
        const pure = finding.message.startsWith("Pure rule"),
          name = finding.path?.[0];
        help = {
          title: pure
            ? "This pure decision changes something"
            : "A declared effect is missing",
          why: pure
            ? "Pure rules cannot perform service or resource effects."
            : `This path can perform ${effect}, which its interface does not declare.`,
          nextStep: pure
            ? `Move the ${effect} work into an operation or flow; keep the rule pure.`
            : `If this effect is intended, add ${effect} to effects(...)${name ? " on " + name : ""}. Otherwise remove the work that causes it. Ownership and cleanup still need their own checks.`,
        };
      }
    }
    if (finding.code === "P002")
      help = {
        ...help,
        nextStep: `${finding.message.replace(/\.$/, "")}. Correct this location first; use “Add a block” for a valid starting shape.`,
      };
    if (
      finding.code === "R002" &&
      finding.message.endsWith("(during cancellation cleanup)")
    ) {
      const transition = /Illegal transition [\w.]+: ([\w.]+) -> ([\w.]+)/.exec(
        finding.message,
      );
      help = {
        ...help,
        title: "Cancellation cleanup is not valid from every reachable state",
        why: "Cancellation can follow any earlier step, including a path that has already completed cleanup. This handler must work from every state it can encounter.",
        nextStep:
          transition && transition[1] === transition[2]
            ? `This path is already in ${transition[1]}. If cleanup can safely do nothing in that state, explicitly allow ${transition[1]} -> ${transition[2]} in the lifecycle. Otherwise change the handler to match the real API; do not assume repeated cleanup is harmless.`
            : "Inspect the reachable state in this finding and the related lifecycle. Make cancellation cleanup valid from that state, or change the preceding path. Do not assume cleanup can be repeated safely.",
      };
    }
    if (finding.code === "B001") {
      const examples = scenarioGuidance(finding);
      if (examples) help = examples;
      const operation =
        !examples &&
        finding.message.match(/Operation (\w+) has external effects/)?.[1];
      if (operation)
        help = {
          ...help,
          nextStep: `For ${operation}, model request/effect/response with a protocol if they can interleave. Only if treating the call as one indivisible step is intended, add atomic before its semicolon; this is an environment assumption.`,
        };
    }
    if (finding.code === "T002") {
      const subtraction =
        /^Expected Nat, got Int\. (Subtracting from a Nat|The result of this subtraction)/.exec(
          finding.message,
        )?.[1];
      if (subtraction)
        help = {
          title:
            subtraction === "Subtracting from a Nat"
              ? "Subtracting from a Nat can go below zero"
              : "This subtraction gives an Int where a Nat is needed",
          why: "Nat has no negative values, so a subtraction result is typed Int. The checker cannot assume a guard keeps it at zero or above.",
          nextStep:
            "If the value can go below zero, change Nat to Int in its declaration; for machine state keep the same finite range. Keep Nat only where the value can never decrease.",
        };
    }
    if (finding.code === "B010" && finding.message.startsWith("Invariant "))
      help = {
        title: "A modelled safety rule can fail",
        why: "The source-replayed trace reaches a state where this rule is false.",
        nextStep:
          "Follow the trace to the final event and inspect the related rule. Correct the behaviour, or revise the rule only if it does not describe the intended design.",
      };
    if (finding.about) help = saidOfAbout(finding.about, finding.path);
    return {
      ...finding,
      ...help,
      location: location(finding.span),
      relatedLocations: finding.related.map(location),
      evidenceNote: notes.length
        ? [...new Set(notes)].join(". ")
        : "Source-level diagnostic. It is not evidence about a production implementation.",
    };
  };
}

/**
 * Text for `check` when the checked declarations include machines. `check`
 * establishes types, effects and outcomes only; it never explores machine
 * events or tests invariants, so a clean `check` says nothing about
 * behaviour (S20). Returns "" when there is no machine to point at.
 */
export function uncheckedBehaviourNotice(
  ir: ProjectIR,
  report: Report,
  invocation: {
    file?: string;
    sourceFile?: string;
    verbose?: boolean;
    scenario?: string | undefined;
    scenarioEntry?: string | undefined;
  } = {},
): string {
  const reported = new Set(report.results.map((r) => r.propertyId));
  const machines = ir.declarations.filter(
    (d) =>
      d.kind === "machine" && reported.has(d.id + "/types-effects-outcomes"),
  );
  if (!machines.length) return "";
  // Verify loads only the named file and its imports, even after a project
  // check. Rules and other declarations cannot make a behaviour name ambiguous.
  const entries = (file: string, name: string) => {
    const ids = ir.visibleSymbols.get(file)?.get(name) ?? [];
    return ids.filter((id) => {
      const kind = ir.symbols.get(id)?.kind;
      return kind === "flow" || kind === "machine";
    });
  };
  const { file, sourceFile = file, scenario, scenarioEntry } = invocation;
  const selected = invocation.verbose ? machines : machines.slice(0, 5);
  const shown = selected.map((d) => {
    const invariants = d.kind === "machine" ? d.invariants.length : 0;
    const visible = sourceFile ? entries(sourceFile, d.name) : [];
    const own =
      scenario !== undefined &&
      file !== undefined &&
      visible.includes(d.id) &&
      (scenarioEntry === d.id ||
        (scenarioEntry === d.name && visible.length === 1));
    const candidates = own ? visible : entries(d.span.file, d.name);
    const entry = candidates.length === 1 ? d.name : d.id;
    const command =
      `pymtheg verify ${shellWord(own ? file : d.span.file)} --entry ${shellWord(entry)}` +
      (own ? ` --scenario ${shellWord(scenario)}` : "");
    return `  ${d.name} (${invariants} invariant${invariants === 1 ? "" : "s"}): ${command}`;
  });
  const more = machines.length - shown.length;
  if (more > 0)
    shown.push(
      `  and ${more} more machine${more === 1 ? "" : "s"}`,
      "  Run check again with --verbose to see every verify command.",
    );
  const errors = report.diagnostics.some((d) => d.severity === "error");
  return (
    [
      `BEHAVIOUR NOT CHECKED: check covers types, effects and outcomes only. It did not run any machine events or test any invariant, so the results above are not behavioural evidence.`,
      `To check behaviour, ${errors ? "fix the errors above, then " : ""}run verify for each machine:`,
      ...shown,
    ].join("\n") + "\n"
  );
}
/**
 * One POSIX shell word: plain when safe, otherwise single-quoted. A leading
 * `=` is quoted because zsh expands `=word` to a command path.
 */
export const shellWord = (word: string): string =>
  /^[\w./@:+-][\w./@:+=-]*$/.test(word)
    ? word
    : `'${word.replaceAll("'", `'\\''`)}'`;
