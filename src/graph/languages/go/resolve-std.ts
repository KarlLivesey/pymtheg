// SPDX-License-Identifier: MIT
import type { GraphLink, LibraryTarget } from "../../types.js";
import { directoryOf, moduleOf } from "./gomod.js";
import {
  releasedBy,
  type StdMember,
  stdTable,
  type StdType,
} from "./stdlib.js";
import type { Desc } from "./model.js";
import {
  type Entity,
  exported,
  externalValue,
  isTypeSymbol,
  staticDesc,
  type StdEntity,
  stdNamedOf,
  type TypeValue,
} from "./resolver-types.js";
import { denote } from "./resolve-denote.js";
import { libraryImport } from "./resolve-library.js";
import { selectName } from "./resolve-select.js";
import { sameType, valueType } from "./resolve-typeof.js";
import type { GoResolver } from "./resolve.js";

/**
 * The `go` directive of the module a file belongs to (a go.mod without one
 * means Go 1.16); undefined outside any module.
 */
export function goDirective(
  r: GoResolver,
  from: string | undefined,
): string | undefined {
  if (from === undefined) return undefined;
  const directory = directoryOf(from);
  if (!r.directives.has(directory)) {
    const module = moduleOf(r.layout, directory);
    r.directives.set(directory, module ? (module.go ?? "1.16") : undefined);
  }
  return r.directives.get(directory);
}

/**
 * The standard-library package a qualifier written in `from` binds, by
 * C-14's rules (`libraryImport`: one import binds it, and it is the
 * standard library), when the table has the package.
 */
export function stdPackage(
  r: GoResolver,
  qualifier: string,
  from: string,
): string | undefined {
  const key = `${from}\u0000${qualifier}`;
  let found = r.stdPackages.get(key);
  if (found === undefined) {
    found = null;
    const info = r.files.get(from);
    try {
      const bound = info ? libraryImport(r, qualifier, info) : undefined;
      if (
        bound?.length === 1 &&
        bound[0]!.origin.ecosystem === "go-std" &&
        stdTable().hasPackage(bound[0]!.path)
      )
        found = bound[0]!.path;
    } catch {
      found = null;
    }
    r.stdPackages.set(key, found);
  }
  return found ?? undefined;
}

/** The standard-library named type `q.Name` written in `from` denotes. */
export function stdTypeNamed(
  r: GoResolver,

  qualifier: string,
  name: string,
  from: string,
): StdType | undefined {
  if (!exported(name)) return undefined;
  const pkg = stdPackage(r, qualifier, from);
  const named = pkg === undefined ? undefined : stdTable().named(pkg, name);
  return named ? { k: "named", pkg: named.pkg, name: named.name } : undefined;
}

/** What `q.Name` (a qualified name written in `from`) is in the table. */
export function stdQualified(
  r: GoResolver,

  desc: Extract<Desc, { k: "sel" }>,
  from: string,
  path?: string,
): StdEntity | undefined {
  if (desc.x.k !== "name" || !exported(desc.n)) return undefined;
  const pkg = stdPackage(r, desc.x.n, from);
  if (pkg === undefined || (path !== undefined && path !== pkg))
    return undefined;
  const object = stdTable().object(pkg, desc.n);
  if (!object) return undefined;
  if (object.k === "type")
    return {
      t: "type",
      type: { k: "named", pkg: object.type.pkg, name: object.type.name },
    };
  return object.k === "func"
    ? { t: "func", results: object.results }
    : { t: "value", type: object.type };
}

export function withStd(
  r: GoResolver,

  entity: Extract<Entity, { e: "external" }>,
  std: StdEntity | undefined,
): Entity {
  return std ? { ...entity, std } : entity;
}

/**
 * The member `name` of a value of a standard-library type: the table's
 * entry, when it is certain (the same on every platform, not ambiguous)
 * and in every Go release the referencing module may be built with.
 */
export function stdMember(
  r: GoResolver,

  type: StdType,
  name: string,
  from: string | undefined,
): StdMember | undefined {
  const named = stdNamedOf(type);
  const member = named?.members.get(name);
  if (!member || member.kind === "uncertain") return undefined;
  return releasedBy(member.since, goDirective(r, from)) ? member : undefined;
}

export function stdSelect(
  r: GoResolver,

  type: StdType,
  name: string,
  from: string,
): StdEntity | undefined {
  const member = stdMember(r, type, name, from);
  if (!member) return undefined;
  return member.kind === "field"
    ? { t: "value", type: member.type ?? { k: "unknown" } }
    : { t: "func", results: member.results ?? [] };
}

/**
 * An embedded standard-library type, for Go's selector rule on a project
 * type: its member `name` (and depth inside it), no such member, or
 * unknown from a depth (an uncertain entry, or one a release the module
 * may be built with lacks). Undefined when the table does not know the
 * type (the caller keeps it unknown).
 */
export function stdEmbedded(
  r: GoResolver,

  type: StdType,
  name: string,
  from: string | undefined,
): { member: StdMember } | { unknownAt?: number } | undefined {
  if (!stdNamedOf(type)) return undefined;
  const entry = stdNamedOf(type)!.members.get(name);
  if (!entry) return {};
  const member = stdMember(r, type, name, from);
  return member ? { member } : { unknownAt: entry.depth };
}

/** The library target of a standard-library member: its declaring owner. */
export function stdTarget(r: GoResolver, member: StdMember): LibraryTarget {
  return {
    ecosystem: "go-std",
    unit: member.ownerPkg,
    symbol: `${member.ownerType}.${member.name}`,
    evidence: "declaring-owner",
  };
}

/**
 * A field or method selected on a value whose type the source proves to be
 * a standard-library type, or a project struct that embeds one where Go's
 * selector rule picks the embedded type's member (C-17): its declaring
 * owner from the table.
 */
export function stdMemberTarget(
  r: GoResolver,
  link: GraphLink,
): LibraryTarget | undefined {
  let desc = (link.data as { expr?: Desc } | undefined)?.expr;
  if (desc?.k === "inst") desc = desc.x;
  if (desc?.k !== "sel" || !exported(desc.n)) return undefined;
  const base = denote(r, staticDesc(desc.x), link.file, 0);
  let type: TypeValue | undefined;
  if (base.e === "value") type = base.type;
  else if (base.e === "external")
    type = base.std?.t === "value" ? externalValue(base) : undefined;
  else if (base.e === "syms" && !base.syms.every(isTypeSymbol))
    type = sameType(
      r,
      base.syms.map((symbol) => valueType(r, symbol, 1)),
    );
  if (type?.kind === "external" && type.std && !type.shadowable) {
    const member = stdMember(r, type.std, desc.n, link.file);
    return member && stdTarget(r, member);
  }
  if (type?.kind === "project") {
    const found = selectName(
      r,
      type.syms,
      desc.n,
      link.file,
      undefined,
      false,
      true,
    );
    return found.kind === "library" ? stdTarget(r, found.member) : undefined;
  }
  return undefined;
}
