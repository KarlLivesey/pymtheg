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
  /** What is written around the names in it, each a `_`: `&_`, `_4`. */
  form?: string;
}
export const leaf = (is: Node[]): Type => ({ is, args: [] });
const several = (types: Type[], form = ""): Type => {
  const [only] = types;
  if (types.length !== 1 || !only) return { is: [], args: types, form };
  return form === "_" ? only : { ...only, form: `${form}|${only.form ?? ""}` };
};
/** Whether two types are written alike but for the names in them. */
export const sameForm = (a: Type, b: Type): boolean =>
  (a.form ?? "") === (b.form ?? "") &&
  a.args.length === b.args.length &&
  a.args.every((each, i) => sameForm(each, b.args[i]!));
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
  /** What a written path can mean. */
  const meant = (path: readonly string[], at: Site, use = false): Node[] => {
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
      const own = all.filter((fact) => fact.file === at.file && visible(fact));
      if (own.length) return own.map(({ id }) => id);
      const bound = uses.filter((each) => !each.glob && each.name === name);
      if (bound.length) return bound.flatMap((each) => brought(each, at));
      // What a glob of a project's module can bring.
      const globs = uses.some(
        (each) => each.glob && local(each.path.split("::")[0]!, at),
      );
      return globs && all.length ? all.map(({ id }) => id) : [`~::${name}`];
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
  const whole = (
    nodes: Node[],
    args: Type[] = [],
    depth = DEPTH,
    form = "",
  ): Type => {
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
        return given[i] ?? { ...type, args: type.args.map(put) };
      };
      for (const [, text] of defaults.slice(args.length))
        if (text) given.push(put(typed(text, fact!, depth - 1)));
      if (fact?.kind !== "type" || !fact.type || depth === 0)
        return {
          is: [node],
          args: given,
          form: form + "_".repeat(given.length - args.length),
        };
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
      : { is: [...new Set(each.flatMap(({ is }) => is))], args, form };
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
      (behind ? withoutLengths(text) : text).match(
        /->|[<>()[\]&*+]|\d\w*|'?(?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*/g,
      ) ?? [];
    let next = 0;
    const list = () => {
      const out: Type[] = [];
      let form = "";
      while (next < tokens.length) {
        const token = tokens[next++]!.replace(/\s+/g, "");
        if (/^[>)\]]$/.test(token)) break;
        if (/^[<([]$/.test(token)) {
          const inner = list();
          out.push(several(inner.out, inner.form));
          form += token + inner.form;
        }
        if (!/^[A-Za-z_:]/.test(token) || WORDS.has(token)) {
          if (!/^[<(']/.test(token)) form += token;
          continue;
        }
        form += "_";
        const args = /^[<(]$/.test(tokens[next] ?? "")
          ? (next++, list())
          : undefined;
        const nodes =
          token === "Self"
            ? at.owner
              ? meant([at.owner], at)
              : []
            : meant(token.split("::"), at);
        out.push(
          nodes[0] === `~::${token}` && /^[A-Z]\d?$/.test(token)
            ? // Not known, so like nothing but another such one.
              { is: [], args: [], parameter: token, form: "?" }
            : whole(nodes, args?.out, depth, args?.form),
        );
      }
      return { out, form };
    };
    const { out, form } = list();
    return several(out, form);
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
      for (const use of importsByFile.get(at.file) ?? [])
        if (use.scope === at.scope && use.glob)
          for (const module of meant(
            use.path.replace(/::\*$/, "").split("::"),
            at,
            true,
          ))
            for (const [name, nodes] of contents(module))
              if (!out.has(name)) out.set(name, nodes);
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
