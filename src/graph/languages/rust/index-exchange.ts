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
import {
  add,
  ANY,
  beyond,
  DEPTH,
  leaf,
  meanings,
  named,
  outside,
  type Node,
  type Site,
  type Type,
} from "./index-meanings.js";
import {
  lastSegment,
  type SelectionFacts,
  type SymbolFact,
} from "./index-selection-facts.js";

/** What one place asks of the builds it is in (index-builds.ts). */
export interface PlaceBuilds {
  /** Conditions that some build answers otherwise than the indexed one. */
  decides: (conditions: readonly string[], file: string) => boolean;
  /** Conditions off in the index that some build has on, or may have. */
  elsewhere: (conditions: readonly string[], file: string) => boolean;
  /** Whether some build of the place has the other version. */
  lives: Map<Cause, boolean>;
}

/** The version that goes in another build, or the one that comes. */
export interface Cause {
  conditions: readonly string[];
  file: string;
  goes: boolean;
  /** The file of the only module that can come by it: through a private field. */
  inside?: string;
}
/** What another can stand for, and that other. */
interface Pair {
  from: Node;
  to: Node;
}
export interface Exchanges {
  /** Why another can stand for an item: by its id, or by name and crate outside. */
  causes: Map<Node, Map<Cause, Pair[]>>;
  /** By function: its conditional statements, and what they name. */
  statements: Map<string, { conditions: string[]; names: Node[] }[]>;
  /** Whether a type has a member of a name. */
  has: (node: Node, name: string) => boolean;
}

const RESULT = new Set(["function", "method", "const", "static"]);
/** Whether a file is a module's own or one of those under it. */
const inModule = (file: string, module: string) =>
  file === module ||
  file.startsWith(
    module.replace(/(?<=^|\/)(?:mod|lib|main)\.rs$|\.rs$/, (end) =>
      end === ".rs" ? "/" : "",
    ),
  );

export function exchanges(
  selection: SelectionFacts,
  /** The project's crates, as a path names them, with their folders. */
  crates: ReadonlyMap<string, string>,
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
  } = meanings(selection, crates);

  const open: { from: Node; to: Node; cause: Cause }[] = [];
  const all = new Map<string, Cause>();
  const once = (cause: Cause) => {
    const { file, goes, inside, conditions } = cause;
    const key = [file, goes, inside, ...conditions].join("\0");
    if (!all.has(key)) all.set(key, cause);
    return all.get(key)!;
  };
  const unify = (a: Type, b: Type, cause: Cause) => {
    for (const from of a.is)
      for (const to of b.is) if (from !== to) open.push({ from, to, cause });
    const unknown = b.is.includes(ANY) ? b : undefined;
    a.args.forEach((each, i) => {
      const other = b.args[i] ?? unknown;
      if (other) unify(each, other, cause);
    });
  };
  interface Version {
    is: Type;
    /** The trait, with its arguments, that a method is of. */
    trait?: string | undefined;
    conditions: readonly string[];
    file: string;
  }
  const compare = (versions: readonly Version[]) => {
    for (const left of versions)
      for (const right of versions) {
        const { conditions, file } = left.conditions.length ? left : right;
        // `From<u8>` and `From<u16>` are not two versions of one method.
        const two =
          left.trait &&
          right.trait &&
          left.trait !== right.trait &&
          lastSegment(left.trait) === lastSegment(right.trait);
        if (left !== right && conditions.length && !two)
          unify(
            left.is,
            right.is,
            once({ conditions, file, goes: conditions === left.conditions }),
          );
      }
  };
  const written = (conditions: readonly string[]) =>
    conditions.filter((each) => !each.startsWith("?"));
  const traitOf = ({ identity }: SymbolFact) =>
    /\bimpl\b(?:\s*<.*?>)?\s+(.+?)\s+for\s/s.exec(identity)?.[1];
  const groups = new Map<string, Version[]>();
  const keyOf = ({ file, scope }: Site, name: string, owner = "") =>
    [file, scope, owner, name].join("\0");
  for (const fact of symbolFact.values()) {
    if (fact.kind === "impl" || !fact.name) continue;
    const { file } = fact;
    const conditions = written([
      ...fact.conditions,
      ...(moduleChain.get(fact.id) ?? []),
    ]);
    const key = keyOf(fact, fact.name, fact.owner);
    const trait = traitOf(fact);
    add(groups, key, { is: whole([fact.id]), conditions, file, trait });
    // One with conditions hides what its type else has by that name.
    if (fact.owner && conditions.length && !trait)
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
                trait: traitOf(symbolFact.get(each)!),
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
      else if (use.name !== "_")
        add(groups, keyOf(at, use.name), {
          is: whole(brought(use, at)),
          conditions,
          file,
        });
    }
    for (const [scope, versions] of globs) {
      if (versions.some(({ conditions }) => conditions.length))
        compare(versions);
      // A name of the module itself hides what a glob brings.
      for (const { is, conditions } of versions)
        for (const node of is.is)
          for (const [name, nodes] of contents(node)) {
            const known = groups.get(keyOf({ file, scope }, name));
            if (
              known &&
              (conditions.length ||
                known.some((each) => each.conditions.length))
            )
              known.push({ is: whole(nodes), conditions, file });
          }
    }
  }
  for (const versions of groups.values())
    if (versions.length > 1) compare(versions);

  const causes: Exchanges["causes"] = new Map();
  const done = new Map<Cause, Set<string>>();
  for (let next = open.pop(); next; next = open.pop()) {
    const { from, to, cause } = next;
    const key = `${from}\0${to}`;
    let known = done.get(cause);
    if (!known) done.set(cause, (known = new Set()));
    if (known.has(key)) continue;
    known.add(key);
    const why = causes.get(named(from)) ?? new Map<Cause, Pair[]>();
    causes.set(named(from), why);
    add(why, cause, { from, to });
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
          unify(whole(nodes), whole(others.get(name)!), cause);
      continue;
    }
    if (!a && !outside(from)) continue;
    if (a && RESULT.has(a.kind)) {
      if (a.type && to !== ANY)
        unify(
          typed(a.type, a),
          b ? typed(b.type ?? "", b) : leaf([ANY]),
          cause,
        );
      continue;
    }
    if (a?.kind === "macro") {
      const body = (macro: SymbolFact, depth = DEPTH): Node[] =>
        macro.body.flatMap((name) =>
          meant([name], macro).flatMap((node) => {
            const inner = symbolFact.get(node);
            if (inner?.kind === "macro" && inner !== macro)
              return depth > 0 ? body(inner, depth - 1) : [];
            return outside(node) && !/^[A-Z]/.test(name) ? [] : [node];
          }),
        );
      if (b) unify(leaf(body(a)), leaf(body(b)), cause);
      continue;
    }
    const lent = (traits.get(named(from)) ?? []).flatMap(({ trait }) =>
      trait.flatMap((each) =>
        outside(each) ? [] : [...(members.get(each) ?? [])],
      ),
    );
    for (const [name, nodes] of [...(members.get(named(from)) ?? []), ...lent])
      unify(leaf(nodes), leaf(found(to, name)), cause);
    for (const [name, text] of a?.fieldTypes ?? [])
      if (b?.fieldTypes.has(name))
        unify(
          typed(text, a!),
          typed(b.fieldTypes.get(name)!, b),
          a!.privateFields.has(name)
            ? once({ ...cause, inside: cause.inside ?? a!.file })
            : cause,
        );
    for (const one of traits.get(named(from)) ?? [])
      for (const other of traits.get(named(to)) ?? [])
        if (one.trait.some((node) => other.trait.includes(node)))
          unify(one.written, other.written, cause);
  }

  const heads = ({ is, args }: Type): Node[] => [...is, ...args.flatMap(heads)];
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
  return {
    causes,
    statements,
    has: (node, name) => found(node, name).length > 0,
  };
}

/** Whether another build of the place can have another item there. */
export function exchanged(
  { causes, statements, has }: Exchanges,
  place: PlaceBuilds,
  /** The file it is in. */
  file: string,
  target: Node | undefined,
  /** The crate and declaring path of an answer outside the project. */
  library: { unit: string; symbol: string } | undefined,
  called: string,
  enclosing: string | undefined,
): boolean {
  const live = (cause: Cause) => {
    if (cause.inside !== undefined && !inModule(file, cause.inside))
      return false;
    let known = place.lives.get(cause);
    if (known === undefined) {
      known = (cause.goes ? place.decides : place.elsewhere)(
        cause.conditions,
        cause.file,
      );
      place.lives.set(cause, known);
    }
    return known;
  };
  const some = (node: Node, crate?: string) => {
    for (const [cause, pairs] of causes.get(node) ?? [])
      if (
        (crate === undefined ||
          pairs.some(
            ({ from, to }) =>
              (from === ANY || from.startsWith(`~${crate}::`)) &&
              has(to, called),
          )) &&
        live(cause)
      )
        return true;
    return false;
  };
  if (target && some(target)) return true;
  if (library) {
    const crate = beyond(library.unit.replaceAll("-", "_"), "").slice(1, -2);
    // Its types, its traits and its own name; not the modules on the way.
    for (const [name] of library.symbol.matchAll(/\b[A-Z]\w*|\w+$/g))
      if (some(`~${name}`, crate)) return true;
  }
  return (statements.get(enclosing ?? "") ?? []).some(
    ({ conditions, names }) =>
      names.some((node) => !outside(node) && has(node, called)) &&
      place.decides(conditions, file),
  );
}
