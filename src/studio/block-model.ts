// SPDX-License-Identifier: MIT
import { evaluateScalar } from "../shared/scalar-expression.js";
import { hash } from "../shared/identity.js";
import type { ProjectIR, Type } from "../semantic/core.js";
import { callable, variants, compatible } from "../semantic/core.js";
import { stateEnds } from "../semantic/core-types.js";
import { nodeKey, wildcard, type Expr, type Stmt } from "../language/ast.js";
import { calledBy } from "../editing/flow-step.js";
import { leftToChange } from "../editing/machine-line.js";
import { ownedPlaces, type NotOwned } from "../analysis/ownership.js";
import type { Sentence } from "../reporting/sentence.js";
import { machineSentencesOf } from "../reporting/machine-sentence.js";
import { sentencesOf } from "../reporting/step-sentence.js";
import type { Span } from "../shared/identity.js";
import type {
  BlockDocument,
  BlockField,
  BlockSection,
  DesignBlock,
  KeptName,
} from "./block-document.js";

export function describeBlocks(ir: ProjectIR, file: string): BlockDocument {
  const source = ir.snapshot.sources.find((s) => s.file === file);
  if (!source) throw Error("Check this file before opening its blocks.");
  const text = source.text;
  let ownerResult: Type | undefined;
  let remaining = 1200,
    truncated = false;
  const says = sentencesOf(ir),
    ofMachine = machineSentencesOf(ir);
  const owned = ownedPlaces(ir);
  const used = new Set(
    [...ir.localWords.values()].flatMap(({ of, own }) =>
      own ? [] : [nodeKey(of.span) + of.name],
    ),
  );
  /** The names a step gives, each with what it is the name of. */
  const namesOf = (s: Stmt): KeptName[] => {
    const one = (
      label: string,
      name: string | null,
      word: Span | undefined,
      declared = s.span,
    ): KeptName[] =>
      name !== null && word
        ? [
            {
              label,
              name,
              span: { start: word.start, end: word.end },
              isUsed: used.has(nodeKey(declared) + name),
              canBeNone: false,
            },
          ]
        : [];
    switch (s.kind) {
      case "let":
      case "try":
        return one("Kept as", s.name, s.nameSpan);
      case "own":
        return one("Kept as", s.name, s.nameSpan);
      case "recv":
        return one("Kept as", s.name, s.nameSpan, s.nameSpan);
      case "for":
        return one("Each one is called", s.name, s.nameSpan);
      case "parallel":
        return s.each
          ? one(
              "Each one is called",
              s.each.name,
              s.each.nameSpan,
              s.each.nameSpan,
            )
          : [];
      case "match":
        return s.arms.flatMap((arm) =>
          one(`${arm.tag}, kept as`, arm.binding, arm.bindingSpan, arm.span),
        );
      case "invoke": {
        const [kept] = one("Kept as", s.binding, s.bindingSpan);
        if (kept) return [{ ...kept, canBeNone: true }];
        const type = ir.info.get(nodeKey(s.span))?.type;
        return !type ||
          type.kind === "error" ||
          (type.kind === "primitive" && type.name === "Unit")
          ? []
          : [
              {
                label: "Kept as",
                name: "",
                span: { start: s.span.start, end: s.span.end },
                isUsed: false,
                canBeNone: true,
              },
            ];
      }
      default:
        return [];
    }
  };
  const slice = (s: Span) => text.slice(s.start, s.end);
  const field = (
    id: string,
    label: string,
    span: Span,
    help = "Use an input name, value or expression.",
    format: BlockField["format"] = "expression",
  ): BlockField => ({
    id,
    label,
    span: { start: span.start, end: span.end },
    format,
    help,
  });
  const child = (
    parent: DesignBlock,
    id: string,
    kind: string,
    title: string,
    span: Span,
    summary: string,
  ): DesignBlock | undefined => {
    if (remaining-- <= 0) {
      truncated = true;
      return;
    }
    const item: DesignBlock = {
      id,
      kind,
      title,
      span,
      summary,
      fields: [],
      sections: [],
    };
    (parent.children ??= []).push(item);
    return item;
  };
  const childField = (
    item: DesignBlock,
    label: string,
    span: Span,
    help: string,
    /** Where it is one: open, it asks its question. */
    value?: Expr,
  ) => {
    if (remaining-- <= 0) {
      truncated = true;
      return;
    }
    item.fields.push({
      ...field(`${item.id}/${item.fields.length}`, label, span, help),
      ...(value?.kind === "unknown" && {
        placeholder: value.reason,
        placeholderSource: slice(value.span),
      }),
    });
  };
  function section(
    id: string,
    label: string,
    span: Span,
    statements: Stmt[],
    when?: Sentence,
  ): BlockSection {
    const blocks: DesignBlock[] = [];
    let branches = 0;
    // One reverse pass per scope; nested scopes are considered independently.
    const handledCalls = new Set<Stmt>();
    const consumed = new Set<string>();
    for (let i = statements.length - 1; i >= 0; i--) {
      const statement = statements[i]!;
      if (statement.kind === "invoke" && statement.binding) {
        if (consumed.has(statement.binding)) handledCalls.add(statement);
        consumed.delete(statement.binding);
      } else if (
        statement.kind === "match" ||
        statement.kind === "try" ||
        statement.kind === "return" ||
        statement.kind === "propagate"
      ) {
        if (statement.expr.kind === "name") consumed.add(statement.expr.name);
      } else if (statement.kind === "if" && statement.test.kind === "name") {
        consumed.add(statement.test.name);
      }
    }
    for (const [index, statement] of statements.entries()) {
      if (remaining-- <= 0) {
        truncated = true;
        break;
      }
      const projected = project(
        statement,
        `${id}/${index}`,
        owned.get(statements)?.get(index),
      );
      if (statement.kind === "branch")
        projected.says = [{ kind: "word", text: `Branch ${++branches}` }];
      if (projected.callResult)
        projected.callResult.hasOutcomeStep = handledCalls.has(statement);
      blocks.push(projected);
    }
    const scope = ir.blockResources.get(nodeKey(span));
    const places = owned.get(statements);
    const resources = (scope?.bindings ?? []).flatMap((binding) => {
      const resource = ir.symbols.get(binding.resourceId);
      // Those of the block around it are there from the first step on.
      const from =
        binding.span.file === file && binding.span.start >= span.start
          ? statements.filter((s) => s.span.start <= binding.span.start).length
          : 0;
      const at = (place: number) => places?.get(place)?.get(binding.name);
      const until = [...(places?.keys() ?? [])]
        .sort((a, b) => a - b)
        .find((place) => place >= from && at(place) === "gone");
      return resource?.kind === "resource" && (at(from) ?? "gone") === "gone"
        ? [
            {
              name: binding.name,
              from,
              ...(until !== undefined && { until }),
              resource: resource.name,
              states: resource.states.slice(0, 100),
              stateCount: resource.states.length,
            },
          ]
        : [];
    });
    return {
      id,
      label,
      ...(when && { says: when }),
      span,
      blocks,
      resources,
      // Those that are lent are not among them.
      resourceCount:
        (scope?.total ?? 0) - (scope?.bindings.length ?? 0) + resources.length,
    };
  }
  function project(s: Stmt, id: string, notOwned?: NotOwned): DesignBlock {
    const b: DesignBlock = {
      id,
      kind: s.kind,
      title: s.kind,
      span: s.span,
      fields: [],
      sections: [],
      summary: "",
      says: says.ofStatement(s),
    };
    const names = namesOf(s);
    if (names.length) b.names = names;
    const f = (
      label: string,
      span: Span,
      help?: string,
      format?: BlockField["format"],
    ) =>
      b.fields.push(
        field(`${id}/${b.fields.length}`, label, span, help, format),
      );
    switch (s.kind) {
      case "for":
        f(
          "Number of repetitions",
          s.count.span,
          "A whole number or a bounded input, such as attempts.",
        );
        if (s.bodySpan)
          b.sections.push(
            section(id + "/body", "For each repetition", s.bodySpan, s.body),
          );
        break;
      case "parallel":
        if (s.each) f("Elements", s.each.count.span);
        if (s.bodySpan)
          b.sections.push(
            section(
              id + "/body",
              s.body.some((x) => x.kind === "branch")
                ? "Branches that run at once"
                : "Calls that run at once",
              s.bodySpan,
              s.body,
            ),
          );
        break;
      case "branch":
        if (s.bodySpan)
          b.sections.push(
            section(
              id + "/body",
              "Runs beside the other branches",
              s.bodySpan,
              s.body,
            ),
          );
        break;
      case "send":
        f("Value", s.value.span, "Waits while the channel is full.");
        break;
      case "close":
        break;
      case "recv":
        break;
      case "select":
        for (const [i, arm] of s.arms.entries())
          if (arm.bodySpan)
            b.sections.push(
              section(
                `${id}/arm/${i}`,
                arm.op === "recv"
                  ? `Receive ${arm.name} from ${arm.channel}`
                  : `Send on ${arm.channel}`,
                arm.bodySpan,
                arm.body,
                says.ofSelectArm(arm),
              ),
            );
        break;
      case "retry":
        f("Maximum attempts", s.count.span);
        if (s.bodySpan)
          b.sections.push(
            section(id + "/body", "Each attempt", s.bodySpan, s.body),
          );
        break;
      case "if":
        f(
          "When this is true",
          s.test.span,
          "A yes/no expression, such as amount > 0.",
        );
        if (s.yesSpan)
          b.sections.push(section(id + "/yes", "Then", s.yesSpan, s.yes));
        if (s.noSpan)
          b.sections.push(
            section(id + "/no", "Otherwise", s.noSpan, s.no, [
              { kind: "word", text: "Otherwise" },
            ]),
          );
        break;
      case "match":
        f("Outcome to inspect", s.expr.span);
        for (const [i, a] of s.arms.entries())
          if (a.bodySpan)
            b.sections.push(
              section(
                id + `/arm${i}`,
                a.tag === wildcard
                  ? "Any other outcome"
                  : a.tag + (a.binding ? ` · ${a.binding}` : ""),
                a.bodySpan,
                a.body,
                says.ofOutcome(a),
              ),
            );
        break;
      case "invoke": {
        b.called = s.name;
        const target = ir.symbols.get(
          ir.info.get(nodeKey(s.span))?.target ?? "",
        );
        s.args.forEach((a, i) => {
          f(
            callableTarget(target)
              ? (target.params[i]?.name ?? `Input ${i + 1}`)
              : `Input ${i + 1}`,
            a.expr.span,
            a.mode === "borrow"
              ? "Borrow this resource for the call; ownership stays with this component."
              : a.mode === "borrow mut"
                ? "Mutably borrow this resource for the call; its lifecycle state and ownership stay with this component."
                : a.mode === "take"
                  ? "Transfer ownership to the callee. Its cleanup obligations still need checking."
                  : undefined,
          );
          const input = b.fields.at(-1)!;
          const reason =
            a.expr.kind === "unknown"
              ? a.expr.reason
              : `Choose ${callableTarget(target) ? (target.params[i]?.name ?? `input ${i + 1}`) : `input ${i + 1}`}`;
          input.placeholder = reason;
          input.placeholderSource =
            a.expr.kind === "unknown"
              ? slice(a.expr.span)
              : `unknown ${JSON.stringify(reason)}`;
          if (a.expr.kind === "unknown") {
            const info = ir.info.get(nodeKey(a.expr.span));
            input.suggestions = (info?.suggestions ?? []).filter((name) => {
              const as = notOwned?.get(name);
              if (!as) return true;
              // What is lent can be lent on, for no more than it is.
              return a.mode === "borrow"
                ? as !== "gone"
                : a.mode === "borrow mut" && as === "to-change";
            });
            input.suggestionsComplete = info?.suggestionsComplete ?? true;
          }
        });
        if (s.binding && callableTarget(target)) {
          const result = ir.types.get(nodeKey(target.result.span));
          const outcomes = result ? [...variants(ir, result)] : [];
          b.callResult = {
            binding: s.binding,
            hasOutcomeStep: false,
            canDecide: result?.kind === "primitive" && result.name === "Bool",
            propagate: result?.kind === "result",
            canReturn:
              !!result &&
              result.kind !== "error" &&
              !!ownerResult &&
              ownerResult.kind !== "error" &&
              compatible(result, ownerResult),
            outcomes: outcomes
              .slice(0, 40)
              .map(([tag, payload]) => ({ tag, payload: payload !== null })),
            outcomeCount: outcomes.length,
          };
        }
        break;
      }
      case "let":
        f("Value", s.expr.span);
        break;
      case "while":
        f("Condition", s.test.span);
        if (s.bound) f("At most", s.bound.span);
        if (s.bodySpan)
          b.sections.push(section(id + "/body", "Repeat", s.bodySpan, s.body));
        break;
      case "assign":
        f("New value", s.expr.span);
        break;
      case "try":
        f("Outcome", s.expr.span);
        break;
      case "return":
        f("Result", s.expr.span);
        break;
      case "propagate":
        f("Outcome", s.expr.span);
        break;
      case "assert":
        f("Condition", s.expr.span);
        break;
      case "unknown":
        if (s.reasonSpan)
          f(
            "What still needs deciding?",
            s.reasonSpan,
            "It stays open until a step takes its place.",
            "text",
          );
        break;
      case "own":
        if (s.nameSpan)
          f(
            "Resource name",
            s.nameSpan,
            "A local name for this owned resource.",
          );
        if (s.resourceSpan)
          f(
            "Resource type",
            s.resourceSpan,
            "A resource declared in this design or its imports.",
          );
        break;
      case "move":
        if (s.nameSpan)
          f("Resource name", s.nameSpan, "The owned resource to transfer.");
        break;
      case "transition": {
        if (s.nameSpan)
          f(
            "Resource name",
            s.nameSpan,
            "The resource whose state changes here.",
          );
        if (s.stateSpan) {
          f(
            "Destination state",
            s.stateSpan,
            "Declared states are choices, not proof of a legal transition. Check this path after changing it.",
          );
          const type = ir.info.get(nodeKey(s.span))?.type;
          const resource =
            type?.kind === "nominal" ? ir.symbols.get(type.id) : undefined;
          if (resource?.kind === "resource") {
            b.fields.at(-1)!.choices = resource.states.slice(0, 100);
            if (resource.states.length > 100)
              b.fields.at(-1)!.help +=
                " Showing the first 100 states; use Text for others.";
          }
        }
        break;
      }
    }
    return b;
  }
  const blocks: DesignBlock[] = [];
  for (const [i, d] of source.parsed.declarations.entries()) {
    if (remaining-- <= 0) {
      truncated = true;
      break;
    }
    const id = `declaration/${i}`;
    const b: DesignBlock = {
      id,
      kind: d.kind,
      title: d.name,
      span: d.span,
      fields: [],
      sections: [],
      summary: "",
      symbolId: d.id,
    };
    if (callable(d)) {
      b.canAddCancellation = d.kind === "flow" && !d.cancel;
      ownerResult = ir.types.get(nodeKey(d.result.span));
      b.says = says.ofCallable(d);
      if (d.bodySpan && d.body)
        b.sections.push(section(id + "/body", "Steps", d.bodySpan, d.body));
      if (d.cancelSpan && d.cancel)
        b.sections.push(
          section(id + "/cancel", "If cancelled", d.cancelSpan, d.cancel, [
            { kind: "word", text: "If it is cancelled" },
          ]),
        );
      if (d.expr)
        b.fields.push(
          field(
            id + "/expression",
            "Decision",
            d.expr.span,
            "A pure expression using the declared inputs.",
          ),
        );
    } else {
      b.summary = {
        type:
          d.kind === "type" && d.fields
            ? `Holds ${d.fields.map(({ name }) => name).join(", ")}`
            : d.kind === "type" && d.variants.length
              ? `Can be ${d.variants.map(({ name }) => name).join(" or ")}`
              : "Data shape",
        resource:
          d.kind === "resource"
            ? `Begins ${d.initial}, ends ${d.terminal.join(" or ")}`
            : "",
        machine: "Machine",
        interface: "Required operations",
        impl: "Implementation",
      }[d.kind];
      if (d.kind === "resource")
        b.lifecycle = {
          states: d.states.slice(0, 40),
          initial: d.initial,
          terminal: d.terminal.slice(0, 40),
          transitions: d.transitions.slice(0, 40),
          stateCount: d.states.length,
          terminalCount: d.terminal.length,
          transitionCount: d.transitions.length,
        };
      if (d.kind === "type") {
        if (d.fields)
          for (const [index, member] of d.fields.entries()) {
            const item = child(
              b,
              `${id}/field/${index}`,
              "data-field",
              member.name,
              member.span,
              "Data passed in this field.",
            );
            if (!item) break;
            childField(
              item,
              "Field type",
              member.type.span,
              "A type such as Nat, String, List<Item>, or a named data shape. Changes can affect callers.",
            );
          }
        else
          for (const [index, variant] of d.variants.entries()) {
            const item = child(
              b,
              `${id}/variant/${index}`,
              "outcome",
              variant.name,
              variant.span,
              variant.payload
                ? "This outcome carries a value."
                : "This outcome carries no additional value.",
            );
            if (!item) break;
            if (variant.payload)
              childField(
                item,
                "Carried value type",
                variant.payload.span,
                "The data carried by this outcome. Changing it can affect every handler.",
              );
          }
      }
      if (d.kind === "machine") {
        for (const [index, fixed] of (d.params ?? []).entries()) {
          const item = child(
            b,
            `${id}/parameter/${index}`,
            "parameter",
            fixed.name,
            fixed.span,
            "",
          );
          if (!item) break;
          item.says = ofMachine.ofParameter(fixed);
        }
        const clock =
          d.clock && child(b, `${id}/clock`, "clock", "Time", d.clock.span, "");
        if (clock && d.clock) clock.says = ofMachine.ofClock(d.clock);
        for (const [index, state] of d.states.entries()) {
          const { min, max } = stateEnds(
            ir.types.get(nodeKey(state.type.span)),
            state,
          );
          const item = child(
            b,
            `${id}/state/${index}`,
            "state-value",
            state.name,
            state.span,
            min !== null && max !== null
              ? `Allowed values: ${min} to ${max}.`
              : "A value kept between events.",
          );
          if (!item) break;
          item.says = ofMachine.ofState(state);
          if (state.timer) {
            childField(
              item,
              "Exact up to",
              state.type.span,
              "It goes on after that, and then only says that it is more.",
            );
            // Nothing written, it begins at nothing: there is no place for it.
            if (nodeKey(state.init.span) === nodeKey(state.type.span)) continue;
          } else
            childField(
              item,
              "What it can be",
              state.type.span,
              "Yes or no is Bool, a number Nat or Int.",
            );
          if (
            (state.type.name === "Nat" || state.type.name === "Int") &&
            state.minSpan &&
            state.maxSpan
          ) {
            const min = slice(state.minSpan),
              max = slice(state.maxSpan);
            // Embedded comments between a minus and its digits belong to Text.
            if (/^-?\s*\d+$/.test(min) && /^-?\s*\d+$/.test(max))
              item.numericRange = {
                key: `${d.name}/${state.name}`,
                label: `${d.name}.${state.name}`,
                hash: hash(slice(state.span)),
                type: state.type.name,
                min,
                max,
                minSpan: state.minSpan,
                maxSpan: state.maxSpan,
              };
            if (item.numericRange) {
              try {
                const initial = evaluateScalar(state.init, {});
                if (typeof initial === "bigint")
                  item.numericRange.initialValue = String(initial);
              } catch {
                /* unresolved initial value stays explicit in the checked source */
              }
            }
          }
          childField(
            item,
            state.type.name === "Bool"
              ? "Begins with"
              : ["Nat", "Int", "Duration"].includes(state.type.name)
                ? "Begins at"
                : "Begins as",
            state.init.span,
            "What it is before anything has happened.",
          );
        }
        for (const [index, event] of d.events.entries()) {
          const item = child(
            b,
            `${id}/event/${index}`,
            "event",
            event.name,
            event.span,
            "Changes happen together, using values from before this event.",
          );
          if (!item) break;
          item.says = ofMachine.ofEvent(event);
          childField(
            item,
            "When this can happen",
            event.guard.span,
            "Where this is not so, it cannot happen.",
            event.guard,
          );
          for (const update of event.updates)
            childField(
              item,
              `Set ${update.name}`,
              update.expr.span,
              `What ${update.name} is after it. A name in here stands for what it was before.`,
              update.expr,
            );
          const others = leftToChange(d, event);
          if (others.length) item.others = others;
        }
        for (const [index, invariant] of d.invariants.entries()) {
          const item = child(
            b,
            `${id}/invariant/${index}`,
            "invariant",
            invariant.name,
            invariant.span,
            "A condition to check in every reachable state.",
          );
          if (!item) break;
          item.says = ofMachine.ofInvariant(invariant);
          item.propertyId = `${d.id}/invariant/${invariant.name}`;
          childField(
            item,
            "Must always hold",
            invariant.expr.span,
            "Verify tries whether it does.",
            invariant.expr,
          );
        }
        for (const [index, rule] of (d.liveness ?? []).entries()) {
          const item = child(
            b,
            `${id}/eventually/${index}`,
            "eventually",
            rule.name,
            rule.span,
            "Something that must eventually happen, assuming only the events marked fair.",
          );
          if (!item) break;
          item.says = ofMachine.ofLiveness(rule);
          item.propertyId = `${d.id}/eventually/${rule.name}`;
          if (rule.after)
            childField(
              item,
              "Whenever this holds",
              rule.after.span,
              "From where this is so on, the other has to come.",
            );
          childField(
            item,
            "Eventually holds",
            rule.expr.span,
            "What has to be so then or later.",
          );
        }
      }
    }
    blocks.push(b);
  }
  const calls = [...(ir.visibleSymbols.get(file)?.keys() ?? [])].flatMap(
    (name) => {
      const d = calledBy(ir, file, name);
      return d
        ? [
            {
              name,
              params: d.params.map((p) => ({ name: p.name, mode: p.mode })),
              returnsUnit: d.result.name === "Unit",
            },
          ]
        : [];
    },
  );
  const resourceTypes = [
    ...(ir.visibleSymbols.get(file)?.entries() ?? []),
  ].flatMap(([name, ids]) => {
    const resource = ids.length === 1 ? ir.symbols.get(ids[0]!) : undefined;
    return resource?.kind === "resource"
      ? [
          {
            name,
            initial: resource.initial,
            terminal: resource.terminal.slice(0, 40),
          },
        ]
      : [];
  });
  return {
    snapshotId: ir.snapshot.id,
    file,
    text,
    parsed: !source.recovered,
    truncated,
    blocks,
    calls,
    resourceTypes: resourceTypes.slice(0, 100),
    resourceTypeCount: resourceTypes.length,
  };
}
function callableTarget(
  d: import("../language/ast.js").Decl | undefined,
): d is import("../language/ast.js").Callable {
  return !!d && callable(d);
}
