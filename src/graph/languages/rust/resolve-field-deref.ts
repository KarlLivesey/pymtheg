// SPDX-License-Identifier: MIT
/** A field reached through a checkout type's `Deref` impl. */
import type { GraphSymbol } from "../../types.js";
import { splitArguments } from "./resolve-arguments.js";
import { compact, data, str, withoutLifetimes } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import type { RustResolver } from "./resolve-state.js";
import type { Typed, Typing } from "./resolve-types.js";
import { coreReceiver } from "./resolve-core-receiver.js";
import { splitReference } from "./resolve-typing-steps.js";
import { rustStdTable } from "./std-table.js";

/**
 * The deref target of a checkout struct, typed for a field lookup: rustc
 * looks a field up on the receiver's type, then on each `Deref` target in
 * turn, skipping a field the site cannot access. A `Deref` impl of a checkout
 * type lives in its crate (orphan rule), and one written impl that is
 * unconditional and covers every instance of the type is the only one
 * (another would overlap it, E0119), as is its written `Target` (E0201).
 * The target is typed when it names no impl parameter (read where the impl
 * is written) or is exactly one parameter (the owner's argument, read where
 * the owner is written); anything else is a gap.
 */
export function derefTarget(
  st: RustResolver,
  owner: Typed,
  s: GraphSymbol,
): Typing {
  const impls = st.symbols.filter(
    (impl) =>
      impl.kind === "impl" &&
      !!data(impl).trait &&
      /(?:^|::)Deref$/.test(withoutLifetimes(str(data(impl).trait))) &&
      st.implSelfTypes.get(impl.id)?.ids.has(s.id),
  );
  const impl = impls[0];
  if (impls.length !== 1 || !impl) return { gap: "field-deref" };
  const self = st.implSelfTypes.get(impl.id)!;
  const places = ownerPlace(st, impl.file, str(data(impl).scope));
  const place = places[0];
  const scope = str(data(impl).scope);
  const generics = ((data(impl).generics ?? []) as string[]).filter(
    (g) => !g.startsWith("'"),
  );
  const ownerGenerics = ((data(s).typeGenerics ?? []) as string[]).filter(
    (g) => !g.startsWith("'"),
  );
  if (
    self.uncertain ||
    self.ids.size !== 1 ||
    places.length !== 1 ||
    !place ||
    ((data(impl).conditions ?? []) as string[]).length ||
    itemPresence(st, impl).length ||
    st.failedFiles.has(impl.file) ||
    // Every instance: the impl's own parameters in the owner's order, or a
    // type with none.
    !(
      data(impl).universal === true ||
      (!generics.length && !ownerGenerics.length)
    ) ||
    !stdDeref(st, str(data(impl).trait), place, scope)
  )
    return { gap: "field-deref" };
  // The impl's associated type, written inside it.
  const targets = st.symbols.filter(
    (m) =>
      m.kind === "type" &&
      m.name === "Target" &&
      m.file === impl.file &&
      m.range.start > impl.range.start &&
      m.range.end <= impl.range.end,
  );
  const target = targets[0];
  if (
    targets.length !== 1 ||
    !target ||
    ((data(target).conditions ?? []) as string[]).length
  )
    return { gap: "field-deref" };
  const text = withoutLifetimes(str(data(target).aliasType)).trim();
  if (!text) return { gap: "field-deref" };
  const words = text.match(/[_\p{ID_Start}][_\p{ID_Continue}]*/gu) ?? [];
  const borrow = owner.borrow;
  if (!words.some((w) => generics.includes(w)))
    return {
      text,
      loc: place,
      scope,
      generics: "",
      borrow,
      mutable: owner.mutable,
      syntax: "",
    };
  const index = generics.indexOf(text);
  const ownerText = withoutLifetimes(owner.text);
  const args = ownerText.includes("<")
    ? splitArguments(st, ownerText.slice(ownerText.indexOf("<")))
    : null;
  const arg = index >= 0 ? args?.[index] : undefined;
  if (!arg || args!.length !== generics.length) return { gap: "field-deref" };
  return { ...owner, text: arg.trim(), borrow, syntax: "" };
}

/** The impl's trait is the standard `Deref`, by its path or an import. */
function stdDeref(
  st: RustResolver,
  trait: string,
  loc: Parameters<typeof find>[2],
  scope: string,
): boolean {
  const previous = st.libraryLookup;
  st.libraryLookup = true;
  try {
    const found = find(st, withoutLifetimes(trait), loc, scope, "type");
    const library = found.library;
    return (
      found.complete &&
      !found.symbols.length &&
      !found.failedFiles?.length &&
      library?.unit.ecosystem === "rust-std" &&
      /(?:^|::)ops(?:::deref)?::Deref$/.test(library.parts.join("::"))
    );
  } finally {
    st.libraryLookup = previous;
  }
}

/**
 * The same for a std owner (`Arc<X>`, `Box<X>`): when the std table shows the
 * struct has no field of the name other crates can access, the field is
 * looked up on its `Deref` target. Only a target that is one of the type's
 * own parameters is typed, as the owner's written argument (read where the
 * owner is written).
 */
export function stdDerefTarget(
  st: RustResolver,
  owner: Typed,
  name: string,
): Typing {
  // The written type itself, not an alias, so its arguments are the
  // type's parameters in order.
  const receiver = coreReceiver(st, owner, false);
  if (!receiver) return { gap: "field-owner" };
  const table = rustStdTable();
  const fields = table.structFields.get(receiver.key);
  if (
    !fields ||
    table.uncertain.has(`G|${receiver.key}`) ||
    fields.fields.some((f) => f.split(":")[0]!.trim() === name)
  )
    return { gap: "field-owner" };
  const derefs = (table.impls.get(receiver.key) ?? []).filter(
    (i) => i.trait.replace(/<.*$/, "") === stdDerefPath,
  );
  const impl = derefs[0];
  const target = impl?.bindings
    .split("; ")
    .find((b) => b.startsWith("Target="))
    ?.slice("Target=".length)
    .trim();
  const index = target ? (impl?.universal ?? []).indexOf(target) : -1;
  if (
    derefs.length !== 1 ||
    !impl?.universal ||
    index < 0 ||
    table.uncertain.has(`I|${receiver.key}|${stdDerefPath}`)
  )
    return { gap: "field-owner" };
  const ref = splitReference(st, owner.text);
  const written = ref ? withoutLifetimes(compact(ref.text)) : "";
  const args = written.includes("<")
    ? splitArguments(st, written.slice(written.indexOf("<")))
    : null;
  const arg = args?.[index];
  if (!arg) return { gap: "field-owner" };
  return { ...owner, text: arg.trim(), syntax: "" };
}

const stdDerefPath = "core::ops::deref::Deref";
