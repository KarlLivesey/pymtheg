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
  fileModule,
  inScopeChain,
  lastSegment,
  type FileImport,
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

/** An item's graph id, `~crate::Name` outside, `@file`, `#folder` of a crate. */
type Node = string;
/** Something of which nothing is known, nor what it gives in turn. */
const ANY = "~*::*";
/** A written type: what its name can mean, and what is written in it. */
interface Type {
  is: Node[];
  args: Type[];
  /** A generic parameter's name. */
  parameter?: string;
}
const leaf = (is: Node[]): Type => ({ is, args: [] });
const several = (types: Type[]): Type =>
  types.length === 1 ? types[0]! : { is: [], args: types };
type Site = Pick<SymbolFact, "file" | "scope"> & Partial<SymbolFact>;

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
const WORDS = new Set("mut dyn impl const static for where as fn".split(" "));
const KEYWORD = new Set(["crate", "self", "super", "$crate", "Self", ""]);
const PRIMITIVE = /^(?:bool|char|str|f\d+|[iu](?:\d+|size))$/;
const DEPTH = 4;
const outside = (node: Node) => node.startsWith("~");
/** The standard library has one name for its crates, as its prelude has none. */
const beyond = (crate: string, name: string): Node =>
  `~${/^(?:std|core|alloc)$/.test(crate) ? "" : crate}::${name}`;
/** One outside is known by its name: a path to it need not say its crate. */
const named = (node: Node) => (outside(node) ? `~${lastSegment(node)}` : node);

/** Whether a file is a module's own or one of those under it. */
const inModule = (file: string, module: string) =>
  file === module ||
  file.startsWith(
    module.replace(/(?<=^|\/)(?:mod|lib|main)\.rs$|\.rs$/, (end) =>
      end === ".rs" ? "/" : "",
    ),
  );

const add = <K, V>(map: Map<K, V[]>, key: K, ...values: V[]) => {
  const known = map.get(key);
  if (known) known.push(...values);
  else map.set(key, values);
};

export function exchanges(
  selection: SelectionFacts,
  /** The project's crates, as a path names them, with their folders. */
  crates: ReadonlyMap<string, string>,
): Exchanges {
  const { symbolFact, importsByFile, moduleChain } = selection;
  const free = [...symbolFact.values()].filter(
    (fact) => fact.owner === undefined && fact.kind !== "impl" && fact.name,
  );
  const byName = new Map<string, SymbolFact[]>();
  const bySite = new Map<string, SymbolFact[]>();
  for (const fact of free) {
    add(byName, fact.name, fact);
    add(bySite, `${fact.file}\0${fact.scope}`, fact);
  }
  const renamed = new Map<
    string,
    { use: FileImport; file: string; scope: string }[]
  >();
  for (const [file, uses] of importsByFile)
    for (const use of uses)
      if (!use.glob && use.name !== lastSegment(use.path))
        add(renamed, use.name, { use, file, scope: use.scope });

  /** Whether a path that starts so leads into the project. */
  const local = (first: string, at: Site) =>
    KEYWORD.has(first) ||
    crates.has(first) ||
    !!importsByFile
      .get(at.file)
      ?.some(
        (use) =>
          (use.glob ? byName.has(first) : use.name === first) &&
          inScopeChain(use.scope, at.scope),
      ) ||
    !!byName
      .get(first)
      ?.some(
        ({ file, scope }) => file === at.file && inScopeChain(scope, at.scope),
      );
  /** Whether a place is directly in the module or crate a path names. */
  const within = (
    { file, scope }: { file: string; scope: string },
    module: readonly string[],
  ) => {
    const folder = module.length === 1 ? crates.get(module[0]!) : undefined;
    return folder === undefined
      ? `${fileModule(file)}::${scope}`.split("::").filter(Boolean).at(-1) ===
          module.at(-1)
      : !folder || file.startsWith(`${folder}/`);
  };
  /** What a written path can mean. */
  const meant = (
    path: readonly string[],
    at: Site,
    use = false,
    depth = DEPTH,
  ): Node[] => {
    const known = selection.written
      .get(at.file)
      ?.get(path.join("::"))
      ?.find((each) => at.start! <= each.at && each.at < at.end!);
    if (known && !known.ids.includes(at.id!)) return known.ids;
    const name = path.at(-1)!;
    if (KEYWORD.has(name) && path.length > 1) return [];
    const visible = ({ scope }: { scope: string }) =>
      inScopeChain(scope, at.scope);
    const all = byName.get(name) ?? [];
    const uses = (importsByFile.get(at.file) ?? []).filter(visible);
    if (path.length === 1 && !use) {
      const own = all.filter((fact) => fact.file === at.file && visible(fact));
      if (own.length) return own.map(({ id }) => id);
      const bound = uses.filter((each) => !each.glob && each.name === name);
      if (bound.length)
        return bound.flatMap((each) => brought(each, at, depth - 1));
      // What a glob of a project's module brings; the language's own are not.
      const globs = PRIMITIVE.test(name)
        ? []
        : uses
            .filter((each) => each.glob)
            .map((each) => each.path.replace(/::\*$/, "").split("::"))
            .filter((each) => local(each[0]!, at));
      const near = all.filter((fact) =>
        globs.some((each) => KEYWORD.has(each.at(-1)!) || within(fact, each)),
      );
      const brings = near.length || !globs.length ? near : all;
      return brings.length ? brings.map(({ id }) => id) : [`~::${name}`];
    }
    const first = path[0]!;
    const folder = crates.get(first);
    if (path.length === 1 && folder !== undefined) return [`#${folder}`];
    if (!local(first, at)) return [beyond(first, name)];
    // Those of the module the path names, if it declares or renames any.
    const others = depth > 0 ? (renamed.get(name) ?? []) : [];
    const module = path.slice(0, -1);
    const near = [
      all.filter((each) => within(each, module)),
      others.filter((each) => within(each, module)),
    ] as const;
    const [items, renames] = near.some(({ length }) => length)
      ? near
      : [all, others];
    const ids = [
      ...items.map(({ id }) => id),
      ...renames.flatMap((each) => brought(each.use, each, depth - 1)),
    ];
    return ids.length ? ids : [beyond(first, name)];
  };
  const brought = (use: FileImport, at: Site, depth = DEPTH): Node[] =>
    use.targets.length || depth < 0
      ? use.targets
      : meant(use.path.split("::"), at, true, depth);

  /** What a name is, with what is written for its parameters. An alias is the type it names. */
  const whole = (nodes: Node[], args: Type[] = [], depth = DEPTH): Type => {
    const each = nodes.map((node): Type => {
      const alias = symbolFact.get(node);
      if (alias?.kind !== "type" || !alias.type || depth === 0)
        return { is: [node], args };
      // Its parameters stand in the order they are written.
      const names: string[] = [];
      const fill = (type: Type): Type => {
        if (type.parameter === undefined)
          return { ...type, args: type.args.map(fill) };
        if (!names.includes(type.parameter)) names.push(type.parameter);
        return args[names.indexOf(type.parameter)] ?? leaf([]);
      };
      return fill(typed(alias.type, alias, depth - 1));
    });
    return each.length === 1
      ? each[0]!
      : { is: [...new Set(each.flatMap(({ is }) => is))], args };
  };
  const types = new Map<string, Type>();
  const typed = (text: string, at: Site, depth = DEPTH): Type => {
    const key = `${at.id}\0${depth}\0${text}`;
    let type = types.get(key);
    if (!type) types.set(key, (type = read(text, at, depth)));
    return type;
  };
  const read = (text: string, at: Site, depth: number): Type => {
    const tokens =
      text.match(
        /->|[<>()[\]]|'?(?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*/g,
      ) ?? [];
    let next = 0;
    const list = (): Type[] => {
      const out: Type[] = [];
      while (next < tokens.length) {
        const token = tokens[next++]!.replace(/\s+/g, "");
        if (/^[>)\]]$/.test(token)) break;
        if (/^[<([]$/.test(token)) out.push(several(list()));
        if (!/^[A-Za-z_:]/.test(token) || WORDS.has(token)) continue;
        const args = /^[<(]$/.test(tokens[next] ?? "") ? (next++, list()) : [];
        const nodes =
          token === "Self"
            ? at.owner
              ? meant([at.owner], at)
              : []
            : meant(token.split("::"), at);
        out.push(
          nodes[0] === `~::${token}` && /^[A-Z]\d?$/.test(token)
            ? { is: [], args: [], parameter: token }
            : whole(nodes, args, depth),
        );
      }
      return out;
    };
    return several(list());
  };

  const members = new Map<Node, Map<string, Node[]>>();
  const methods = new Map<string, Node[]>();
  const traits = new Map<Node, { trait: Node[]; written: Type }[]>();
  for (const fact of symbolFact.values()) {
    const impl =
      fact.kind === "impl"
        ? /\bimpl\b(?:\s*<.*?>)?\s+(.+?)\s+for\s+(.+)$/s.exec(fact.identity)
        : null;
    if (impl) {
      const written = typed(impl[1]!, fact);
      for (const node of typed(impl[2]!, fact).is)
        add(traits, named(node), { trait: written.is, written });
    }
    const holders = fact.owner
      ? meant([fact.owner], fact)
      : (bySite.get(`${fact.file}\0${fact.scope}`) ?? [])
          .concat(byName.get(fact.identity.split("::").at(-2) ?? "") ?? [])
          .filter(
            ({ file, kind, start, end, id }) =>
              file === fact.file &&
              ["enum", "trait"].includes(kind) &&
              id !== fact.id &&
              start <= fact.start &&
              fact.end <= end,
          )
          .map(({ id }) => id);
    if (holders.length) add(methods, fact.name, fact.id);
    for (const holder of new Set(holders.map(named))) {
      const known = members.get(holder) ?? new Map<string, Node[]>();
      members.set(holder, known);
      add(known, fact.name, fact.id);
    }
  }
  /** A type's members of a name: its own, else a trait's, and through `*`. */
  const found = (node: Node, name: string, depth = 2): Node[] => {
    if (outside(node)) return [ANY];
    const own = members.get(node)?.get(name) ?? [];
    const lent = own.length
      ? []
      : (traits.get(node) ?? []).flatMap(({ trait }) =>
          trait.flatMap((each) =>
            outside(each) ? [] : (members.get(each)?.get(name) ?? []),
          ),
        );
    const target = depth > 0 ? (members.get(node)?.get("Target") ?? []) : [];
    const through = target.flatMap((id) => {
      const fact = symbolFact.get(id)!;
      return typed(fact.type ?? "", fact).is.flatMap((each) =>
        outside(each) ? [] : found(each, name, depth - 1),
      );
    });
    return [...own, ...lent, ...through];
  };

  const inside = new Map<Node, Map<string, Node[]>>();
  const contents = (node: Node): Map<string, Node[]> => {
    const known = inside.get(node);
    if (known) return known;
    const out = new Map<string, Node[]>();
    inside.set(node, out);
    const take = (at: Site) => {
      for (const fact of bySite.get(`${at.file}\0${at.scope}`) ?? [])
        add(out, fact.name, fact.id);
      for (const use of importsByFile.get(at.file) ?? [])
        if (use.scope === at.scope && !use.glob)
          add(out, use.name, ...brought(use, at));
    };
    const fact = symbolFact.get(node);
    if (fact?.identity === "$crate") take({ file: fact.file, scope: "" });
    else if (node.startsWith("@")) take({ file: node.slice(1), scope: "" });
    else if (node.startsWith("#")) {
      const folder = node.slice(1);
      for (const each of free)
        if (!folder || each.file.startsWith(`${folder}/`))
          add(out, each.name, each.id);
    } else if (fact?.kind === "module") {
      for (const file of fact.files) take({ file, scope: "" });
      if (!fact.files.length)
        take({
          file: fact.file,
          scope: [fact.scope, fact.name].filter(Boolean).join("::"),
        });
    }
    return out;
  };

  // ---- the pairs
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
