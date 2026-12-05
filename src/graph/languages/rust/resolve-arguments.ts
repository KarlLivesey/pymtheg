// SPDX-License-Identifier: MIT
/** Argument keys and generic compatibility for method candidates. */
import { data, identifiers, str, withoutLifetimes } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import type { RustResolver } from "./resolve-state.js";
import type { ArgumentKey, Place } from "./resolve-types.js";

export function standardArgumentKey(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
): ArgumentKey | null {
  const absolute = raw.startsWith("::"),
    path = raw.replace(/^::/, "");
  if (!/^(std|core)::/.test(path)) return null;
  const head = path.split("::")[0]!;
  if (
    loc.crate.deps.has(head) ||
    st.opaqueStandardRoots.get(loc.crate.root)?.has(head)
  )
    return null;
  const shadow = !absolute && find(st, head, loc, scope, "type");
  if (shadow && (!shadow.complete || shadow.symbols.length)) return null;
  if (path === "std::string::String")
    return { key: "standard:String", alias: false };
  const primitive = path.match(
    /^(?:std|core)::primitive::([ui](?:8|16|32|64|128|size)|f(?:32|64)|bool|char|str)$/,
  )?.[1];
  if (primitive) return { key: `primitive:${primitive}`, alias: false };
  // An identical qualified standard binding is the same type argument even
  // when its declaration is uncaptured. Different paths may be reexports.
  return { key: `standard-path:${path}`, alias: true };
}

export function importedArgumentKey(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  callerBindings: Set<string>,
): ArgumentKey | null {
  const [head, ...tail] = raw.split("::");
  let local = scope;
  while (true) {
    const imports =
      st.importsByScope.get(`${loc.file}|${local}`)?.explicit.get(head!) ?? [];
    if (imports.length) {
      if (imports.length !== 1) return null;
      const item = imports[0]!,
        path = [item.targetName, ...tail].join("::");
      if (callerBindings.has(path.replace(/^::/, "").split("::")[0]!))
        return null;
      return (
        standardArgumentKey(st, path, loc, str(data(item).scope)) ?? {
          key: `import:${loc.crate.root}|${loc.scope}|${loc.local}|${item.id}|${tail.join("::")}`,
          alias: true,
        }
      );
    }
    if (local === loc.local || !local) break;
    local = local.includes("::") ? local.slice(0, local.lastIndexOf("::")) : "";
  }
  return null;
}

export function argumentKey(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  callerBindings: Set<string>,
): ArgumentKey | null {
  raw = raw.trim().replace(/\s*::\s*/g, "::");
  if (/^(true|false)$/.test(raw))
    return { key: `literal:${raw}`, alias: false };
  if (/^-?\d[\d_]*$/.test(raw))
    return { key: `integer:${BigInt(raw.replace(/_/g, ""))}`, alias: false };
  if (/^'[^'\\]'$/u.test(raw)) return { key: `char:${raw}`, alias: false };
  if (raw === "()") return { key: "primitive:unit", alias: false };
  if (
    !/^(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*$/u.test(
      raw,
    )
  )
    return null;
  if (!raw.startsWith("::") && callerBindings.has(raw.split("::")[0]!))
    return null;
  const type = find(st, raw, loc, scope, "type");
  if (type.symbols.length > 1) return null;
  if (!type.symbols.length) {
    const binding =
      standardArgumentKey(st, raw, loc, scope) ??
      importedArgumentKey(st, raw, loc, scope, callerBindings);
    if (binding) return binding;
  }
  if (!type.complete) return null;
  const symbol = type.symbols[0];
  if (symbol) {
    if (ownerPlace(st, symbol.file, str(data(symbol).scope)).length !== 1)
      return null;
    if (!["struct", "enum", "type"].includes(symbol.kind)) return null;
    // Distinct aliases can denote the same underlying type. Equal bindings
    // prove equality without expanding an alias; different aliases do not.
    return { key: `symbol:${symbol.id}`, alias: symbol.kind === "type" };
  }
  const value = find(st, raw, loc, scope, "value");
  if (!value.complete) return null;
  if (value.symbols.length)
    return value.symbols.length === 1 &&
      value.symbols[0]!.kind === "const" &&
      ownerPlace(st, value.symbols[0]!.file, str(data(value.symbols[0]!).scope))
        .length === 1
      ? { key: `const:${value.symbols[0]!.id}`, alias: true }
      : null;
  if (/^(?:[ui](?:8|16|32|64|128|size)|f(?:32|64)|bool|char|str)$/.test(raw))
    return { key: `primitive:${raw}`, alias: false };
  if (
    raw === "String" &&
    !loc.crate.deps.has("std") &&
    !st.opaqueStandardRoots.get(loc.crate.root)?.has("std")
  )
    return { key: "standard:String", alias: false };
  return null;
}

export function splitArguments(
  st: RustResolver,
  args: string,
): string[] | null {
  const result: string[] = [];
  const stack: string[] = [];
  let start = 1,
    quote = "",
    escaped = false;
  for (let i = 1; i < args.length - 1; i++) {
    const c = args[i]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if ("<([{".includes(c)) stack.push(c);
    else if (">)]}".includes(c)) {
      const expected: Record<string, string> = {
        ">": "<",
        ")": "(",
        "]": "[",
        "}": "{",
      };
      if (stack.pop() !== expected[c]) return null;
    } else if (c === "," && !stack.length) {
      result.push(args.slice(start, i));
      start = i + 1;
    }
  }
  if (quote || stack.length) return null;
  result.push(args.slice(start, -1));
  return result;
}

export function compatibility(
  st: RustResolver,
  receiver: string,
  impl: string,
  generics: string[],
  receiverPlace: Place,
  receiverScope: string,
  declarationPlace: Place,
  declarationScope: string,
  callerGenerics: string,
  receiverSyntax: string,
  declarationSyntax: string,
): "yes" | "no" | "unknown" {
  const rawImpl = impl;
  receiver = withoutLifetimes(receiver);
  impl = withoutLifetimes(impl);
  generics = generics.filter((g) => !g.startsWith("'"));
  const receiverArgs = receiver.includes("<")
    ? receiver.slice(receiver.indexOf("<"))
    : "";
  const implArgs = impl.includes("<") ? impl.slice(impl.indexOf("<")) : "";
  if (generics.some((g) => identifiers(rawImpl).includes(g))) return "unknown";
  if (!receiverArgs && !implArgs) return "yes";
  if (!receiverArgs || !implArgs) return "unknown";
  const callerBindings = new Set(callerGenerics.split(",").filter(Boolean));
  const tokens =
    receiverArgs.match(/[_\p{ID_Start}][_\p{ID_Continue}]*/gu) ?? [];
  if (
    receiverSyntax &&
    declarationSyntax &&
    receiverSyntax === declarationSyntax &&
    receiverPlace.crate.root === declarationPlace.crate.root &&
    receiverPlace.file === declarationPlace.file &&
    receiverPlace.scope === declarationPlace.scope &&
    receiverScope === declarationScope &&
    !tokens.some((t) => callerBindings.has(t)) &&
    !receiverArgs.includes("!")
  )
    return "yes";
  const left = splitArguments(st, receiverArgs),
    right = splitArguments(st, implArgs);
  if (!left || !right || left.length !== right.length) return "unknown";
  let equal = true;
  for (let i = 0; i < left.length; i++) {
    const l = argumentKey(
        st,
        left[i]!,
        receiverPlace,
        receiverScope,
        callerBindings,
      ),
      r = argumentKey(
        st,
        right[i]!,
        declarationPlace,
        declarationScope,
        new Set(),
      );
    if (!l || !r) {
      equal = false;
      continue;
    }
    if (l.key !== r.key) {
      if (!l.alias && !r.alias) return "no";
      equal = false;
    }
  }
  return equal ? "yes" : "unknown";
}
