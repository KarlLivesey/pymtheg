#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// generate: the Rust standard library's API table. A developer step, run with
// the pinned Rust toolchain and its `rust-src` component; the shipped product
// never needs Rust for it.
//
//   rustup component add rust-src
//   rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
//   node scripts/rust-std/generate.mjs --out src/graph/languages/rust/std/table.txt.gz
//
// For each target, the pinned rustdoc documents core, alloc and std from the
// toolchain's own library source as JSON (hidden items included). The table
// keeps only facts identical on every target; a fact that differs, or exists
// on some targets only, is recorded as uncertain ("?"). It holds API facts
// (paths, namespaces, signatures, stability), no source text or file names.
//
// Format: tab-separated lines, gzip-compressed, sorted.
//
//   #  header  rustc-version  targets
//   P  unit  path  kind  key  since           a public path of core, alloc or std
//   M  owner  name  unit  receiver  arity  since  impl  return  generics  params
//                                             a public inherent associated function
//   R  trait  name  receiver  arity  since  return  generics  provided  params
//                                             a trait's associated function
//   I  owner  trait  impl  bindings  since    a trait implementation
//   F  key  unit  arity  return  generics  params   a free function
//   W  enum  variant  tuple|struct  fields     an enum variant's field types
//   G  struct  plain|tuple|unit  fields       a struct's public fields (`name: type`,
//                                             a tuple field by its index); a field not
//                                             listed is not accessible outside std
//   Y  key  kind  generics  flags             a type or trait
//   ?  record  owner-or-unit  name-or-path    an uncertain fact
//
// unit: core, alloc or std. path: its `::` path below the crate root.
// kind: m module, s struct with named fields, S tuple or unit struct (type and
// value), e enum, u union, r trait, a type alias, f function, k constant,
// x static, V enum variant, b bang macro, d derive macro, A attribute macro,
// p primitive. key: the item's declaring path (`core::option::Option`), the
// primitive's name (`str`, `slice`), or `-`. since: the minor release that
// stabilized it (`1.N.0` -> N), `u` unstable, `-` no record.
// owner: a type key (`*` any type, `&` and `&mut` a reference to any type). receiver: o self, s &self, m &mut self, x another self
// type, - none. arity: parameters other than self. impl: `U:<names>` when the
// impl covers every instantiation of the owner (its parameters, in the
// owner's order), `B:<names>` when it covers them under further bounds,
// else the impl's self type. Types are written as Rust with
// declaring paths; `?` stands for a type outside these crates or one the
// table does not spell. generics: `<params>` with bounds, `;`-separated.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";

const crates = ["core", "alloc", "std"];
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const out = option("--out");
const targets = option("--targets", "x86_64-unknown-linux-gnu,x86_64-pc-windows-msvc,aarch64-apple-darwin").split(",");
const work = option("--work") ?? mkdtempSync(join(tmpdir(), "rust-std-"));
if (!out) throw Error("--out is required");

const rustc = (...a) => execFileSync("rustc", a, { encoding: "utf8" }).trim();
const sysroot = rustc("--print", "sysroot");
const version = rustc("-V");
const library = join(sysroot, "lib/rustlib/src/rust/library");

function document(target) {
  const dir = join(work, target);
  mkdirSync(dir, { recursive: true });
  const lib = join(sysroot, "lib/rustlib", target, "lib");
  const externs = readdirSync(lib)
    .filter((f) => f.endsWith(".rmeta"))
    .map((f) => [basename(f, ".rmeta").replace(/^lib/, "").replace(/-[0-9a-f]+$/, ""), join(lib, f)])
    .filter(([name]) => !["std", "core"].includes(name));
  for (const crate of crates) {
    const flags = [
      "--target", target, "--edition", "2024", "--crate-name", crate, "--crate-type", "lib",
      join(library, crate, "src/lib.rs"),
      "-Z", "force-unstable-if-unmarked", "-Z", "unstable-options", "--document-hidden-items",
      "--output-format", "json", "-o", dir,
    ];
    // std's build script sets this cfg; its default features include these.
    if (crate === "std")
      flags.push("--cfg", "backtrace_in_libstd", "--cfg", 'feature="backtrace"', "--cfg", 'feature="panic_unwind"',
        ...externs.flatMap(([name, path]) => ["--extern", `${name}=${path}`]));
    execFileSync("rustdoc", flags, {
      env: { ...process.env, RUSTC_BOOTSTRAP: "1", STD_ENV_ARCH: target.split("-")[0] },
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  return Object.fromEntries(crates.map((c) => [c, JSON.parse(readFileSync(join(dir, `${c}.json`), "utf8"))]));
}

// ---- one target's facts ---------------------------------------------------

function facts(docs) {
  const lines = new Set();
  const byPath = {};
  for (const c of crates) {
    byPath[c] = new Map();
    for (const [id, p] of Object.entries(docs[c].paths))
      if (p.crate_id === 0) byPath[c].set(`${p.kind}|${p.path.join("::")}`, id);
  }
  /** An item id seen from `crate`, as the crate and item that declare it. */
  function resolve(crate, id) {
    const local = docs[crate].index[id];
    if (local && local.crate_id === 0) return { crate, item: local, id };
    const p = docs[crate].paths[id];
    if (!p) return undefined;
    const owner = p.crate_id === 0 ? crate : docs[crate].external_crates[p.crate_id]?.name;
    if (!crates.includes(owner)) return undefined;
    const found = byPath[owner].get(`${p.kind}|${p.path.join("::")}`);
    const item = found && docs[owner].index[found];
    return item ? { crate: owner, item, id: found } : undefined;
  }
  /** The declaring key of an item id seen from `crate`. */
  function keyOf(crate, id) {
    const target = resolve(crate, id);
    if (target && kindOf(target.item) === "primitive") return target.item.inner.primitive.name;
    const p = docs[crate].paths[id];
    if (!p) return undefined;
    const owner = p.crate_id === 0 ? crate : docs[crate].external_crates[p.crate_id]?.name;
    return crates.includes(owner) ? p.path.join("::") : undefined;
  }
  const kindOf = (item) => Object.keys(item.inner)[0];
  const since = (item) => {
    const s = item?.stability;
    if (!s) return "-";
    if (s.level !== "stable") return "u";
    const m = /^1\.(\d+)\./.exec(s.since ?? "");
    return m ? m[1] : "u";
  };

  // -- types as text --
  function ty(crate, t) {
    if (!t) return "()";
    const [k, v] = Object.entries(t)[0];
    switch (k) {
      case "resolved_path": {
        const key = keyOf(crate, v.id);
        return (key ?? "?") + genericArgs(crate, v.args);
      }
      case "generic":
        return v;
      case "primitive":
        return v;
      case "borrowed_ref":
        return `&${v.is_mutable ? "mut " : ""}${ty(crate, v.type)}`;
      case "raw_pointer":
        return `*${v.is_mutable ? "mut" : "const"} ${ty(crate, v.type)}`;
      case "slice":
        return `[${ty(crate, v)}]`;
      case "array":
        return `[${ty(crate, v.type)}; ${v.len}]`;
      case "tuple":
        return `(${v.map((x) => ty(crate, x)).join(", ")}${v.length === 1 ? "," : ""})`;
      case "impl_trait":
        return `impl ${bounds(crate, v) || "?"}`;
      case "dyn_trait":
        return `dyn ${v.traits.map((p) => (keyOf(crate, p.trait.id) ?? "?") + genericArgs(crate, p.trait.args)).join(" + ")}`;
      case "qualified_path": {
        const trait = v.trait ? keyOf(crate, v.trait.id) ?? "?" : "";
        const self = ty(crate, v.self_type);
        return trait ? `<${self} as ${trait}${genericArgs(crate, v.trait.args)}>::${v.name}` : `<${self}>::${v.name}`;
      }
      default:
        return "?";
    }
  }
  function genericArgs(crate, a) {
    if (a?.parenthesized)
      return `(${a.parenthesized.inputs.map((x) => ty(crate, x)).join(", ")}) -> ${a.parenthesized.output ? ty(crate, a.parenthesized.output) : "()"}`;
    if (!a?.angle_bracketed) return a ? "<?>" : "";
    const parts = [
      ...a.angle_bracketed.args.flatMap((x) =>
        x.type ? [ty(crate, x.type)] : x.const ? [x.const.expr ?? "?"] : x.infer ? ["_"] : [],
      ),
      ...a.angle_bracketed.constraints.map((c) =>
        c.binding?.equality?.type ? `${c.name}=${ty(crate, c.binding.equality.type)}` : `${c.name}:?`,
      ),
    ];
    return parts.length ? `<${parts.join(", ")}>` : "";
  }
  function bounds(crate, list) {
    return (list ?? [])
      .flatMap((b) => {
        if (!b.trait_bound) return [];
        const key = keyOf(crate, b.trait_bound.trait.id) ?? "?";
        const text = key + genericArgs(crate, b.trait_bound.trait.args);
        return [b.trait_bound.modifier === "maybe" ? `?${text}` : text];
      })
      .join(" + ");
  }
  /** Generic parameters with their bounds (lifetimes left out). */
  function generics(crate, g) {
    const params = new Map();
    for (const p of g?.params ?? []) {
      if (p.kind.type) params.set(p.name, bounds(crate, p.kind.type.bounds).split(" + ").filter(Boolean));
      else if (p.kind.const) params.set(p.name, ["const"]);
    }
    const extra = [];
    for (const w of g?.where_predicates ?? []) {
      const b = w.bound_predicate;
      if (!b) continue;
      const list = bounds(crate, b.bounds).split(" + ").filter(Boolean);
      if (!list.length) continue;
      if (b.type.generic && params.has(b.type.generic)) params.get(b.type.generic).push(...list);
      else extra.push(`${ty(crate, b.type)}: ${list.join(" + ")}`);
    }
    return { params, extra };
  }
  const genericsText = ({ params, extra }) =>
    [...[...params].map(([n, b]) => (b.length ? `${n}: ${[...new Set(b)].sort().join(" + ")}` : n)), ...extra.map((e) => `where ${e}`)].join("; ");
  /** The bounds a parameter's own declaration implies (`Sized` unless `?Sized`). */
  const boundSet = (list) => {
    const set = new Set(list.filter((b) => !b.startsWith("?")));
    if (!list.some((b) => b.startsWith("?core::marker::Sized")) && !list.includes("const")) set.add("core::marker::Sized");
    return set;
  };

  // -- public paths --
  const types = new Map(); // key -> { crate, item }
  const seen = new Set();
  const archGated = (item) =>
    (item.attrs ?? []).some((a) => /CfgTrace\(.*target_arch/s.test(typeof a === "string" ? a : (a.other ?? "")));
  /** The later of two stability records: a re-export is as new as its `use`. */
  const later = (a, b) =>
    a === "u" || b === "u" ? "u" : a === "-" ? b : b === "-" ? a : String(Math.max(Number(a), Number(b)));
  function emit(unit, path, target, depth, via = "-") {
    if (!target) return;
    const { crate, item, id } = target;
    const kind = kindOf(item);
    const key = keyOf(crate, id) ?? "-";
    const record = (k) => lines.add(["P", unit, path.join("::"), k, key, later(via, since(item))].join("\t"));
    switch (kind) {
      case "module":
        // rustdoc documents every architecture's module (`cfg(doc)`); a
        // build has only its own, so these leave the table entirely.
        if (archGated(item)) return;
        record("m");
        if (depth < 12 && !seen.has(`${unit}|${path.join("::")}`)) {
          seen.add(`${unit}|${path.join("::")}`);
          walk(unit, path, crate, item, depth + 1, later(via, since(item)));
        }
        return;
      case "struct": {
        types.set(key, target);
        // rustdoc keeps only the fields other crates can name (hidden ones
        // included); a private field is stripped (`null` in a tuple).
        const sk = item.inner.struct.kind;
        const shape = sk === "unit" ? "unit" : sk.tuple ? "tuple" : "plain";
        const fields = (sk === "unit" ? [] : (sk.tuple ?? sk.plain?.fields ?? []))
          .map((f, i) => {
            const field = f === null ? undefined : docs[crate].index[f];
            if (f === null) return undefined;
            if (!field) return `${shape === "tuple" ? i : "?"}: ?`;
            return `${shape === "tuple" ? i : field.name}: ${ty(crate, field.inner.struct_field)}`;
          })
          .filter((f) => f !== undefined);
        lines.add(["G", key, shape, fields.join(" | ")].join("\t"));
        // A tuple struct's constructor is importable only when every field is public.
        return record(sk === "unit" || sk.tuple?.every((f) => f !== null) ? "S" : "s");
      }
      case "enum":
        types.set(key, target);
        record("e");
        for (const v of item.inner.enum.variants) {
          const variant = docs[crate].index[v];
          const vk = variant?.inner.variant.kind;
          if (variant && typeof vk === "object") {
            const fields = (vk.tuple ?? vk.struct?.fields ?? []).map((f) => {
              const field = f === null ? undefined : docs[crate].index[f];
              if (!field) return "?";
              const t = ty(crate, field.inner.struct_field);
              return vk.tuple ? t : `${field.name}: ${t}`;
            });
            lines.add(["W", key, variant.name, vk.tuple ? "tuple" : "struct", fields.join(" | ")].join("\t"));
          }
          if (variant)
            lines.add(["P", unit, [...path, variant.name].join("::"), "V", `${key}::${variant.name}`, later(later(via, since(item)), since(variant))].join("\t"));
        }
        return;
      case "union":
        types.set(key, target);
        return record("u");
      case "trait":
        types.set(key, target);
        return record("r");
      case "type_alias":
        types.set(key, target);
        return record("a");
      case "function": {
        const s = signature(crate, item);
        lines.add(["F", key, crate, s.arity, s.ret, s.generics, s.params].join("\t"));
        return record("f");
      }
      case "constant":
      case "assoc_const":
        return record("k");
      case "static":
        return record("x");
      case "macro":
        return record("b");
      case "proc_macro":
        return record({ derive: "d", attr: "A", bang: "b" }[item.inner.proc_macro.kind] ?? "b");
      case "primitive":
        return record("p");
      case "variant":
        return record("V");
      default:
        return;
    }
  }
  function walk(unit, prefix, crate, module, depth, via = "-") {
    for (const childId of module.inner.module.items) {
      const child = docs[crate].index[childId];
      if (!child || child.visibility !== "public") continue;
      if (kindOf(child) === "use") {
        const u = child.inner.use;
        const target = u.id !== null ? resolve(crate, u.id) : undefined;
        const at = later(via, since(child));
        if (!u.is_glob) emit(unit, [...prefix, u.name], target, depth, at);
        else if (target && kindOf(target.item) === "module")
          walk(unit, prefix, target.crate, target.item, depth, at);
        else if (target && kindOf(target.item) === "enum")
          for (const v of target.item.inner.enum.variants) {
            const variant = docs[target.crate].index[v];
            if (variant)
              emit(unit, [...prefix, variant.name], { crate: target.crate, item: variant, id: v }, depth, at);
          }
      }
      // rustdoc documents primitives at the crate root, where no item of
      // that name exists; only a `use` (as in `core::primitive`) places one.
      else if (kindOf(child) !== "primitive")
        emit(unit, [...prefix, child.name], { crate, item: child, id: childId }, depth, via);
    }
  }
  for (const c of crates) walk(c, [], c, docs[c].index[docs[c].root], 0);

  // -- functions --
  function signature(crate, fn) {
    const inputs = fn.inner.function.sig.inputs;
    const first = inputs[0];
    let receiver = "-";
    if (first?.[0] === "self") {
      const t = first[1];
      receiver =
        t.generic === "Self"
          ? "o"
          : t.borrowed_ref?.type?.generic === "Self"
            ? t.borrowed_ref.is_mutable
              ? "m"
              : "s"
            : "x";
    }
    return {
      receiver,
      arity: String(inputs.length - (receiver === "-" ? 0 : 1)),
      ret: fn.inner.function.sig.output ? ty(crate, fn.inner.function.sig.output) : "()",
      generics: genericsText(generics(crate, fn.inner.function.generics)),
      params: inputs.slice(receiver === "-" ? 0 : 1).map(([, t]) => ty(crate, t)).join(" | "),
    };
  }

  // -- impls: every impl block of the three crates, by its self type --
  function ownerOf(crate, t) {
    if (t.resolved_path) return { key: keyOf(crate, t.resolved_path.id), args: t.resolved_path.args };
    if (t.primitive) return { key: t.primitive, args: null };
    if (t.slice) return { key: "slice", args: { angle_bracketed: { args: [{ type: t.slice }], constraints: [] } } };
    if (t.array) return { key: "array", args: { angle_bracketed: { args: [{ type: t.array.type }, { const: { expr: t.array.len } }], constraints: [] } } };
    if (t.generic) return { key: "*", args: null };
    // A reference to any type: `impl<T: ?Sized> Clone for &T`.
    if (t.borrowed_ref?.type?.generic) return { key: t.borrowed_ref.is_mutable ? "&mut" : "&", args: null };
    // A reference to one type (`impl IntoIterator for &Vec<T>`): `&key`.
    if (t.borrowed_ref) {
      const inner = ownerOf(crate, t.borrowed_ref.type);
      return inner.key && inner.key !== "*"
        ? { key: `${t.borrowed_ref.is_mutable ? "&mut " : "&"}${inner.key}`, args: inner.args }
        : { key: undefined };
    }
    return { key: undefined };
  }
  /** The owner's own generic parameters with their declared bounds. */
  function ownerParams(key) {
    key = key.replace(/^&(?:mut )?/, "");
    if (key === "slice") return [["T", boundSet([])]];
    if (key === "array") return [["T", boundSet([])], ["N", new Set(["const"])]];
    const t = types.get(key);
    const g = t && (t.item.inner.struct ?? t.item.inner.enum ?? t.item.inner.union)?.generics;
    if (!t) return /^[a-z0-9]+$/.test(key) ? [] : undefined;
    if (!g) return undefined;
    const { params, extra } = generics(t.crate, g);
    if (extra.length) return undefined;
    return [...params].map(([n, b]) => [n, boundSet(b)]);
  }
  /**
   * `U:<names>` when the impl covers every instantiation of its owner, and
   * `B:<names>` when its self type does but its bounds are not implied by
   * the owner's own (`impl<K: Hash, V> HashMap<K, V>`).
   */
  function coverage(crate, impl, owner) {
    const own = ownerParams(owner.key);
    if (!own) return undefined;
    // Lifetime arguments do not select instances.
    const written = (owner.args?.angle_bracketed?.args ?? []).filter((a) => !a.lifetime);
    const { params, extra } = generics(crate, impl.generics);
    let bounded = extra.length > 0;
    const names = [];
    for (let i = 0; i < own.length; i++) {
      const a = written[i];
      // An omitted defaulted parameter takes its default: not every instance.
      if (!a) return undefined;
      const name = a.type?.generic ?? (a.const?.expr && params.has(a.const.expr) ? a.const.expr : undefined);
      if (!name || !params.has(name) || names.includes(name)) return undefined;
      const required = boundSet(params.get(name));
      if ([...required].some((b) => !own[i][1].has(b))) bounded = true;
      names.push(name);
    }
    if (written.length !== own.length || names.length !== [...params.keys()].length) return undefined;
    return `${bounded ? "B" : "U"}:${names.join(",")}`;
  }
  // The inherent primitive methods each crate's own documentation lists.
  const ownPrimitive = new Set();
  for (const c of crates)
    for (const item of Object.values(docs[c].index)) {
      const impl = item.crate_id === 0 && kindOf(item) === "impl" ? item.inner.impl : undefined;
      if (!impl || impl.trait || !impl.for?.primitive) continue;
      for (const m of impl.items)
        if (docs[c].index[m]) ownPrimitive.add(`${c}|${impl.for.primitive}|${docs[c].index[m].name}`);
    }
  for (const c of crates)
    for (const item of Object.values(docs[c].index)) {
      if (kindOf(item) !== "impl") continue;
      const impl = item.inner.impl;
      // A crate's own impls; and an inherent impl another of the three
      // crates writes for a primitive (alloc's `impl str`), which rustdoc
      // lists only where the primitive is documented, under its own crate.
      const unit = item.crate_id === 0 ? c : docs[c].external_crates[item.crate_id]?.name;
      if (
        item.crate_id !== 0 &&
        !(crates.includes(unit) && !impl.trait && impl.for?.primitive)
      )
        continue;
      if (impl.is_synthetic || impl.blanket_impl || impl.is_negative) continue;
      const owner = ownerOf(c, impl.for);
      // Only owners a public path reaches (or primitives and blanket impls).
      const bare = owner.key?.replace(/^&(?:mut )?/, "");
      if (!owner.key || (bare.includes("::") && !types.has(bare))) continue;
      const implText = coverage(c, impl, owner) ?? `${ty(c, impl.for)} ${genericsText(generics(c, impl.generics))}`.trim();
      if (!impl.trait) {
        for (const m of impl.items) {
          const fn = docs[c].index[m];
          if (!fn || kindOf(fn) !== "function" || fn.visibility !== "public") continue;
          if (item.crate_id !== 0 && ownPrimitive.has(`${unit}|${impl.for.primitive}|${fn.name}`)) continue;
          const s = signature(c, fn);
          lines.add(["M", owner.key, fn.name, unit, s.receiver, s.arity, since(fn), implText, s.ret, s.generics, s.params].join("\t"));
        }
        continue;
      }
      const trait = keyOf(c, impl.trait.id);
      if (!trait) continue;
      const bindings = impl.items
        .map((m) => docs[c].index[m])
        .filter((x) => x && kindOf(x) === "assoc_type" && x.inner.assoc_type.type)
        .map((x) => `${x.name}=${ty(c, x.inner.assoc_type.type)}`)
        .sort()
        .join("; ");
      lines.add(["I", owner.key, trait + genericArgs(c, impl.trait.args), implText, bindings, since(item)].join("\t"));
    }

  // -- traits and types --
  for (const [key, { crate, item }] of types) {
    const kind = kindOf(item);
    if (kind === "trait") {
      const t = item.inner.trait;
      const flags = (item.attrs ?? [])
        .map((a) => (typeof a === "string" ? a : a.other ?? ""))
        .filter((a) => /RustcSkipDuringMethodDispatch|rustc_skip_during_method_dispatch/.test(a))
        .map(() => "skip-dispatch");
      const g = generics(crate, t.generics);
      lines.add(["Y", key, "r", genericsText(g), [bounds(crate, t.bounds) && `super: ${bounds(crate, t.bounds)}`, ...flags].filter(Boolean).join("; ")].join("\t"));
      for (const m of t.items) {
        const fn = docs[crate].index[m];
        if (!fn) continue;
        if (kindOf(fn) === "assoc_type") {
          lines.add(["R", key, fn.name, "type", "-", since(fn), "", "", ""].join("\t"));
          continue;
        }
        if (kindOf(fn) !== "function") continue;
        const s = signature(crate, fn);
        lines.add(["R", key, fn.name, s.receiver, s.arity, since(fn), s.ret, s.generics, fn.inner.function.has_body ? "provided" : "required", s.params].join("\t"));
      }
      continue;
    }
    if (kind === "type_alias") {
      const a = item.inner.type_alias;
      lines.add(["Y", key, "a", genericsText(generics(crate, a.generics)), `= ${ty(crate, a.type)}`].join("\t"));
      continue;
    }
    const g = (item.inner.struct ?? item.inner.enum ?? item.inner.union)?.generics;
    lines.add(["Y", key, { struct: "s", enum: "e", union: "u" }[kind], genericsText(generics(crate, g)), ""].join("\t"));
  }
  return lines;
}

// ---- merge targets ---------------------------------------------------------

/** The identity of a fact, for marking it uncertain when targets differ. */
const identity = (line) => {
  const f = line.split("\t");
  switch (f[0]) {
    case "P":
      return ["P", f[1], f[2]];
    case "M":
    case "R":
      return [f[0], f[1], f[2]];
    case "I":
      return ["I", f[1], f[2].replace(/<.*$/, "")];
    default:
      return [f[0], f[1]];
  }
};

const perTarget = targets.map((target) => {
  const docs = document(target);
  const lines = facts(docs);
  process.stderr.write(`${target}: ${lines.size} facts\n`);
  return lines;
});
const all = new Set(perTarget.flatMap((s) => [...s]));
const kept = [];
const uncertain = new Set();
for (const line of all) {
  if (perTarget.every((s) => s.has(line))) kept.push(line);
  else uncertain.add(["?", ...identity(line)].join("\t"));
}
const body = [...kept, ...uncertain].sort();
const header = ["#", "pymtheg-rust-std-1", version, targets.join(",")].join("\t");
const text = `${header}\n${body.join("\n")}\n`;
writeFileSync(out, gzipSync(text, { level: 9 }));
const count = (p) => body.filter((l) => l.startsWith(p)).length;
process.stderr.write(
  `${version}, ${targets.length} targets: paths ${count("P\t")}, methods ${count("M\t")}, trait items ${count("R\t")}, functions ${count("F\t")}, impls ${count("I\t")}, types ${count("Y\t")}, struct fields ${count("G\t")}, uncertain ${count("?\t")}; ${text.length} bytes, ${gzipSync(text, { level: 9 }).length} gzip\n`,
);
