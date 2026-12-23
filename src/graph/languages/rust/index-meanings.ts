// SPDX-License-Identifier: MIT
/**
 * What the names and types written in declarations mean, in any build: every
 * item a name can stand for, what a type has inside it, and which members a
 * type has of its own, of its traits and through `Deref`.
 */
import {
  fileModule,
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
export type Site = Pick<SymbolFact, "file" | "scope"> & Partial<SymbolFact>;

const WORDS = new Set("mut dyn impl const static for where as fn".split(" "));
const KEYWORD = new Set(["crate", "self", "super", "$crate", "Self", ""]);
const PRIMITIVE = /^(?:bool|char|str|f\d+|[iu](?:\d+|size))$/;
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
  return {
    ...{ meant, brought, whole, typed },
    ...{ members, methods, traits, found, contents },
  };
}
