// SPDX-License-Identifier: MIT
// Why a Go call that found no target has none: every such call gets a reason.
import type { GraphLink } from "../../types.js";
import type { OpenReason } from "./decision.js";
import type { Desc } from "./model.js";
import { denote, select } from "./resolve-denote.js";
import { libraryImport, receiverType } from "./resolve-library.js";
import { embedsExternal } from "./resolve-reach.js";
import { lossy } from "./resolve-scope.js";
import { selectName } from "./resolve-select.js";
import { isTypeSymbol, staticDesc } from "./resolver-types.js";
import type { GoResolver } from "./resolve.js";
import type { ToolchainFact } from "./toolchain-facts.js";

export type UnresolvedReason =
  /** The callee is a parameter, result or receiver: its value comes from the caller. */
  | "local"
  /**
   * The callee is a value of a func type (a variable, an element, a call's
   * result): which function it holds is not proven.
   */
  | "function-value"
  /**
   * A conversion to a type parameter, or a member of a value whose type is one
   * (a generic result whose type argument is not worked out included).
   */
  | "type-parameter"
  /** The type of the value the member is selected on is not known. */
  | "receiver-type-unknown"
  /** A member of something declared outside the checkout: its owner is not proven. */
  | "library-member-unproven"
  /** The import that the qualifier names is itself unresolved. */
  | "import-unresolved"
  /** Another build of the package declares the name of this builtin. */
  | "several-possible-targets"
  /** The package has files that could not be read; one may declare the name. */
  | "declarations-may-be-unseen"
  /** No declaration of the name was read where Go looks for it. */
  | "declaration-not-found";

/** Those with a place of their own in the link's data, shared with other links. */
export const isOpenReason = (
  reason: UnresolvedReason,
): reason is UnresolvedReason & OpenReason =>
  reason === "receiver-type-unknown" ||
  reason === "several-possible-targets" ||
  reason === "declarations-may-be-unseen";

export function unresolvedReason(
  r: GoResolver,
  link: GraphLink,
): UnresolvedReason {
  const data = (link.data ?? {}) as {
    expr?: Desc;
    builtinName?: boolean;
    localParameter?: unknown;
    tc?: ToolchainFact;
  };
  if (data.localParameter) return "local";
  // go/types' own category for the callee, where it checked the file.
  const checked = data.tc;
  if (checked?.c === "funcvalue" || checked?.c === "dynamic")
    return "function-value";
  if (checked?.l || checked?.ext) return "library-member-unproven";
  if (data.builtinName) return "several-possible-targets";
  return data.expr
    ? reasonOf(r, data.expr, link.file)
    : "declaration-not-found";
}

function reasonOf(r: GoResolver, desc: Desc, from: string): UnresolvedReason {
  switch (desc.k) {
    case "localtype":
      return "type-parameter";
    case "name": {
      const entity = denote(r, desc, from, 0);
      // A dot-imported package outside the checkout may declare it.
      if (entity.e === "external") return "library-member-unproven";
      return notFound(r, from);
    }
    case "inst":
      // An element that is called, whatever holds it, unless what is in the
      // brackets may be a type: then an instantiation of what `x` names.
      return desc.arg &&
        !namesValue(r, desc.arg, from) &&
        !namesValue(r, desc.x, from)
        ? reasonOf(r, desc.x, from)
        : "function-value";
    case "sel":
      return memberReason(r, desc.x, desc.n, from);
    case "unknown": {
      const written = desc.m?.length === 1 ? desc.m[0]! : undefined;
      // Behind parentheses or `*`: a conversion to what is written there.
      return written && desc.p !== undefined
        ? reasonOf(r, written, from)
        : "function-value";
    }
    default:
      return "function-value";
  }
}

/** Whether a name or member is known to be a value: not a type or function. */
function namesValue(r: GoResolver, desc: Desc, from: string): boolean {
  // Only a package has types as members: what a value has is a value.
  if (desc.k === "sel") {
    const base = denote(r, desc.x, from, 0);
    if (base.e === "syms" && !base.syms.some(isTypeSymbol)) return true;
  }
  const found =
    desc.k === "sel"
      ? select(r, desc, from, 0, true)
      : denote(r, desc, from, 0);
  if (found.e === "external") return found.std?.t === "value";
  return (
    found.e === "syms" &&
    found.syms.length > 0 &&
    !found.syms.some(
      (symbol) =>
        isTypeSymbol(symbol) ||
        symbol.kind === "function" ||
        symbol.kind === "method",
    )
  );
}

/** Why no member `name` was found on `base`. */
function memberReason(
  r: GoResolver,
  base: Desc,
  name: string,
  from: string,
): UnresolvedReason {
  const entity = denote(r, staticDesc(base), from, 0);
  if (entity.e === "pkg") {
    if (entity.pkgs.length) return "declaration-not-found";
    const info = r.files.get(from);
    return info && base.k === "name" && libraryImport(r, base.n, info)
      ? "library-member-unproven"
      : "import-unresolved";
  }
  const type = receiverType(r, entity);
  switch (type?.kind) {
    case "external":
      return "library-member-unproven";
    case "tparam":
      return "type-parameter";
    case "project":
      // Known, and without the member; or one it embeds may have it.
      return selectName(r, type.syms, name, from).kind === "none"
        ? "declaration-not-found"
        : type.syms.some((symbol) => embedsExternal(r, symbol))
          ? "library-member-unproven"
          : "receiver-type-unknown";
    default:
      return "receiver-type-unknown";
  }
}

const notFound = (r: GoResolver, from: string): UnresolvedReason =>
  lossy(r, r.files.get(from)?.pkg)
    ? "declarations-may-be-unseen"
    : "declaration-not-found";
