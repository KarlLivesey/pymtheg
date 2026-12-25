// SPDX-License-Identifier: MIT
/**
 * What the names and types written in declarations mean, in any build: every
 * item a name can stand for, what a type has inside it, and which members a
 * type has of its own, of its traits and through `Deref`.
 */
import {
  inScopeChain,
  lastSegment,
  type FileImport,
  type SelectionFacts,
  type SymbolFact,
} from "./index-selection-facts.js";

/** An item's graph id, `~crate::Name` outside, `@file`, `#folder` of a crate. */
export type Node = string;
/** Something of which nothing is known, nor what it gives in turn. */
export const ANY = "~*::*";
/** A written type: what its name can mean, and what is written in it. */
export interface Type {
  is: Node[];
  args: Type[];
  /** A generic parameter's name. */
  parameter?: string;
}
export const leaf = (is: Node[]): Type => ({ is, args: [] });
const several = (types: Type[]): Type =>
  types.length === 1 ? types[0]! : { is: [], args: types };
/** A value written for a const parameter: a number, a character, a block. */
const CONSTANT = /(?<=[<,]\s*)(?:-?\d\w*|'(?:\\.[^']*|[^'\\])'|\{[^{}]*\})/g;
/** A type without its arrays' lengths: a name in one is no type. */
export function withoutLengths(text: string): string {
  let out = "";
  let within = 0;
  for (const c of text) {
    if (!within) {
      if (c === ";") within = 1;
      else out += c;
    } else if ("[({".includes(c)) within++;
    else if ("])}".includes(c) && --within === 0) out += c;
  }
  return out;
}
export type Site = Pick<SymbolFact, "file" | "scope"> & Partial<SymbolFact>;

const WORDS = new Set("mut dyn impl const static for where as fn".split(" "));
const KEYWORD = new Set(["crate", "self", "super", "$crate", "Self", ""]);
export const DEPTH = 4;
export const outside = (node: Node) => node.startsWith("~");
/** The standard library has one name for its crates, as its prelude has none. */
export const beyond = (crate: string, name: string): Node =>
  `~${/^(?:std|core|alloc)$/.test(crate) ? "" : crate}::${name}`;
/** One outside is known by its name: a path to it need not say its crate. */
export const named = (node: Node) =>
  outside(node) ? `~${lastSegment(node)}` : node;
export const add = <K, V>(map: Map<K, V[]>, key: K, ...values: V[]) => {
  const known = map.get(key);
  if (known) known.push(...values);
  else map.set(key, values);
};

export function meanings(
  selection: SelectionFacts,
  /** The project's crates, as a path names them, with their folders. */
  crates: ReadonlyMap<string, string>,
  /** For code behind a feature: a name in an array's length is no type. */
  behind = false,
) {
  const { symbolFact, importsByFile } = selection;
  const free = [...symbolFact.values()].filter(
    (fact) => fact.owner === undefined && fact.kind !== "impl" && fact.name,
  );
  const byName = new Map<string, SymbolFact[]>();
  const bySite = new Map<string, SymbolFact[]>();
  for (const fact of free) {
    add(byName, fact.name, fact);
    add(bySite, `${fact.file}\0${fact.scope}`, fact);
  }
  let opened: Set<string> | undefined;
  /** Whether a glob can bring an item: a variant only if some `use` in the
   * project names its enum so. */
  const byGlob = ({ kind, identity }: SymbolFact): boolean => {
    if (kind !== "variant") return true;
    opened ??= new Set(
      [...importsByFile.values()]
        .flat()
        .filter(({ glob }) => glob)
        .map(({ path }) => lastSegment(path.replace(/::\*$/, ""))),
    );
    return opened.has(identity.split("::").at(-2) ?? "");
  };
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
  let homes: Map<string, SymbolFact> | undefined;
  /** The module that a path of `self`, `super` and `crate` alone names. */
  const moduleBy = (path: readonly string[], { file, scope }: Site): Node => {
    if (!homes) {
      homes = new Map();
      for (const fact of free)
        for (const each of fact.files) homes.set(each, fact);
    }
    // The modules written around it in its file; a function is none.
    let around: SymbolFact[] = [];
    const enter = (at: string, within: string) => {
      around = [];
      let outer = "";
      for (const name of within ? within.split("::") : []) {
        const module = bySite
          .get(`${at}\0${outer}`)
          ?.find((fact) => fact.kind === "module" && fact.name === name);
        if (!module) break;
        around.push(module);
        outer = outer ? `${outer}::${name}` : name;
      }
    };
    let here = file;
    const up = () => {
      if (around.pop()) return true;
      const home = homes!.get(here);
      if (!home || home.file === here) return false;
      here = home.file;
      enter(here, home.scope);
      return true;
    };
    enter(here, scope);
    for (const each of path) {
      if (each === "super") up();
      if (each === "crate") for (let i = 0; i < 99 && up(); i++);
    }
    return around.at(-1)?.id ?? `@${here}`;
  };
  /** What a written path can mean. */
  const meant = (path: readonly string[], at: Site, use = false): Node[] => {
    if (use && path.every((each) => /^(?:self|super|crate)$/.test(each)))
      return [moduleBy(path, at)];
    const known = selection.written
      .get(at.file)
      ?.get(path.join("::"))
      ?.find((each) => at.start! <= each.at && each.at < at.end!);
    if (known && !known.ids.includes(at.id!)) return known.ids;
    const name = path.at(-1)!;
    const visible = ({ scope }: { scope: string }) =>
      inScopeChain(scope, at.scope);
    const all = byName.get(name) ?? [];
    const uses = (importsByFile.get(at.file) ?? []).filter(visible);
    if (path.length === 1 && !use) {
      const own = all.filter(
        (fact) => fact.file === at.file && visible(fact) && byGlob(fact),
      );
      if (own.length) return own.map(({ id }) => id);
      const bound = uses.filter((each) => !each.glob && each.name === name);
      if (bound.length) return bound.flatMap((each) => brought(each, at));
      // What a glob of a project's module can bring.
      const globs = uses.some(
        (each) => each.glob && local(each.path.split("::")[0]!, at),
      );
      const others = globs ? all.filter(byGlob) : [];
      return others.length ? others.map(({ id }) => id) : [`~::${name}`];
    }
    const first = path[0]!;
    const folder = crates.get(first);
    if (path.length === 1 && folder !== undefined) return [`#${folder}`];
    if (!local(first, at)) return [beyond(first, name)];
    return all.length ? all.map(({ id }) => id) : [beyond(first, name)];
  };
  const brought = (use: FileImport, at: Site): Node[] =>
    use.targets.length ? use.targets : meant(use.path.split("::"), at, true);

  /** What a name is, with what is written for its parameters. An alias is the type it names. */
  const whole = (nodes: Node[], args: Type[] = [], depth = DEPTH): Type => {
    const each = nodes.map((node): Type => {
      const fact = symbolFact.get(node);
      // One that is left out is the default its declaration writes, which can
      // name those before it.
      const given = [...args];
      const defaults = (behind && depth > 0 && fact?.defaults) || [];
      const put = (type: Type): Type => {
        const i = defaults.findIndex(
          ([name]) => type.parameter === name || type.is[0] === `~::${name}`,
        );
        return i < 0
          ? { ...type, args: type.args.map(put) }
          : (given[i] ?? leaf([ANY]));
      };
      for (const [, text] of defaults.slice(args.length))
        if (text) given.push(put(typed(text, fact!, depth - 1)));
      if (fact?.kind !== "type" || !fact.type || depth === 0)
        return { is: [node], args: given };
      if (defaults.length) return put(typed(fact.type, fact, depth - 1));
      // Its parameters stand in the order they are written.
      const names: string[] = [];
      const fill = (type: Type): Type => {
        if (type.parameter === undefined)
          return { ...type, args: type.args.map(fill) };
        if (!names.includes(type.parameter)) names.push(type.parameter);
        return args[names.indexOf(type.parameter)] ?? leaf([]);
      };
      return fill(typed(fact.type, fact, depth - 1));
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
      (behind ? withoutLengths(text).replace(CONSTANT, "0") : text).match(
        /->|(?<=[<,]\s*)0|[<>()[\]]|'?(?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*/g,
      ) ?? [];
    let next = 0;
    const list = (): Type[] => {
      const out: Type[] = [];
      while (next < tokens.length) {
        const token = tokens[next++]!.replace(/\s+/g, "");
        if (/^[>)\]]$/.test(token)) break;
        if (/^[<([]$/.test(token)) out.push(several(list()));
        // It takes a parameter's place, whatever its value.
        if (token === "0") out.push(leaf([]));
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
  const traits = new Map<
    Node,
    { trait: Node[]; written: Type; impl: SymbolFact }[]
  >();
  for (const fact of symbolFact.values()) {
    const impl =
      fact.kind === "impl"
        ? /\bimpl\b(?:\s*<.*?>)?\s+(.+?)\s+for\s+(.+)$/s.exec(fact.identity)
        : null;
    if (impl) {
      const written = typed(impl[1]!, fact);
      for (const node of typed(impl[2]!, fact).is)
        add(traits, named(node), { trait: written.is, written, impl: fact });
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
  /** Where the items of a module stand: a file of its own can be two. */
  const sitesOf = (node: Node): Site[] => {
    const fact = symbolFact.get(node);
    if (fact?.identity === "$crate") return [{ file: fact.file, scope: "" }];
    if (node.startsWith("@")) return [{ file: node.slice(1), scope: "" }];
    if (fact?.kind !== "module") return [];
    if (fact.files.length)
      return fact.files.map((file) => ({ file, scope: "" }));
    const scope = [fact.scope, fact.name].filter(Boolean).join("::");
    return [{ file: fact.file, scope }];
  };
  /** The function of a module that a place is in, if it is in one. */
  const functionAt = (at: Site): SymbolFact | undefined => {
    const scope = sitesOf(moduleBy(["self"], at))[0]!.scope;
    const [name] = at.scope.slice(scope ? scope.length + 2 : 0).split("::");
    return bySite
      .get(`${at.file}\0${scope}`)
      ?.find((fact) => fact.kind === "function" && fact.name === name);
  };
  const placeOf = ({ file, scope }: Site) => `${file}\0${scope}`;
  const outer = new Map<string, Set<string>>();
  /** The module of a place and those around it, by where they stand. */
  const around = (at: Site): Set<string> => {
    let known = outer.get(placeOf(at));
    if (known) return known;
    outer.set(placeOf(at), (known = new Set()));
    let site = sitesOf(moduleBy(["self"], at))[0];
    while (site && !known.has(placeOf(site))) {
      known.add(placeOf(site));
      site = sitesOf(moduleBy(["super"], site))[0];
    }
    return known;
  };
  /** Whether a place sees what a module keeps to itself. */
  const within = (at: Site, module: Node) =>
    sitesOf(module).some((site) => around(at).has(placeOf(site)));
  const open = new Map<Node, Set<string>>();
  /** The names a glob in a place brings from a module. */
  const brings = (module: Node, at: Site): Iterable<string> => {
    const all = contents(module);
    return sitesOf(module).length && !within(at, module)
      ? open.get(module)!
      : all.keys();
  };
  /**
   * What a name is that a glob in a place brings from a module, each with the
   * conditions written there.
   */
  const versions = (
    node: Node,
    name: string,
    from: Site,
    depth = DEPTH,
  ): { nodes: Node[]; conditions: string[] }[] => {
    const inner = within(from, node);
    const sites = sitesOf(node);
    const out = sites.flatMap((at) => [
      ...(bySite.get(`${at.file}\0${at.scope}`) ?? [])
        .filter((fact) => fact.name === name && (inner || !fact.hidden))
        .map(({ id, conditions }) => ({ nodes: [id], conditions })),
      ...(importsByFile.get(at.file) ?? [])
        .filter(
          (use) =>
            use.scope === at.scope &&
            !use.glob &&
            use.name === name &&
            (inner || !use.hidden),
        )
        .map((use) => ({
          nodes: brought(use, at),
          conditions: use.conditions,
        })),
    ]);
    // Without conditions it hides what a glob there brings.
    if (depth > 0 && out.every(({ conditions }) => conditions.length))
      for (const at of sites)
        for (const use of importsByFile.get(at.file) ?? [])
          if (use.scope === at.scope && use.glob && (inner || !use.hidden))
            for (const module of globbed(use, at))
              if (contents(module).has(name))
                out.push(
                  ...versions(module, name, at, depth - 1).map((each) => ({
                    nodes: each.nodes,
                    conditions: [...use.conditions, ...each.conditions],
                  })),
                );
    return out.length
      ? out
      : [{ nodes: contents(node).get(name) ?? [], conditions: [] }];
  };
  /** What a path names that no link has: from module to module, else by name. */
  const walked = (path: readonly string[], at: Site): Node[] => {
    const start = path.findIndex(
      (each) => !/^(?:self|super|crate)$/.test(each),
    );
    if (start < 0) return meant(path, at, true);
    const folder = start ? undefined : crates.get(path[0]!);
    let nodes: Node[] =
      folder === undefined
        ? [moduleBy(start ? path.slice(0, start) : ["self"], at)]
        : [`#${folder}`];
    for (const name of path.slice(folder === undefined ? start : 1))
      nodes = nodes.flatMap((node) => contents(node).get(name) ?? []);
    return nodes.length ? nodes : meant(path, at, true);
  };
  const globbed = ({ path }: { path: string }, at: Site): Node[] =>
    walked(path.replace(/::\*$/, "").split("::"), at);
  const contents = (node: Node): Map<string, Node[]> => {
    const known = inside.get(node);
    if (known) return known;
    const out = new Map<string, Node[]>();
    inside.set(node, out);
    const seen = new Set<string>();
    open.set(node, seen);
    const take = (at: Site) => {
      for (const fact of bySite.get(`${at.file}\0${at.scope}`) ?? []) {
        add(out, fact.name, fact.id);
        if (!fact.hidden) seen.add(fact.name);
      }
      for (const use of importsByFile.get(at.file) ?? [])
        if (use.scope === at.scope && !use.glob) {
          add(out, use.name, ...brought(use, at));
          if (!use.hidden) seen.add(use.name);
        }
      for (const use of importsByFile.get(at.file) ?? [])
        if (use.scope === at.scope && use.glob)
          for (const module of globbed(use, at))
            for (const name of brings(module, at)) {
              if (!out.has(name)) out.set(name, contents(module).get(name)!);
              if (!use.hidden && open.get(module)!.has(name)) seen.add(name);
            }
    };
    if (node.startsWith("#")) {
      const folder = node.slice(1);
      for (const each of free)
        if (!folder || each.file.startsWith(`${folder}/`))
          add(out, each.name, each.id);
    } else sitesOf(node).forEach(take);
    return out;
  };
  return {
    ...{ meant, brought, whole, typed },
    ...{
      members,
      methods,
      traits,
      found,
      contents,
      versions,
      globbed,
      walked,
      brings,
      functionAt,
    },
  };
}
