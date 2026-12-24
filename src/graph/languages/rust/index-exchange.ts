// SPDX-License-Identifier: MIT
/**
 * Which items take each other's place in another build. The code compiles
 * there too, so a call that reaches `A::m` in the index can reach another
 * method only where another type stands for `A` and has an `m` as well. That
 * follows from the declarations: a name with two versions makes a pair of
 * what it means in each build, and what the two give under one name (a
 * result, a field, an associated type) makes further pairs. How the code
 * came by the value is never asked.
 */
import { count } from "../../work.js";
import {
  add,
  ANY,
  beyond,
  leaf,
  meanings,
  named,
  outside,
  withoutLengths,
  type Node,
  type Site,
  type Type,
} from "./index-meanings.js";
import type { SelectionFacts, SymbolFact } from "./index-selection-facts.js";

/** What one place asks of the builds it is in (index-builds.ts). */
export interface PlaceBuilds {
  /** Conditions that some build answers otherwise than the indexed one. */
  decides: (conditions: readonly string[], file: string) => boolean;
  /** Whether some build is without the one version and has the other. */
  swaps: (cause: Cause) => boolean;
}

/** The conditions of a version and of the one that can be there instead. */
export interface Cause {
  gone: readonly string[];
  comes: readonly string[];
  /** Both can be there at once, so the index must be without the other. */
  apart?: true | undefined;
  file: string;
}
/** What another can stand for, and that other. */
interface Pair {
  from: Node;
  to: Node;
  /** The pairs that follow from it, whatever the cause: made when first asked. */
  next?: Pair[];
}
export interface Exchanges {
  /** What others can stand for in the builds of a place, by its id, or by
   * its name outside. */
  at: (place: PlaceBuilds) => ReadonlyMap<Node, readonly Pair[]>;
  /** By function: its conditional statements, and what they name. */
  statements: Map<string, { conditions: string[]; names: Node[] }[]>;
  /** Whether a type has a member of a name. */
  has: (node: Node, name: string) => boolean;
  /**
   * Members of impls that differ only in an array's length or a const
   * argument. Such a value is not followed from build to build, so behind a
   * feature none of them is an answer.
   */
  byConstant: ReadonlySet<Node>;
  /** What picks a member's impl among others of its trait for its type. */
  chosenBy: ReadonlyMap<Node, Node[]>;
}

/** The members an impl has beside another for other constants. */
function constantMembers(facts: Iterable<SymbolFact>): Set<Node> {
  const all = [...facts];
  // One that is a type's name too is taken for the type.
  const constants = new Set(
    all.filter(({ kind }) => kind === "const").map(({ name }) => name),
  );
  for (const { kind, name } of all)
    if (/^(?:struct|enum|union|type|trait)$/.test(kind)) constants.delete(name);
  /** By member and impl without its constants: the impls as written. */
  const alike = new Map<string, Map<string, Node[]>>();
  for (const { kind, name, identity, id } of all) {
    const at = identity.search(/\bimpl\b/);
    if (at < 0 || kind === "impl" || !identity.endsWith(`::${name}`)) continue;
    const written = identity
      .slice(at, -name.length - 2)
      .replace(/\b\w+\s*::\s*(?=\w)/g, "");
    let text = withoutLengths(written);
    for (let before = ""; before !== text; ) {
      before = text;
      text = text.replace(/\{[^{}]*\}/g, "_");
    }
    text = text
      .replace(/'.'|-?\b\d\w*|\b(?:true|false)\b/g, "_")
      .replace(/(?<=[<,]\s*)[A-Za-z_]\w*(?=\s*[,>])/g, (argument) =>
        constants.has(argument) ? "_" : argument,
      );
    const key = `${name}\0${text}`;
    const impls = alike.get(key) ?? new Map<string, Node[]>();
    alike.set(key, impls);
    add(impls, written, id);
  }
  return new Set(
    [...alike.values()].flatMap((impls) =>
      impls.size > 1 ? [...impls.values()].flat() : [],
    ),
  );
}

/** Every name in a type. */
const heads = ({ is, args }: Type): Node[] => [...is, ...args.flatMap(heads)];
const RESULT = new Set(["function", "method", "const", "static"]);
export function exchanges(
  selection: SelectionFacts,
  /** The project's crates, as a path names them, with their folders. */
  crates: ReadonlyMap<string, string>,
  /**
   * For answers of the second run, behind a feature. Without it nothing here
   * may differ from what the default run's code has always been asked.
   */
  behind = false,
): Exchanges {
  const { symbolFact, importsByFile, moduleChain } = selection;
  const {
    meant,
    brought,
    whole,
    typed,
    members,
    methods,
    traits,
    found,
    contents,
  } = meanings(selection, crates, behind);

  const pairs = new Map<string, Pair>();
  /** Every cause once, with the pairs it begins with. */
  const starts = new Map<Cause, Set<Pair>>();
  const all = new Map<string, Cause>();
  /** Each list of conditions as one object, by which a place knows it. */
  const lists = new Map<string, readonly string[]>();
  const listed = (list: readonly string[]) => {
    const key = list.join("\0");
    const known = lists.get(key) ?? list;
    lists.set(key, known);
    return known;
  };
  const once = (cause: Cause) => {
    const key = JSON.stringify([
      cause.file,
      cause.gone,
      cause.comes,
      cause.apart,
    ]);
    const known = all.get(key) ?? {
      ...cause,
      gone: listed(cause.gone),
      comes: listed(cause.comes),
    };
    all.set(key, known);
    const begins = starts.get(known) ?? new Set<Pair>();
    starts.set(known, begins);
    return begins;
  };
  const unify = (a: Type, b: Type, out: Set<Pair>) => {
    // A method is found through what holds a value (`Box<A>` beside `B`): then
    // any type written in the one can stand for any in the other. Two of one
    // type, or two tuples as long, hold theirs by position: what is alike in
    // both is then in no doubt.
    const alike =
      a.is.length + b.is.length === 0
        ? a.args.length === b.args.length
        : a.is.some((node) => b.is.includes(node));
    const [some, others] =
      behind && !alike ? [heads(a), heads(b)] : [a.is, b.is];
    for (const from of some)
      for (const to of others) {
        if (from === to) continue;
        const key = `${from}\0${to}`;
        let pair = pairs.get(key);
        if (!pair) pairs.set(key, (pair = { from, to }));
        out.add(pair);
      }
    a.args.forEach((each, i) => {
      if (b.args[i]) unify(each, b.args[i], out);
      // The same type has something there that is not written.
      else if (behind && alike) unify(leaf(heads(each)), leaf([ANY]), out);
    });
  };
  interface Version {
    is: Type;
    conditions: readonly string[];
    file: string;
    /** Whether a glob brings it, or a trait. */
    glob?: true;
    trait?: true;
  }
  const compare = (versions: readonly Version[]) => {
    for (const left of versions)
      for (const right of versions) {
        const [gone, comes] = [left.conditions, right.conditions];
        if (left !== right && gone.length + comes.length)
          unify(
            left.is,
            right.is,
            once({ gone, comes, apart: left.trait, file: left.file }),
          );
      }
  };
  const written = (conditions: readonly string[]) =>
    conditions.filter((each) => !each.startsWith("?"));
  const groups = new Map<string, Version[]>();
  const keyOf = ({ file, scope }: Site, name: string, owner = "") =>
    [file, scope, owner, name].join("\0");
  const conditionsOf = (fact: SymbolFact) =>
    written([...fact.conditions, ...(moduleChain.get(fact.id) ?? [])]);
  for (const fact of symbolFact.values()) {
    if (fact.kind === "impl" || !fact.name) continue;
    const { file } = fact;
    const conditions = conditionsOf(fact);
    const key = keyOf(fact, fact.name, fact.owner);
    add(groups, key, { is: whole([fact.id]), conditions, file });
    // One with conditions hides what its type else has by that name.
    if (
      fact.owner &&
      conditions.length &&
      !/\bimpl\b.*\sfor\s/s.test(fact.identity)
    )
      for (const holder of meant([fact.owner], fact))
        for (const { trait } of [
          { trait: [holder] },
          ...(traits.get(holder) ?? []),
        ])
          for (const each of trait.flatMap((node) =>
            outside(node) ? [] : found(node, fact.name),
          ))
            if (
              each !== ANY &&
              each !== fact.id &&
              !written(symbolFact.get(each)?.conditions ?? []).length
            )
              add(groups, key, {
                is: leaf([each]),
                conditions: [],
                file,
              });
    if (fact.alternatives.length)
      compare(
        [
          ...fact.alternatives,
          {
            files: fact.otherwise,
            conditions: [
              `not(any(${fact.alternatives.map((each) => `all(${each.conditions.join(",")})`).join(",")}))`,
            ],
          },
        ].map((each) => ({
          is: leaf(each.files.map((path) => `@${path}`)),
          conditions: each.conditions,
          file,
        })),
      );
    // A type of the language itself has no link.
    const types = fact.twiceTyped.map(({ text, conditions }) => ({
      is: typed(text, fact),
      conditions,
      file,
    }));
    compare(
      types.length === 1
        ? [...types, { is: leaf([ANY]), conditions: [], file }]
        : types,
    );
    if (behind)
      for (const { name, text, conditions } of fact.fieldVersions)
        add(groups, [fact.id, name].join("\0"), {
          is: typed(text, fact),
          conditions,
          file,
        });
  }
  // A type that has another trait in another build has that trait's methods.
  for (const [type, impls] of traits)
    for (const { trait, impl } of impls) {
      const conditions = conditionsOf(impl);
      for (const node of conditions.length ? trait : [])
        for (const [name, nodes] of members.get(node) ?? [])
          add(groups, ["", "", type, name].join("\0"), {
            is: leaf(outside(node) ? [] : nodes),
            conditions,
            file: impl.file,
            trait: true,
          });
    }
  for (const [file, uses] of importsByFile) {
    const globs = new Map<string, Version[]>();
    for (const use of uses) {
      const at = { file, scope: use.scope };
      const conditions = written(use.conditions);
      const path = use.path.replace(/::\*$/, "");
      if (use.glob)
        add(globs, use.scope, {
          is: leaf(meant(path.split("::"), at, true)),
          conditions,
          file,
        });
      else
        add(groups, keyOf(at, use.name), {
          is: whole(brought(use, at)),
          conditions,
          file,
        });
    }
    for (const [scope, versions] of globs) {
      if (versions.some(({ conditions }) => conditions.length))
        compare(versions);
      // A name of the module's own hides what a glob brings, where it is there.
      for (const { is, conditions } of versions)
        for (const [name, nodes] of is.is.flatMap((n) => [...contents(n)])) {
          const known = groups.get(keyOf({ file, scope }, name));
          if (known?.every((each) => each.conditions.length || each.glob))
            known.push({ is: whole(nodes), conditions, file, glob: true });
        }
    }
  }
  for (const versions of groups.values())
    if (versions.length > 1) compare(versions);

  /** The pairs that follow from one: what the two give under one name. */
  const follow = ({ from, to }: Pair): Set<Pair> => {
    count("analyze.rust.pairsFollowed");
    const out = new Set<Pair>();
    const a = symbolFact.get(from);
    const b = symbolFact.get(to);
    if (
      !outside(from) &&
      !outside(to) &&
      (!a || a.kind === "module" || a.identity === "$crate")
    ) {
      const others = contents(to);
      for (const [name, nodes] of contents(from))
        if (others.has(name))
          unify(whole(nodes), whole(others.get(name)!), out);
      return out;
    }
    if (!a && !outside(from)) return out;
    if (a && RESULT.has(a.kind)) {
      if (a.type && to !== ANY)
        unify(typed(a.type, a), b ? typed(b.type ?? "", b) : leaf([ANY]), out);
      if (a.takes && b?.takes) unify(typed(a.takes, a), typed(b.takes, b), out);
      return out;
    }
    if (a?.kind === "macro") {
      const body = (macro: SymbolFact): Node[] =>
        macro.body
          .flatMap((name) => meant([name], macro))
          .filter((node) => !outside(node));
      if (b) unify(leaf(body(a)), leaf(body(b)), out);
      return out;
    }
    const lent = (traits.get(named(from)) ?? []).flatMap(({ trait }) =>
      trait.flatMap((each) =>
        outside(each) ? [] : [...(members.get(each) ?? [])],
      ),
    );
    for (const [name, nodes] of [...(members.get(named(from)) ?? []), ...lent])
      unify(leaf(nodes), leaf(found(to, name)), out);
    for (const [name, text] of a?.fieldTypes ?? [])
      if (b?.fieldTypes.has(name))
        unify(typed(text, a!), typed(b.fieldTypes.get(name)!, b), out);
    for (const one of traits.get(named(from)) ?? [])
      for (const other of traits.get(named(to)) ?? [])
        if (one.trait.some((node) => other.trait.includes(node)))
          unify(one.written, other.written, out);
    return out;
  };
  // Places in builds with the same causes have the same pairs.
  const reached = new Map<string, Map<Node, Pair[]>>();
  const known = new WeakMap<PlaceBuilds, Map<Node, Pair[]>>();
  const at = (place: PlaceBuilds) => {
    let found = known.get(place);
    if (found) return found;
    const live = [...starts].flatMap(([cause, begins], i) =>
      begins.size && place.swaps(cause) ? [{ i, begins }] : [],
    );
    const key = live.map(({ i }) => i).join();
    found = reached.get(key);
    if (!found) {
      found = new Map();
      const seen = new Set(live.flatMap(({ begins }) => [...begins]));
      for (const pair of seen) {
        add(found, named(pair.from), pair);
        for (const next of (pair.next ??= [...follow(pair)])) seen.add(next);
      }
      reached.set(key, found);
    }
    known.set(place, found);
    return found;
  };

  const statements: Exchanges["statements"] = new Map();
  for (const [id, list] of selection.gatedStatements)
    statements.set(
      id,
      list.map(({ conditions, names }) => {
        const nodes = names.flatMap((name) =>
          name.includes(".")
            ? (methods.get(name.split(".").at(-1)!) ?? [])
            : meant(name.split("::"), symbolFact.get(id)!),
        );
        return {
          conditions,
          names: nodes.flatMap((node) => {
            const fact = symbolFact.get(node);
            return fact && RESULT.has(fact.kind)
              ? heads(typed(fact.type ?? "", fact))
              : [node];
          }),
        };
      }),
    );
  // `impl Conv<u8> for M` beside `impl Conv<u16> for M`.
  const chosenBy = new Map<Node, Node[]>();
  for (const [holder, impls] of behind ? traits : [])
    for (const { trait, written, impl } of impls) {
      const others = impls.filter(
        (other) =>
          other.impl !== impl &&
          other.trait.some((node) => trait.includes(node)),
      );
      if (!others.length || !written.args.length) continue;
      const by = written.args.flatMap(heads).map(named);
      for (const id of [...(members.get(holder)?.values() ?? [])].flat()) {
        const fact = symbolFact.get(id);
        if (
          fact?.file === impl.file &&
          impl.start <= fact.start &&
          fact.end <= impl.end
        )
          chosenBy.set(id, by);
      }
    }
  return {
    at,
    statements,
    chosenBy,
    has: (node, name) => found(node, name).length > 0,
    byConstant: behind ? constantMembers(symbolFact.values()) : new Set(),
  };
}

/** Whether another build of the place can have another item there. */
export function exchanged(
  { at, statements, has, chosenBy }: Exchanges,
  place: PlaceBuilds,
  /** The file it is in. */
  file: string,
  target: Node | undefined,
  /** The crate and declaring path of an answer outside the project. */
  library: { unit: string; symbol: string } | undefined,
  called: string,
  enclosing: string | undefined,
  /** Whether it is of a second run: behind a feature. */
  second: boolean,
): boolean {
  const pairs = at(place);
  const some = (node: Node, crate?: string) =>
    crate === undefined
      ? pairs.has(node)
      : !!pairs
          .get(node)
          ?.some(
            ({ from, to }) =>
              (from === ANY || from.startsWith(`~${crate}::`)) &&
              has(to, called),
          );
  if (target && some(target)) return true;
  if (chosenBy.get(target ?? "")?.some((node) => some(node))) return true;
  if (library) {
    const crate = beyond(library.unit.replaceAll("-", "_"), "").slice(1, -2);
    // Its types, its traits and its own name; not the modules on the way.
    for (const [name] of library.symbol.matchAll(
      second
        ? /\b(?:[A-Z]\w*|[iuf]\d+|[iu]size|bool|char|str)\b|\w+$/g
        : /\b[A-Z]\w*|\w+$/g,
    ))
      if (some(`~${name}`, crate)) return true;
  }
  return (statements.get(enclosing ?? "") ?? []).some(
    ({ conditions, names }) =>
      names.some((node) => !outside(node) && has(node, called)) &&
      place.decides(conditions, file),
  );
}
