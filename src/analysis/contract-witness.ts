// SPDX-License-Identifier: MIT
import { memberType, type ProjectIR, type Type } from "../semantic/core.js";
import { inIntegerRange } from "../semantic/core-types.js";
import { nodeKey, type Callable, type Expr } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import { tryFlow } from "../behaviour/trial.js";
import type { ProgramCache } from "../behaviour/flow-program.js";
import { initialFacts, type Fact, type Facts } from "./facts.js";
import { witnessInputs } from "./witness-inputs.js";
import { mapPairs } from "./witness-samples.js";

/** Try small boundary lengths without allocating arbitrary source sizes.
 * Start at a required minimum even when several inputs need one. */
function addLengthSamples<T>(
  samples: T[],
  length: Fact | undefined,
  shortest: bigint,
  sample: (size: number) => T,
): void {
  if (length?.kind !== "integer") return;
  for (const n of new Set([length.min, length.max])) {
    if (n === null || n < shortest || n > 64n || length.excluded?.includes(n))
      continue;
    const value = sample(Number(n));
    if (n === length.min) samples.unshift(value);
    else samples.push(value);
  }
}

/** Bounded source executions can confirm a violation, never establish universal safety. */
export function contractWitnessSearch(
  ir: ProjectIR,
  invalidSource: ReadonlySet<string>,
) {
  const programCache: ProgramCache = { ir, invalidSource };
  const cache = new Map<
    string,
    {
      inputs: Record<string, unknown>;
      trial: ReturnType<typeof tryFlow>;
      error?: { code: string; span: Span; condition?: Span };
    }
  >();
  const same = (a: Span | undefined, b: Span) =>
    a?.file === b.file && a.start === b.start && a.end === b.end;
  return (
    owner: Callable,
    env: Facts,
    call: Span,
    condition: Expr,
    mode:
      | "precondition"
      | "postcondition"
      | "arithmetic"
      | "index"
      | "range" = "precondition",
  ) => {
    if (owner.kind !== "flow") return null;
    let remainingSteps = 64000;
    const priorities = witnessInputs(ir, owner, call, condition, mode);
    const roles = priorities.roles;
    const entry = initialFacts(owner, ir);
    const pairedMaps = new Map<string, Iterable<unknown>>();
    function values(
      type: Type | undefined,
      name: string,
      depth = 0,
      collection?: { name: string; part: "key" | "value" },
    ): unknown[] {
      if (!type || depth > 3) return [];
      // A field's range belongs to the binding of its root parameter.
      const root = name.split(".", 1)[0]!;
      const source =
        env.get(root)?.bindingId === entry.get(root)?.bindingId ? env : entry;
      const range = source.get(name);
      if (type.kind === "primitive") {
        if (type.name === "Unit") return [null];
        if (type.name === "String") {
          const samples = [
            ...new Set([
              "",
              ...priorities.strings(collection?.name ?? name, collection?.part),
            ]),
          ].slice(0, 8);
          addLengthSamples(samples, source.get(`${name}.length`), 1n, (n) =>
            "a".repeat(n),
          );
          return [...new Set(samples)];
        }
        if (type.name === "Bool")
          return range?.kind === "boolean" && range.value !== null
            ? [range.value]
            : [false, true];
        if (type.name === "Int" || type.name === "Nat") {
          const r = range?.kind === "integer" ? range : null;
          return [
            ...new Set(
              [
                // Records use one example. Keep zero when the field allows it.
                depth ? 0n : null,
                r?.min,
                r?.max,
                ...priorities.numbers(
                  collection?.name ?? name,
                  collection?.part,
                ),
                0n,
                1n,
                -1n,
                2n,
                -2n,
                3n,
                -3n,
                5n,
                -5n,
                // Collection elements have no named range fact. Include a
                // third distinct value when a set or map needs three keys.
                ...(type.range
                  ? [type.range.min, type.range.max, type.range.min + 1n]
                  : []),
              ].filter(
                (n): n is bigint =>
                  n !== undefined &&
                  n !== null &&
                  (type.name !== "Nat" || n >= 0n) &&
                  inIntegerRange(n, type.range) &&
                  (r?.min == null || n >= r.min) &&
                  (r?.max == null || n <= r.max) &&
                  !r?.excluded?.includes(n),
              ),
            ),
          ]
            .slice(0, 12)
            .map(String);
        }
      }
      // Membership and lookup literals belong to the collection. Its range
      // facts do not describe the elements, keys or values.
      if (type.kind === "set" || type.kind === "map") {
        const samples = (t: Type, part: "key" | "value") =>
          values(t, "", depth + 1, {
            name: collection?.name ?? name,
            part,
          }).slice(0, 3);
        const keyType = type.kind === "set" ? type.element : type.key;
        const keys = samples(keyType, "key");
        const size = source.get(`${name}.size`);
        const min = size?.kind === "integer" ? (size.min ?? 0n) : 0n;
        // With no string literals the only sample is the empty string.
        if (
          keyType.kind === "primitive" &&
          keyType.name === "String" &&
          keys.length < min &&
          min <= 3n
        )
          for (const key of ["a", "aa"])
            if (keys.length < min && !keys.includes(key)) keys.push(key);
        // Try the required minimum first, including for a record field
        // which uses just one sample. Rotate so every sampled key gets a turn.
        const width = min > 1n && min <= keys.length ? Number(min) : 1;
        const cycle = width === 1 ? keys : keys.concat(keys);
        const groups =
          width === keys.length
            ? [keys]
            : keys.map((_, i) => cycle.slice(i, i + width));
        const items = type.kind === "map" ? samples(type.value, "value") : [];
        const lookups = priorities.lookupKeys.get(name);
        if (lookups?.size === 2 && variableInputs.has(name))
          pairedMaps.set(name, mapPairs(lookups, items, size));
        const examples =
          type.kind === "set"
            ? groups
            : groups.flatMap((group) =>
                items.map((item) => group.map((key) => [key, item])),
              );
        return min > 0n ? [...examples, []] : [[], ...examples];
      }
      if (type.kind === "list") {
        const items = values(type.element, "", depth + 1).slice(0, 3);
        const length = source.get(`${name}.count`);
        const samples = items.map((v) => [v]);
        // A record uses only the first sample for each field.
        if (length?.kind === "integer" && length.min === 1n) samples.push([]);
        else samples.unshift([]);
        if (items.length)
          addLengthSamples(samples, length, 2n, (size) =>
            Array.from({ length: size }, () => items[0]),
          );
        return samples;
      }
      if (type.kind === "nominal") {
        const d = ir.symbols.get(type.id);
        if (d?.kind !== "type") return [];
        if (d.fields) {
          const record: Record<string, unknown> = {};
          for (const f of d.fields) {
            const v = values(
              memberType(ir, type, f.type),
              name ? `${name}.${f.name}` : "",
              depth + 1,
            );
            if (!v.length) return [];
            record[f.name] = v[0];
          }
          return [record];
        }
        return d.variants
          .filter((v) => !v.payload)
          .map((v) => v.name)
          .slice(0, 4);
      }
      return [];
    }
    const variableInputs = new Set(
      [...owner.params]
        .filter((p) => roles.has(p.name))
        .sort(
          (a, b) =>
            Number(priorities.targets.has(b.name)) -
              Number(priorities.targets.has(a.name)) ||
            ((roles.get(a.name) ?? "") < (roles.get(b.name) ?? "")
              ? -1
              : (roles.get(a.name) ?? "") > (roles.get(b.name) ?? "")
                ? 1
                : 0),
        )
        .slice(0, 8)
        .map((p) => p.name),
    );
    const choices = owner.params
      .map((p) => ({
        name: p.name,
        role: roles.get(p.name) ?? "\uffff",
        target: priorities.targets.has(p.name),
        boolean: p.type.name === "Bool",
        values: variableInputs.has(p.name)
          ? values(ir.types.get(nodeKey(p.type.span)), p.name)
          : values(ir.types.get(nodeKey(p.type.span)), p.name).slice(0, 1),
      }))
      .sort((a, b) => (a.role === b.role ? 0 : a.role < b.role ? -1 : 1));
    if (choices.some((c) => !c.values.length)) return null;
    const inputs: Record<string, unknown> = {};
    let attempts = 0;
    const tried = new Set<string>();
    function attempt(
      indices: number[],
      replacement?: { name: string; value: unknown },
    ): ReturnType<typeof confirmed> | null {
      if (attempts >= 64 || remainingSteps <= 0) return null;
      for (const [i, choice] of choices.entries())
        inputs[choice.name] = choice.values[indices[i]!]!;
      if (replacement) inputs[replacement.name] = replacement.value;
      const key = owner.id + JSON.stringify(inputs);
      if (tried.has(key)) return null;
      tried.add(key);
      attempts++;
      let seen = cache.get(key);
      if (!seen) {
        let error: { code: string; span: Span; condition?: Span } | undefined;
        const trial = tryFlow(ir, owner.id, inputs, {
          programCache,
          maxSteps: Math.min(1000, remainingSteps),
          onViolation: (e) => {
            error = e;
          },
        });
        seen = { inputs: { ...inputs }, trial, ...(error ? { error } : {}) };
        cache.set(key, seen);
        while (cache.size > 256) cache.delete(cache.keys().next().value!);
      }
      remainingSteps -= seen.trial.steps;
      return seen ? confirmed(seen) : null;
    }
    function confirmed(seen: NonNullable<ReturnType<typeof cache.get>>) {
      return seen.trial.completion === "violated" &&
        seen.error?.code === mode &&
        (mode === "postcondition"
          ? same(seen.error.span, condition.span)
          : mode === "arithmetic" || mode === "index" || mode === "range"
            ? same(seen.error.span, call)
            : same(seen.error.span, call) &&
              same(seen.error.condition, condition.span))
        ? {
            kind:
              mode === "precondition"
                ? "source-call-counterexample"
                : mode === "arithmetic" || mode === "index" || mode === "range"
                  ? `source-${mode}-counterexample`
                  : "source-return-counterexample",
            entry: owner.id,
            inputs: seen.inputs,
            ...(mode !== "postcondition" ? { call } : {}),
            condition: condition.span,
            steps: seen.trial.steps,
            assumptions: seen.trial.assumptions,
            sourceReplay: true,
          }
        : null;
    }
    // Roles describe canonical parameter contexts, independent of spelling,
    // declaration order and Boolean conjunct order. Unused lets add no candidates.
    const base = choices.map(() => 0);
    let found = attempt(base);
    if (found) return found;
    const boundaries = [...base],
      fixed = new Set<string>();
    const dimensions = new Map(choices.map((c, i) => [c.name, i]));
    for (let pass = 0; pass < choices.length; pass++)
      for (const relation of priorities.relations) {
        const pending = [...relation.terms].filter(
          ([name]) => !fixed.has(name),
        );
        if (pending.length !== 1) continue;
        const [name, coefficient] = pending[0]!,
          dimension = dimensions.get(name);
        if (dimension === undefined) continue;
        let numerator = -relation.constant,
          complete = true;
        for (const [other, factor] of relation.terms)
          if (other !== name) {
            const i = dimensions.get(other),
              value =
                i === undefined
                  ? undefined
                  : choices[i]!.values[boundaries[i]!];
            if (typeof value !== "string" || !/^[-]?\d+$/.test(value)) {
              complete = false;
              break;
            }
            numerator -= factor * BigInt(value);
          }
        if (!complete || numerator % coefficient) continue;
        const value = String(numerator / coefficient),
          index = choices[dimension]!.values.indexOf(value);
        if (index < 0) continue;
        boundaries[dimension] = index;
        fixed.add(name);
      }
    found = attempt(boundaries);
    if (found) return found;
    const width = Math.max(1, ...choices.map((c) => c.values.length));
    for (let value = 1; value < Math.min(width, 5); value++)
      for (let i = 0; i < choices.length; i++) {
        if (value >= choices[i]!.values.length) continue;
        const indices = [...base];
        indices[i] = value;
        found = attempt(indices);
        if (found) return found;
      }
    // Give target inputs a Boolean guard's other polarity before a Cartesian
    // prefix spends the fixed allowance on unrelated numeric dimensions.
    for (let flag = 0; flag < choices.length; flag++) {
      if (!choices[flag]!.boolean) continue;
      for (let boolean = 1; boolean < choices[flag]!.values.length; boolean++)
        for (let i = 0; i < choices.length; i++) {
          if (i === flag || !choices[i]!.target) continue;
          for (let value = 0; value < choices[i]!.values.length; value++) {
            const indices = [...base];
            indices[flag] = boolean;
            indices[i] = value;
            found = attempt(indices);
            if (found) return found;
          }
        }
    }
    for (let value = 1; value < width; value++) {
      found = attempt(choices.map((c) => value % c.values.length));
      if (found) return found;
    }
    for (let value = 1; value < width; value++)
      for (let i = 0; i < choices.length; i++) {
        if (value >= choices[i]!.values.length) continue;
        const indices = [...base];
        indices[i] = value;
        found = attempt(indices);
        if (found) return found;
      }
    function pairs(
      i: number,
      indices: number[],
    ): ReturnType<typeof confirmed> | null {
      if (attempts >= 64 || remainingSteps <= 0) return null;
      if (i === choices.length) return attempt(indices);
      for (let value = 0; value < choices[i]!.values.length; value++) {
        indices[i] = value;
        const witness = pairs(i + 1, indices);
        if (witness) return witness;
        if (attempts >= 64 || remainingSteps <= 0) break;
      }
      return null;
    }
    // Spend only leftover attempts on two independent lookup values. Keep
    // the original search order and the same per-condition limits.
    found = pairs(0, [...base]);
    if (found) return found;
    for (const { name } of choices)
      for (const value of pairedMaps.get(name) ?? []) {
        if (attempts >= 64 || remainingSteps <= 0) return null;
        found = attempt(base, { name, value });
        if (found) return found;
      }
    return null;
  };
}
