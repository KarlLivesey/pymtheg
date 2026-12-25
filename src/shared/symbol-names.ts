// SPDX-License-Identifier: MIT
/** The part of an identity that says a member's type is written in place. */
const INLINE = "[inline].";

/**
 * How a symbol is named to a person: its identity, but for a member of a type
 * written in place, whose identity is made of its position: the nearest owner
 * that has a name, and the member.
 */
export function shownName({
  identity,
  name,
}: {
  identity?: string | undefined;
  name: string;
}): string {
  if (!identity) return name;
  const at = identity.indexOf(INLINE);
  if (at < 0) return identity;
  const owner = (
    identity.slice(0, at).match(/\[[^\]]*\]|"(?:[^"\\]|\\.)*"|[^.[\]"]+/g) ?? []
  ).filter((part) => !part.startsWith("["));
  return `${owner.length ? `${owner.join(".")} › ` : ""}${name} (inline type)`;
}
