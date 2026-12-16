// SPDX-License-Identifier: MIT
import type { GraphLink, GraphSymbol, LibraryTarget } from "../../types.js";
import { directoryOf, moduleOf } from "./gomod.js";
import {
  releasedBy,
  type StdMember,
  type StdNamed,
  type StdObject,
  stdTable,
  type StdType,
} from "./stdlib.js";
import {
  type DependencyPackage,
  dependencyPackage,
} from "./dependency-table.js";
import type { Desc } from "./model.js";
import {
  type Entity,
  exported,
  externalValue,
  isTypeSymbol,
  staticDesc,
  type StdEntity,
  type TypeValue,
} from "./resolver-types.js";
import { denote } from "./resolve-denote.js";
import { libraryImport, libraryTarget } from "./resolve-library.js";
import { embedded, selectName } from "./resolve-select.js";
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

/** The main module directory a file is built in (dependency versions are its). */
const mainDirectory = (r: GoResolver, from: string) =>
  moduleOf(r.layout, directoryOf(from))?.directory;

/**
 * A dependency package's table, as the main module of `from` builds it:
 * its own source at the go.sum-verified version (dependency-table.ts).
 */
export function dependencyTable(
  r: GoResolver,
  path: string,
  from: string | undefined,
): DependencyPackage | undefined {
  const main = from === undefined ? undefined : mainDirectory(r, from);
  if (main === undefined) return undefined;
  const found = dependencyPackage(r.dependencies, main, path);
  return found && !("missing" in found) ? found : undefined;
}

/**
 * The library package a qualifier written in `from` binds, by C-14's rules
 * (`libraryImport`: one import binds it), when its API is known: the
 * standard-library table has it, or the dependency's own source gives it.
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
        bound &&
        typeof bound !== "string" &&
        (bound.origin.ecosystem === "go-std"
          ? stdTable().hasPackage(bound.path)
          : !!dependencyTable(r, bound.path, from))
      )
        found = bound.path;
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
  const named = pkg === undefined ? undefined : namedType(r, pkg, name, from);
  return named ? { k: "named", pkg: named.pkg, name: named.name } : undefined;
}

/** A library named type (standard library or dependency), through aliases. */
export function namedType(
  r: GoResolver,
  pkg: string,
  name: string,
  from: string | undefined,
  hops = 0,
): StdNamed | undefined {
  if (stdTable().hasPackage(pkg)) return stdTable().named(pkg, name);
  const table = dependencyTable(r, pkg, from);
  if (!table) return undefined;
  const direct = table.types.get(name);
  if (direct) return direct;
  const alias = table.aliases.get(name);
  return alias && hops < 8
    ? namedType(r, alias.pkg, alias.name, from, hops + 1)
    : undefined;
}

/** A library package-level object (standard library or dependency). */
function libraryObject(
  r: GoResolver,
  pkg: string,
  name: string,
  from: string,
): StdObject | undefined {
  if (stdTable().hasPackage(pkg)) return stdTable().object(pkg, name);
  const table = dependencyTable(r, pkg, from);
  const found = table?.objects.get(name);
  if (found || !table?.aliases.has(name)) return found;
  const type = namedType(r, pkg, name, from);
  return type && { k: "type", type };
}

/** The library named type whose members a value of `type` has (C-17's `stdNamedOf`). */
function namedOfType(
  r: GoResolver,
  type: StdType,
  from: string | undefined,
): StdNamed | undefined {
  const pointer = type.k === "ptr";
  const inner = pointer ? type.e : type;
  if (inner.k !== "named") return undefined;
  const named = namedType(r, inner.pkg, inner.name, from);
  // A pointer to an interface has no methods.
  return named && !(pointer && named.shape === "i") ? named : undefined;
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
  const object = libraryObject(r, pkg, desc.n, from);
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
  const named = namedOfType(r, type, from);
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
 * An embedded library type, for Go's selector rule on a project type: its
 * member `name` (and depth inside it), no such member, or unknown from a
 * depth (an uncertain entry, or one a release the module may be built with
 * lacks). Only the standard-library table is complete: a name a dependency
 * table lacks may be promoted or declared in a file it does not read, so it
 * is unknown from the embedded type's own depth. Undefined when no table
 * knows the type (the caller keeps it unknown).
 */
export function stdEmbedded(
  r: GoResolver,

  type: StdType,
  name: string,
  from: string | undefined,
): { member: StdMember } | { unknownAt?: number } | undefined {
  const named = namedOfType(r, type, from);
  if (!named) return undefined;
  const entry = named.members.get(name);
  if (!entry) return stdTable().hasPackage(named.pkg) ? {} : { unknownAt: 0 };
  const member = stdMember(r, type, name, from);
  return member ? { member } : { unknownAt: entry.depth };
}

/** Interface embedding merges method sets at one depth. Only a complete
 * set of standard interfaces with one declaring owner proves a target. */
export function stdInterfaceMethod(
  r: GoResolver,
  iface: GraphSymbol,
  name: string,
  from: string | undefined,
): StdMember | undefined {
  let found: StdMember | undefined;
  for (const { value } of embedded(r, iface)) {
    if (
      value.kind !== "external" ||
      value.shadowable ||
      value.std?.k !== "named"
    )
      return undefined;
    const type = stdTable().named(value.std.pkg, value.std.name);
    if (type?.shape !== "i" || !releasedBy(type.since, goDirective(r, from)))
      return undefined;
    if (!type.members.has(name)) continue;
    const member = stdMember(r, value.std, name, from);
    if (
      !member ||
      (found &&
        (found.ownerPkg !== member.ownerPkg ||
          found.ownerType !== member.ownerType))
    )
      return undefined;
    found = member;
  }
  return found;
}

/**
 * The library target of a library member: its declaring owner, in the
 * standard library or (with its version) in a dependency package.
 */
export function stdTarget(
  r: GoResolver,
  member: StdMember,
  from: string,
): LibraryTarget | undefined {
  const symbol = `${member.ownerType}.${member.name}`;
  if (stdTable().hasPackage(member.ownerPkg) || member.ownerPkg === "builtin")
    return {
      ecosystem: "go-std",
      unit: member.ownerPkg,
      symbol,
      evidence: "declaring-owner",
    };
  const table = dependencyTable(r, member.ownerPkg, from);
  return (
    table &&
    libraryTarget(r, table.origin, member.ownerPkg, symbol, "declaring-owner")
  );
}

/**
 * A field or method selected on a value whose type the source proves to be
 * a standard-library type, or a project type that embeds one where Go's
 * selector rule picks the embedded type's member (C-17): its declaring
 * owner from the table.
 */
export function stdMemberTarget(
  r: GoResolver,
  link: GraphLink,
): LibraryTarget | undefined {
  const written = (link.data as { expr?: Desc } | undefined)?.expr;
  const desc = written?.k === "inst" ? written.x : written;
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
  let member: StdMember | undefined;
  if (type?.kind === "external" && type.std && !type.shadowable)
    member = stdMember(r, type.std, desc.n, link.file);
  else if (type?.kind === "project")
    member = embeddedMember(r, type.syms, desc.n, link.file);
  if (written?.k === "inst" && member?.kind === "field") return undefined;
  return member && stdTarget(r, member, link.file);
}

export function embeddedMember(
  r: GoResolver,
  types: GraphSymbol[],
  name: string,
  from: string,
): StdMember | undefined {
  const found = selectName(r, types, name, from, undefined, false, true);
  return found.kind === "library" ? found.member : undefined;
}
