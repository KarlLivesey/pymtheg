// SPDX-License-Identifier: MIT
// C-43: the toolchain route's answers, decided against the source-only ones.
import type { DerivedFor } from "./toolchain-derives.js";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import { addToGroup } from "../../../shared/groups.js";
import { compare } from "../../identity.js";
import {
  DIFFERS_BY_BUILD,
  MAY_BE_ABSENT,
  targetsListed,
  uncertaintyReasons,
} from "../../target-lists.js";
import type {
  AnalyzedFile,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
} from "../../types.js";
import {
  beyondTest,
  OPEN_DATA,
  type RustAnalysisInput,
  type ToolchainDecisions,
} from "./index-input.js";
import {
  inScopeChain,
  lastSegment,
  selectionFacts,
  type SymbolFact,
} from "./index-selection-facts.js";
import { designB, importNamespaces, insideOpaque } from "./index-selection.js";
import { differsAt, differsByBuild, openBuilds } from "./index-builds.js";
import { narrowBuilds, openPlaces, type Places } from "./index-narrow.js";
import { exchanged, exchanges } from "./index-exchange.js";
import { wantedFeatures } from "./cfg.js";
import {
  isSwitchedOff,
  standsSwitchedOff,
  switchedOffCode,
} from "./index-switched-off.js";

const DISAGREEMENT_LIMIT = 50;

type Disagreement = {
  file: string;
  range: [number, number];
  kind: string;
  name: string;
  sourceOnly: string;
  toolchain: string;
};
/** Whether a link lists declarations of a conditional name, this not among
 * them: too little to take the answer, also where the list is not whole. */
const outsideListed = (
  { targets, uncertainty }: Record<string, Json>,
  target?: string,
) => {
  const listed = ((targets ?? []) as Json[]).map(String);
  return (
    listed.length > 0 &&
    uncertaintyReasons(uncertainty).includes(MAY_BE_ABSENT) &&
    (target === undefined || !listed.includes(target))
  );
};
/** Where a disagreement is written: by file, then position. */
const byPosition = (x: Disagreement, y: Disagreement) =>
  compare(x.file, y.file) ||
  x.range[0] - y.range[0] ||
  x.range[1] - y.range[1] ||
  compare(x.kind, y.kind) ||
  compare(x.name, y.name);
/** The first `DISAGREEMENT_LIMIT` by position, whatever order they came in. */
function firstByPosition(found: Disagreement[]): Disagreement[] {
  found.sort(byPosition);
  found.length = Math.min(found.length, DISAGREEMENT_LIMIT);
  return found;
}

/** The outermost item with code that a link is in, its closures and all. */
function bodiesOf(facts: Iterable<SymbolFact>) {
  const byFile = new Map<string, SymbolFact[]>();
  for (const fact of facts)
    if (/^(?:function|method|const|static)$/.test(fact.kind))
      addToGroup(byFile, fact.file, fact);
  const outermost = new Map<string, SymbolFact[]>();
  return (file: string, { range }: { range: { start: number } }) => {
    let known = outermost.get(file);
    if (!known) {
      known = [];
      for (const fact of (byFile.get(file) ?? []).sort(
        (a, b) => a.start - b.start || b.end - a.end,
      ))
        if (fact.start >= (known.at(-1)?.end ?? 0)) known.push(fact);
      outermost.set(file, known);
    }
    let [low, high] = [0, known.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (known[middle]!.end <= range.start) low = middle + 1;
      else high = middle;
    }
    const found = known[low];
    return found && found.start <= range.start ? found : undefined;
  };
}

type Joined = AnalyzedFile["result"]["links"][number];
/** What the join wrote on a link, until it is decided. */
const joinedOf = (link: Joined) =>
  (link.data ?? {}) as Record<string, Json> & {
    tcTrace?: { header?: number };
  };
/** For `Self`, the link of the type in its impl's header (toolchain-join.ts). */
const headerOf = (link: Joined) => joinedOf(link).tcTrace?.header;

/**
 * Why a `Self` has no answer although it has one by itself: the name in its
 * impl's header, which every gate asked, has none, or another one.
 */
function withheldInHeader(self: Joined, joined: Joined, decided: Joined) {
  const { toolchainOutcome: why } = joinedOf(decided);
  if (typeof why === "string") return why;
  const answer = ({ tc, tcl }: Record<string, Json>) =>
    JSON.stringify([tc, tcl]);
  return answer(joinedOf(self)) === answer(joinedOf(joined))
    ? undefined
    : "withheld:header-differs";
}

/** Whether a method is what an impl of a library's trait has for it. */
function implementsMethod(
  method: SymbolFact | undefined,
  { symbol }: { symbol?: string | undefined },
): boolean {
  const impl = /\bimpl\b.*?([A-Za-z_]\w*)(?:<[^]*>)? for [^]*::(\w+)$/.exec(
    method?.identity ?? "",
  );
  return !!impl && !!symbol?.endsWith(`${impl[1]}::${impl[2]}`);
}

/**
 * C-43: decide each link the strict join answered. An answer is definite for
 * the configuration it records (D17, clarified): it decides every link that
 * passes the gates that do not depend on the configuration (a graph symbol
 * for the answer, an import whose name is bound in one namespace where it
 * comes from, agreement with a source-only definite target, a source-only
 * library target kept, an answer inside source-only's candidate set). Each
 * decided link records the selection label (design B, kept as a label) and
 * its complete route-off data. Library answers (D24) are offered here with
 * the same label and applied by `withToolchainAnswers`.
 */
export function decideToolchain(
  updated: readonly { path: string }[],
  facts: readonly { symbols: GraphSymbol[]; links: GraphLink[] }[],
  byPath: Map<string, { result: AnalyzedFile["result"] }>,
  resolutions: Map<string, LinkResolution>,
  toolchain: NonNullable<RustAnalysisInput["toolchain"]>,
  /** Each symbol's module-chain conditions (`test` included). */
  moduleChain: ReadonlyMap<string, string[]> = new Map(),
): ToolchainDecisions {
  const counts: Record<string, number> = {};
  // A file's links come surface first (parse.ts), not in written order:
  // the sample is the first by position (pruned as it grows).
  let disagreements: Disagreement[] = [];
  const bump = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  const nestedConfigurations = new Map(
    (toolchain.nestedConfigurations ?? []).flatMap(({ configuration, files }) =>
      files.map((file) => [file, configuration] as const),
    ),
  );
  const configuration = (
    file: string,
    trace: Json | undefined,
    link: AnalyzedFile["result"]["links"][number],
  ) =>
    ((trace as { configuration?: string } | undefined)?.configuration ??
      toolchain.configurations?.[file] ??
      nestedConfigurations.get(file) ??
      toolchain.configuration) +
    (isSwitchedOff(off, file, link, trace)
      ? ", which switches this code off"
      : "");
  /**
   * An open link whose answer holds in one build only: what that build gives
   * is what the link may be, with the reason, never its target.
   */
  const mayBe = (
    id: string,
    rest: Record<string, Json>,
    answer: { target: string } | { library: Json },
  ): Record<string, Json> => {
    const { targetId, library, candidateIds } = resolutions.get(id) ?? {};
    if (targetId || library || candidateIds) return {};
    if (
      "target" in answer &&
      targetsListed(rest) === "all" &&
      outsideListed(rest, answer.target)
    )
      return {};
    return {
      uncertainty: [
        ...uncertaintyReasons(rest.uncertainty),
        DIFFERS_BY_BUILD,
      ].join("; "),
      ...("target" in answer
        ? {
            targets: [
              ...new Set([
                ...((rest.targets ?? []) as Json[]).map(String),
                answer.target,
              ]),
            ].sort(),
          }
        : { possibleLibrary: answer.library }),
    };
  };
  /** Marks an answer that is a trait's own method: an impl may run instead. */
  const dispatched = (trace: Json | undefined) => {
    const { dispatch, unwritten } = (trace ?? {}) as {
      dispatch?: true;
      unwritten?: string;
    };
    return {
      ...(dispatch ? { dispatch: "trait-method" } : {}),
      ...(unwritten ? { unwrittenMethod: unwritten } : {}),
    };
  };
  /**
   * D24: a library answer is offered here. Opaque sites and complete cfg
   * target sets gate offers; an answer that passes is recorded as
   * `toolchainLibrary` (the key, the written path, the run), which claims
   * nothing on its own. `withToolchainAnswers` applies it where the
   * source-only answer is still open.
   */
  const decideLibrary = (
    l: AnalyzedFile["result"]["links"][number],
    data: Record<string, Json>,
    file: string,
    id: string,
  ) => {
    const { tcl: offered, tcTrace, ...rest } = data;
    const { derivedFor, ...tcl } = offered as Record<string, Json> & {
      derivedFor?: DerivedFor;
    };
    // A complete list of cfg-conditional checkout targets cannot contain an
    // external library item. Mirror the checkout outside-candidate-set gate.
    if (outsideListed(rest)) {
      bump("library:kept:outside-candidate-set");
      return {
        ...l,
        data: {
          ...rest,
          toolchainOutcome: "library:kept:outside-candidate-set",
        },
      };
    }
    // Sol review of 3d7fe37e, item 2: a site inside an item under an
    // attribute macro takes no answer, unless the recorded expansion shows
    // that the macro kept the written name.
    if (
      rest.libraryAttributeStart === undefined &&
      insideOpaque(checkout, file, l.range, tcTrace)
    ) {
      bump("library:withheld:opaque-expansion");
      return {
        ...l,
        data: {
          ...rest,
          toolchainOutcome: "library:withheld:opaque-expansion",
        },
      };
    }
    if (
      isSwitchedOff(off, file, l, tcTrace) &&
      !standsSwitchedOff(
        checkout,
        off,
        file,
        l,
        rest,
        tcTrace,
        undefined,
        ((rest.targets ?? []) as Json[]).map(String),
        false,
      )
    ) {
      bump("library:withheld:switched-off");
      return {
        ...l,
        data: { ...rest, toolchainOutcome: "library:withheld:switched-off" },
      };
    }
    if (
      buildDiffers(
        file,
        l,
        rest,
        tcTrace,
        derivedFor?.id,
        offered as unknown as Asked[5],
      )
    ) {
      bump("library:withheld:differs-by-build");
      return {
        ...l,
        data: {
          ...rest,
          ...mayBe(id, rest, { library: tcl }),
          toolchainOutcome: "library:withheld:differs-by-build",
        },
      };
    }
    // D17 clarified: a library answer is definite for the configuration it
    // records, like a checkout answer. The selection label says whether the
    // route saw a build-condition selection on the way to the site (a crate
    // other than std, core and alloc on the trace, the answer's own crate
    // included, is `dependency-on-trace`); it gates nothing.
    const selection = beyondTest(rest.conditions as Json[] | undefined)
      ? "cfg-link"
      : uncertaintyReasons(rest.uncertainty).includes(
            "opaque-item-may-shadow-name",
          )
        ? "opaque-shadow"
        : designB(
            checkout,
            toolchain.functionTraces,
            file,
            l,
            rest,
            tcTrace,
            undefined,
            ((rest.targets ?? []) as Json[]).map(String),
          );
    bump("library:offered");
    return {
      ...l,
      data: {
        ...rest,
        toolchainLibrary: {
          library: tcl,
          // The project's type whose derive writes the method.
          ...(derivedFor ? { derivedFor: derivedFor.identity } : {}),
          ...dispatched(tcTrace),
          // The path the code writes, beside the declaring path the key uses.
          written: l.targetName,
          rustAnalyzer: toolchain.rustAnalyzer,
          configuration: configuration(file, tcTrace, l),
          selection: selection ? "seen" : "none-seen",
          ...(selection ? { selectionReason: selection } : {}),
          // The complete route-off data (D17 clarified).
          routeOff: { ...rest },
          clears: OPEN_DATA.filter((key) => key in rest),
        },
      } as Record<string, Json>,
    };
  };
  // ---- Design B: the facts the rule reads.
  const checkout = selectionFacts(
    updated,
    facts,
    byPath,
    resolutions,
    moduleChain,
    toolchain.macroUses,
  );
  const fileOf = new Map(updated.map((f, i) => [f.path, i]));
  const moduleOf = (path: string) => {
    const at = byPath
      .get(path)
      ?.result.symbols.findIndex(({ key }) => key === "file");
    const symbol = facts[fileOf.get(path)!]?.symbols[at ?? -1];
    return (symbol && moduleChain.get(symbol.id)) ?? [];
  };
  const off = switchedOffCode(toolchain.switchedOff, byPath, moduleOf);
  const modules = new Map(updated.map((f) => [f.path, moduleOf(f.path)]));
  const builds = openBuilds(toolchain.builds);
  const allFeatures = openBuilds(
    toolchain.allFeaturesBuilds?.map((pkg) =>
      pkg.built ? { ...pkg, units: pkg.built } : pkg,
    ),
  );
  const places = openPlaces(toolchain.builds);
  const crates = new Map(
    (toolchain.builds ?? []).flatMap(({ crates }) =>
      Object.entries(crates ?? {}),
    ),
  );
  const pairs = exchanges(checkout, crates);
  // Asked more strictly behind a feature; the default run's answers never.
  const pairsBehind = toolchain.allFeaturesBuilds
    ? exchanges(checkout, crates, true)
    : pairs;
  const narrowed = narrowBuilds(
    toolchain.builds ?? [],
    toolchain.allFeaturesBuilds ?? [],
  );
  type Asked = [
    file: string,
    link: AnalyzedFile["result"]["links"][number],
    rest: Record<string, Json>,
    trace: Json | undefined,
    target: string | undefined,
    library?:
      | {
          unit: string;
          symbol: string;
          /** The type whose derive writes the method: it is asked about too. */
          derivedFor?: DerivedFor;
        }
      | undefined,
  ];
  const isSecond = ([file, , , trace]: Asked) =>
    !!(
      (trace as { configuration?: string } | undefined)?.configuration ??
      toolchain.configurations?.[file]
    );
  /**
   * The builds of a second run's answer: that run has every feature on. With
   * those its code asks for, whatever else is on, it must be the same.
   */
  const waysOf = ([file, , rest]: Asked) => {
    const conditions = [
      ...(modules.get(file) ?? []),
      ...(toolchain.fileConditions?.[file] ?? []),
      ...((rest.conditions ?? []) as Json[]).map(String),
    ];
    return narrowed(file, conditions)?.map((way) => way(file, conditions));
  };
  const differsAlone = (...asked: Asked): boolean => {
    const [file, link, rest, trace, target, library] = asked;
    const second = isSecond(asked);
    // A derive's type is asked for another in its place only: a condition it
    // has holds wherever the code that names it is.
    const item = library?.derivedFor ? undefined : target;
    const module = modules.get(file) ?? [];
    // The builds Cargo makes for this run are asked first, by themselves.
    if (
      differsByBuild(
        checkout,
        second ? allFeatures : builds,
        file,
        link,
        rest,
        module,
        trace,
        item,
      )
    )
      return true;
    const { enclosing } = (trace ?? {}) as { enclosing?: string };
    const called = link.targetName
      .replace(/<.*>/, "")
      .split(/::|\./)
      .at(-1)!
      .trim();
    const turns = (at: ReturnType<Places>) =>
      exchanged(
        second ? pairsBehind : pairs,
        at,
        file,
        target,
        library,
        called,
        enclosing,
        second,
        /^\w+(?=\s*::)/.exec(link.targetName)?.[0],
      );
    if (!second)
      return turns(
        places(file, [
          ...module,
          ...((rest.conditions ?? []) as Json[]).map(String),
        ]),
      );
    if (target && pairsBehind.byConstant.has(target)) return true;
    const ways = waysOf(asked);
    return (
      !ways ||
      ways.some(
        (at) =>
          turns(at) || differsAt(checkout, at, file, link, rest, trace, item),
      )
    );
  };
  /** Whether code that asks these conditions differs between such builds. */
  const differsFor = (asked: Asked, { bodyConditions, file }: SymbolFact) =>
    bodyConditions.length > 0 &&
    (waysOf(asked)?.some((at) =>
      bodyConditions.some((each) => at.decides([each], file)),
    ) ??
      true);
  const bodyOf = bodiesOf(checkout.symbolFact.values());
  // How code comes by a value's type is not followed. So behind a feature,
  // in a function where anything can differ between its builds, nothing that
  // a type picks is an answer: no method, and no item of a trait.
  const alone = new Map<Asked[1], boolean>();
  const unsettled = new Set<SymbolFact>();
  // Where a call has no answer, or a method no code has differs, what that
  // gives is not known: such a method there may be one of another type.
  const unknown = new Set<SymbolFact>();
  const unwrittenIn = ([, , , trace]: Asked) =>
    !!(trace as { unwritten?: string } | undefined)?.unwritten;
  const pickedByType = (asked: Asked) => !!asked[2].method || ofTrait(asked);
  const ofTrait = ([, , , trace, target, library]: Asked) =>
    !!(trace as { dispatch?: true } | undefined)?.dispatch ||
    !!library?.derivedFor ||
    /<.* as /.test(library?.symbol ?? "") ||
    / for /.test(checkout.symbolFact.get(target ?? "")?.identity ?? "");
  const buildDiffers = (...asked: Asked): boolean => {
    const [file, link] = asked;
    if (alone.get(link) ?? differsAlone(...asked)) return true;
    if (!isSecond(asked)) return false;
    const body = bodyOf(file, link);
    if (body && unwrittenIn(asked) && unknown.has(body)) return true;
    if (!pickedByType(asked)) return false;
    if (body && (unsettled.has(body) || differsFor(asked, body))) return true;
    return ofTrait(asked) && traitsDiffer(asked);
  };
  /** Whether a `use` that can bring the trait of a method is conditional. */
  const traitsDiffer = (asked: Asked) => {
    const [file, , { scope }] = asked;
    const uses = (checkout.importsByFile.get(file) ?? []).filter(
      (use) =>
        !use.notTrait &&
        use.conditions.length &&
        inScopeChain(use.scope, typeof scope === "string" ? scope : ""),
    );
    return (
      uses.length > 0 &&
      (waysOf(asked)?.some((at) =>
        uses.some(({ conditions }) => at.decides(conditions, file)),
      ) ??
        true)
    );
  };
  /**
   * Whether a macro, called by this name as a statement, leaves nothing for
   * the code after it in any build: none that the name can be does, and they
   * call only standard macros.
   */
  const leavesNothing = (written: string, macro: string) => {
    const names = new Set([lastSegment(written), macro]);
    for (const name of names)
      for (const from of importsAs(name)) names.add(from);
    return [...names].every((name) =>
      macrosNamed(name).length
        ? macrosNamed(name).every(({ leavesNothingBut }) =>
            leavesNothingBut?.every(
              (each) =>
                isScopeNeutralMacro(each) &&
                !macrosNamed(each).length &&
                !importsAs(each).length,
            ),
          )
        : importsAs(name).length > 0,
    );
  };
  /** What each name can be by a `use` that is not in every build, or that
   * gives it: the name there, or none (`""`) for one outside the index. */
  const importsAs = (name: string) => {
    if (!imported) {
      imported = new Map();
      for (const { name, path, glob, conditions, targets } of [
        ...checkout.importsByFile.values(),
      ].flat())
        if (!glob && (conditions.length || lastSegment(path) !== name))
          addToGroup(imported, name, targets.length ? lastSegment(path) : "");
    }
    return imported.get(name) ?? [];
  };
  let imported: Map<string, string[]> | undefined;
  const macrosNamed = (name: string) =>
    (checkout.symbolsByName.get(name) ?? [])
      .map((id) => checkout.symbolFact.get(id)!)
      .filter(({ kind }) => kind === "macro");
  /** Asks all links of a file before any of them is decided. */
  const settle = (file: string, links: Asked[1][], ids: readonly string[]) => {
    const all = links.map((link, i) => {
      const { tc, tcl, tcTrace, ...rest } = (link.data ?? {}) as Record<
        string,
        Json
      >;
      const stored = resolutions.get(ids[i]!);
      const known = stored?.targetId;
      const open = !known && !stored?.library && typeof tc !== "string" && !tcl;
      const ask = (target?: string, library?: Asked[5]): Asked => [
        file,
        // `Self` differs as the name in its impl's header does.
        links[headerOf(link) ?? i]!,
        rest,
        tcTrace,
        target,
        library,
      ];
      const asked =
        typeof tc === "string"
          ? [ask(tc)]
          : tcl
            ? [
                ask(
                  (tcl as { derivedFor?: DerivedFor }).derivedFor?.id,
                  tcl as unknown as Asked[5],
                ),
              ]
            : // One without an answer can still name what some builds lack.
              (known
                ? [known]
                : rest.method
                  ? []
                  : ((rest.targets ?? []) as string[])
              ).map((target) => ask(target));
      return { known, open, asked };
    });
    if (!all.some(({ asked }) => asked.some(isSecond))) return;
    all.forEach(({ known, open, asked }, i) => {
      const link = links[i]!;
      const differs = asked.some((each) => {
        // What the source alone settles holds in every build.
        const settled = known !== undefined && each[4] === known;
        const own = !settled && differsAlone(...each);
        if (asked.length === 1) alone.set(link, own);
        const macro =
          link.kind === "macros" && checkout.symbolFact.get(each[4] ?? "");
        // Hygiene keeps what such a macro binds from the code after it.
        // A method that no code has takes no answer from the others here, as
        // an open link takes none: only from those of its kind (`unknown`).
        return (
          ((own && !unwrittenIn(each)) ||
            (!!macro && differsFor(each, macro))) &&
          !(
            macro &&
            each[2].statement &&
            leavesNothing(link.targetName, macro.name)
          )
        );
      });
      const doubt =
        open || (asked.some(unwrittenIn) && alone.get(link) === true);
      const body = (differs || doubt) && bodyOf(file, link);
      if (body && differs) unsettled.add(body);
      if (body && doubt) unknown.add(body);
    });
  };
  updated.forEach((f, i) => {
    const a = byPath.get(f.path);
    if (!a) return;
    settle(
      f.path,
      a.result.links,
      facts[i]!.links.map(({ id }) => id),
    );
    const asJoined = a.result.links;
    const decide = (l: Asked[1], j: number): Asked[1] => {
      const data = (l.data ?? {}) as Record<string, Json>;
      const id = facts[i]!.links[j]!.id;
      if ("tcl" in data) return decideLibrary(l, data, f.path, id);
      if (!("tc" in data)) {
        // A file only a non-default feature compiles: the default pass has
        // no answer there, and the link says what would give one.
        const outer = toolchain.configurations?.[f.path]
          ? undefined
          : toolchain.fileConditions?.[f.path];
        const own = ((data.conditions ?? []) as Json[]).map(String);
        const gate = outer?.some((each) => wantedFeatures(each).length);
        const waits = [...(outer ?? []), ...own].find(
          (each) => wantedFeatures(each).length,
        );
        const featureGate =
          waits && toolchain.whyOff && `${waits}; ${toolchain.whyOff}`;
        const known = resolutions.get(id);
        if (
          !gate &&
          l.kind !== "contains" &&
          !known?.targetId &&
          !known?.library &&
          isSwitchedOff(off, f.path, l, undefined)
        ) {
          bump("none:switched-off");
          return {
            ...l,
            data: {
              ...data,
              toolchainOutcome: "none:switched-off",
              ...(featureGate ? { featureGate } : {}),
            },
          };
        }
        if (!gate) return l;
        bump("none:feature-off");
        return {
          ...l,
          data: {
            ...data,
            toolchainOutcome: "none:feature-off",
            ...(featureGate ? { featureGate } : {}),
          },
        };
      }
      const { tc, tcLocal, tcTrace, ...rest } = data;
      // The strict join records a checkout symbol id; anything else names
      // no symbol.
      const target = typeof tc === "string" ? tc : "";
      // Every answer not applied records why on the link
      // (`toolchainOutcome`), so the measurement counts each guard exactly.
      const kept = (why: string, more?: Record<string, Json>) => {
        bump(why);
        return { ...l, data: { ...rest, ...more, toolchainOutcome: why } };
      };
      if (!checkout.identityOf.has(target)) return kept("withheld:no-symbol");
      const r = resolutions.get(id);
      // Sixth review A: an import decides only when the imported name is in
      // exactly one namespace where it comes from (as this index sees it).
      if (
        l.kind === "imports" &&
        r?.targetId !== target &&
        importNamespaces(checkout, target, lastSegment(l.targetName))
      )
        return kept("withheld:import-namespaces");
      // Sol review of 3d7fe37e, item 2: a site inside an item under an
      // attribute macro the route cannot see through (`#[asm_cfg(…)]`
      // replaces cortex-m's body on the host). rust-analyzer reports the
      // written tokens, which is no evidence that they survive the
      // expansion: withheld, unless the recorded expansion shows that every
      // such macro gave the written name back once.
      // The attribute's own name is resolved before any expansion.
      if (
        rest.libraryAttributeStart === undefined &&
        insideOpaque(checkout, f.path, l.range, tcTrace)
      )
        return kept("withheld:opaque-expansion");
      if (
        isSwitchedOff(off, f.path, l, tcTrace) &&
        !standsSwitchedOff(
          checkout,
          off,
          f.path,
          l,
          rest,
          tcTrace,
          target,
          [
            ...((rest.targets ?? []) as Json[]).map(String),
            ...(r?.candidateIds ?? []),
          ],
          !!tcLocal,
        )
      )
        return kept("withheld:switched-off");
      // One the source alone settles holds in every build.
      if (
        r?.targetId !== target &&
        buildDiffers(f.path, l, rest, tcTrace, target)
      )
        return kept("withheld:differs-by-build", mayBe(id, rest, { target }));
      const reasons = uncertaintyReasons(rest.uncertainty);
      // The selection label (no gate): what build conditions the trace met.
      const selection = beyondTest(rest.conditions as Json[] | undefined)
        ? "cfg-link"
        : !r?.targetId && reasons.includes("opaque-item-may-shadow-name")
          ? "opaque-shadow"
          : designB(
              checkout,
              toolchain.functionTraces,
              f.path,
              l,
              rest,
              tcTrace,
              target,
              [
                ...((rest.targets ?? []) as Json[]).map(String),
                ...(r?.candidateIds ?? []),
              ],
            );
      let from: "definite" | "candidates" | "library" | "unresolved";
      if (r?.targetId) {
        if (r.targetId !== target) {
          if (disagreements.length >= 4 * DISAGREEMENT_LIMIT)
            disagreements = firstByPosition(disagreements);
          disagreements.push({
            file: f.path,
            range: [l.range.start, l.range.end],
            kind: l.kind,
            name: l.targetName,
            sourceOnly: r.targetId,
            toolchain: target,
          });
          return kept("kept:source-only-differs");
        }
        from = "definite";
      } else if (r?.library) {
        // The trait's method the source found, where this is the type's own.
        if (!implementsMethod(checkout.symbolFact.get(target), r.library))
          return kept("kept:source-only-library");
        from = "library";
      } else if (r?.candidateIds) {
        if (!r.candidateIds.includes(target))
          return kept("kept:outside-candidate-set");
        if (r.libraries?.length) return kept("kept:library-candidates");
        from = "candidates";
      } else {
        // Seventh review (mutation table): an open link whose stored
        // targets are every definition of a cfg-conditional name (a
        // complete lookup) narrows only within them; an answer outside
        // them is the join's error, never this configuration's answer.
        if (outsideListed(rest, target))
          return kept("kept:outside-candidate-set");
        from = "unresolved";
      }
      bump(`definite:${from}`);
      // The label of each upgrade, so every report can give Level 2
      // counting only none-seen links (D17 clarified).
      if (from !== "definite")
        bump(selection ? "label:seen" : "label:none-seen");
      // The open link's data stays until the stored link takes the answer:
      // the record lists what then goes (`clears`), and the link decider
      // removes it only then. A link whose source-only answer is kept in
      // the resolve phase keeps its route-off data exactly (fifth review).
      const decided: Record<string, Json> = { ...rest };
      // A warm resolve can read the stored answer's data directly. Preserve
      // the captured lookup guards for a local offer so that reusing an
      // unchanged row cannot expose a same-named global to source-only lookup.
      const clears =
        from === "definite"
          ? []
          : OPEN_DATA.filter(
              (key) =>
                key in rest &&
                (!tcLocal ||
                  (key !== "blocked" && key !== "stdFallbackBlocked")),
            );
      decided.toolchain = {
        origin: "toolchain",
        rustAnalyzer: toolchain.rustAnalyzer,
        configuration: configuration(f.path, tcTrace, l),
        upgrade: "definite",
        from,
        ...(from === "definite" ? {} : { target }),
        ...dispatched(tcTrace),
        ...(clears.length ? { clears } : {}),
        // Whether the route saw a build-condition selection on the trace.
        selection: selection ? "seen" : "none-seen",
        ...(selection ? { selectionReason: selection } : {}),
        // The complete route-off data, so the configuration-free view can
        // always be read back (an upgrade clears open-link data).
        ...(from === "definite" ? {} : { routeOff: { ...rest } }),
      };
      return { ...l, data: decided };
    };
    const first = asJoined.map((l, j) =>
      headerOf(l) === undefined ? decide(l, j) : l,
    );
    // Every gate asks the name in an impl's header, and `Self` follows: it
    // never has an answer that the header has not.
    a.result.links = first.map((l, j) => {
      const at = headerOf(asJoined[j]!);
      if (at === undefined) return l;
      const why = withheldInHeader(l, asJoined[at]!, first[at]!);
      if (!why) return decide(l, j);
      bump(why);
      const { tc, tcl, tcTrace: _trace, ...rest } = joinedOf(l);
      void _trace;
      const answer =
        typeof tc === "string" ? { target: tc } : { library: tcl! };
      return {
        ...l,
        data: {
          ...rest,
          ...(why.endsWith("withheld:differs-by-build")
            ? mayBe(facts[i]!.links[j]!.id, rest, answer)
            : {}),
          toolchainOutcome: why,
        },
      };
    });
  });
  return { counts, disagreements: firstByPosition(disagreements) };
}
