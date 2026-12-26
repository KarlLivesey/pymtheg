// SPDX-License-Identifier: MIT
/**
 * The checkout files a captured config's `extends` and `references` name, so
 * that the core captures them as context too (`LanguageModule.followContexts`). A
 * relative path is joined to the config's folder; a package name is looked
 * up among the checkout's package manifests, where a workspace link leads.
 * Capture is not resolution: every file the compiler may pick is named,
 * and the compiler still decides which one it reads.
 */
import { posix } from "node:path";
import type { ContextFile } from "../../types.js";
import { compiler } from "./compiler.js";
import { isStackLimit } from "./nesting-limit.js";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Every string leaf of a manifest `exports` value. */
function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) leaves(item, out);
  else for (const item of Object.values(record(value) ?? {})) leaves(item, out);
  return out;
}

export function followedConfigs(
  contexts: readonly ContextFile[],
  walked: ReadonlySet<string>,
  missing?: (from: ContextFile, path: string) => void,
): string[] {
  const packages = new Map<
    string,
    { dir: string; json: Record<string, unknown> }[]
  >();
  for (const file of contexts) {
    if (posix.basename(file.path) !== "package.json") continue;
    let json: Record<string, unknown> | undefined;
    try {
      json = record(JSON.parse(file.text.replace(/^\uFEFF/, "")));
    } catch {
      continue;
    }
    if (typeof json?.name !== "string") continue;
    const list = packages.get(json.name) ?? [];
    list.push({ dir: posix.dirname(file.path), json });
    packages.set(json.name, list);
  }
  const captured = new Set(contexts.map((file) => file.path));
  const named: string[] = [];
  const add = (from: ContextFile, path: string) => {
    const normal = posix.normalize(path);
    if (normal.startsWith("../") || posix.isAbsolute(normal)) return;
    for (const candidate of normal.endsWith(".json")
      ? [normal]
      : [normal, normal + ".json"])
      if (walked.has(candidate)) named.push(candidate);
      else missing?.(from, candidate);
  };
  /** The config a project reference leads to: a file, or the one in a folder. */
  const referred = (file: ContextFile, path: string) => {
    const to = posix.join(posix.dirname(file.path), path);
    return to.endsWith(".json") ? to : posix.join(to, "tsconfig.json");
  };
  for (const file of contexts) {
    if (
      !file.path.endsWith(".json") ||
      posix.basename(file.path) === "package.json"
    )
      continue;
    // The compiler is slow to load. Without the word, and without an escape
    // that could spell it, a config has no such key, whether it parses or not;
    // and references that all lead to captured configs name nothing more.
    const refers =
      file.text.includes("references") &&
      [...file.text.matchAll(/"path"\s*:\s*"([^"]*)"/g)].some(
        ([, path]) => !captured.has(referred(file, path!)),
      );
    if (!refers && !/extends|\\/.test(file.text)) continue;
    let parsed: { config?: unknown };
    try {
      parsed = compiler().parseConfigFileTextToJson(file.path, file.text);
    } catch (error) {
      // Nested too deeply to read: names nothing, as a syntax error.
      if (isStackLimit(error)) continue;
      throw error;
    }
    const { extends: value, references } = record(parsed.config) ?? {};
    for (const reference of Array.isArray(references) ? references : []) {
      const path = record(reference)?.path;
      if (typeof path === "string" && !posix.isAbsolute(path))
        add(file, referred(file, path));
    }
    for (const base of Array.isArray(value) ? value : [value]) {
      if (typeof base !== "string" || !base) continue;
      if (/^\.{1,2}\//.test(base)) {
        add(file, posix.join(posix.dirname(file.path), base));
        continue;
      }
      const parts = base.split("/");
      const length = base.startsWith("@") ? 2 : 1;
      const name = parts.slice(0, length).join("/");
      const sub = parts.slice(length).join("/");
      for (const { dir, json } of packages.get(name) ?? []) {
        const exports = record(json.exports);
        const entry = sub
          ? (exports?.[`./${sub}`] ?? exports?.[`./${sub}.json`])
          : (exports?.["."] ??
            (typeof json.exports === "string" ? json.exports : undefined));
        for (const target of leaves(entry)) add(file, posix.join(dir, target));
        if (sub) add(file, posix.join(dir, sub));
        else {
          add(file, posix.join(dir, "tsconfig.json"));
          if (typeof json.tsconfig === "string")
            add(file, posix.join(dir, json.tsconfig));
        }
      }
    }
  }
  return named;
}
