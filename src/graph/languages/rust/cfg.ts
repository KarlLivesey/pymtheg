// SPDX-License-Identifier: MIT
/** Bounded propositional implication of captured cfg syntax, never feature evaluation.
 * Unknown atoms remain distinct; quoted contents are preserved. */
type Clause = Map<string, boolean>;
function split(s: string): string[] {
  const out: string[] = [];
  let depth = 0,
    quote = "",
    start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && !depth) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  if (s.slice(start).trim()) out.push(s.slice(start));
  return out;
}
function and(a: Clause[], b: Clause[]): Clause[] {
  const out: Clause[] = [];
  for (const x of a)
    for (const y of b) {
      if ([...y].some(([k, v]) => x.has(k) && x.get(k) !== v)) continue;
      out.push(new Map([...x, ...y]));
      if (out.length > 128) throw new Error("cfg complexity");
    }
  return out;
}
function dnf(s: string, negate = false): Clause[] {
  const m = /^(all|any|not)\((.*)\)$/s.exec(s.trim());
  if (!m || s.includes("?") || /r#+"/.test(s)) return [new Map([[s, !negate]])];
  const args = split(m[2]!);
  if (m[1] === "not")
    return args.length === 1
      ? dnf(args[0]!, !negate)
      : [new Map([[s, !negate]])];
  const conjunction = (m[1] === "all") !== negate;
  return args.reduce<Clause[]>(
    (acc, arg) =>
      conjunction ? and(acc, dnf(arg, negate)) : [...acc, ...dnf(arg, negate)],
    conjunction ? [new Map<string, boolean>()] : [],
  );
}
/**
 * The condition of a manifest's `[target.'cfg(…)'.…]`, written as source
 * conditions and rustc's flags are: no blanks outside quotes. Undefined for
 * a target's name.
 */
export const manifestCondition = (target: string): string | undefined => {
  const condition = /^cfg\((.*)\)$/s.exec(target.trim())?.[1];
  return condition === undefined ? undefined : withoutBlanks(condition);
};
const withoutBlanks = (condition: string) =>
  condition.replace(/\s+(?=(?:[^"]*"[^"]*")*[^"]*$)/g, "");
/** What every `cfg(…)` and `cfg_attr(…)` in a text asks, in a macro's too. */
export function writtenConditions(text: string): string[] {
  const found = new Set<string>();
  for (const { 0: head, 1: attribute, index } of text.matchAll(
    /\bcfg(_attr)?\s*\(/g,
  )) {
    const start = index + head.length;
    let depth = 1;
    let quoted = false;
    let end = start;
    for (; end < text.length && depth; end++) {
      const c = text[end];
      if (c === '"') quoted = !quoted;
      else if (!quoted) depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    }
    const inner = text.slice(start, end - 1);
    const asked = withoutBlanks((attribute ? split(inner)[0] : inner) ?? "");
    if (asked) found.add(asked);
  }
  return [...found];
}
/** More ways to turn code on than are looked at one by one. */
const ALTERNATIVES = 16;
/**
 * The ways to meet all of these conditions: which parts must hold in each,
 * and which must not. A way that asks for more than another is left out.
 * Undefined when there are too many.
 */
export function alternatives(
  conditions: readonly string[],
): ReadonlyMap<string, boolean>[] | undefined {
  try {
    const ways = conditions.reduce<Clause[]>(
      (all, condition) => and(all, dnf(condition)),
      [new Map<string, boolean>()],
    );
    const least = ways.filter(
      (way, at) =>
        !ways.some(
          (other, i) =>
            i !== at &&
            [...other].every(([part, value]) => way.get(part) === value) &&
            (other.size < way.size || i < at),
        ),
    );
    return least.length > ALTERNATIVES ? undefined : least;
  } catch {
    return undefined;
  }
}
/** The features a condition asks to be on, wherever it asks for one. */
export function wantedFeatures(condition: string, wanted = true): string[] {
  const text = condition.trim();
  const m = /^(all|any|not)\((.*)\)$/s.exec(text);
  if (m)
    return split(m[2]!).flatMap((part) =>
      wantedFeatures(part, m[1] === "not" ? !wanted : wanted),
    );
  const feature = /^feature="([^"\\]+)"$/.exec(text)?.[1];
  return wanted && feature !== undefined ? [feature] : [];
}
/**
 * Whether these flags (as `rustc --print cfg` writes them) meet a condition;
 * undefined when that depends on a part that was not read.
 */
export function holds(
  condition: string,
  flags: ReadonlySet<string>,
  /** Flags the build may or may not have. */
  unknown: (flag: string) => boolean = () => false,
): boolean | undefined {
  const m = /^(all|any|not)\((.*)\)$/s.exec(condition.trim());
  if (!m) {
    const flag = condition.trim();
    if (flag === "true" || flag === "false") return flag === "true";
    if (flag.includes("?") || flag.includes("\\") || /=r#*"/.test(flag))
      return undefined;
    return unknown(flag) ? undefined : flags.has(flag);
  }
  const answers = split(m[2]!).map((part) => holds(part, flags, unknown));
  if (m[1] === "not")
    return answers.length !== 1 || answers[0] === undefined
      ? undefined
      : !answers[0];
  const decides = m[1] === "any";
  if (answers.includes(decides)) return decides;
  return answers.includes(undefined) ? undefined : !decides;
}
/** Whether a build, with `test` on or off, meets all of these conditions. */
export function valueOf(
  conditions: readonly string[],
  flags: ReadonlySet<string>,
  test: boolean,
  unknown: (flag: string) => boolean,
): boolean | undefined {
  const build = new Set(flags);
  if (test) build.add("test");
  else build.delete("test");
  const answers = conditions.map((each) => holds(each, build, unknown));
  if (answers.includes(false)) return false;
  return answers.includes(undefined) ? undefined : true;
}
export function implies(caller: readonly string[], condition: string): boolean {
  if (condition.includes("?")) return false;
  // A conjunction implies each of its own conjuncts, regardless of the
  // expansion cost of unrelated predicates. Try individual conjuncts before
  // expanding the whole caller into DNF.
  if (caller.includes(condition)) return true;
  for (const conjunct of caller) {
    try {
      const left = dnf(conjunct),
        right = dnf(condition);
      if (
        left.length &&
        left.every((x) =>
          right.some((y) => [...y].every(([k, v]) => x.get(k) === v)),
        )
      )
        return true;
    } catch {
      /* An unexpanded conjunct cannot prove anything by itself. */
    }
  }
  try {
    const left = caller.reduce((acc, s) => and(acc, dnf(s)), [
      new Map(),
    ] as Clause[]);
    const right = dnf(condition);
    return (
      left.length > 0 &&
      left.every((x) =>
        right.some((y) => [...y].every(([k, v]) => x.get(k) === v)),
      )
    );
  } catch {
    return false;
  }
}
export function possible(conditions: readonly string[]): boolean {
  try {
    return (
      conditions.reduce((acc, s) => and(acc, dnf(s)), [new Map()] as Clause[])
        .length > 0
    );
  } catch {
    return true;
  }
}
