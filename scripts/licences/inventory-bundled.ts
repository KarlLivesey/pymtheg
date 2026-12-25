// SPDX-License-Identifier: MIT
// Components that ship inside the package: the browser bundle's modules,
// vendored sources, the Go helper and assets.

import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, parse, sep } from "node:path";
import { tmpdir } from "node:os";
import type { Plugin } from "vite";
import {
  reviewEmbedded,
  uncoveredNotices,
  type Provenance,
} from "./inventory-embedded.ts";
import {
  declaredLicence,
  injectedOrigins,
  licenceFiles,
  ownLicence,
  root,
  sourceUrl,
  vendoredInside,
  type Component,
  type InjectedOrigin,
  type PackageJson,
} from "./inventory-packages.ts";

/** Packages and build-tool code Vite actually puts into dist-web, from the bundle's module graph. */
export async function bundled(): Promise<{
  components: Component[];
  provenance: Provenance[];
}> {
  const provenance: Provenance[] = [];
  const { build } = await import("vite");
  const modules = new Set<string>();
  const { mappedOriginalLines } = await import("./bundle-origins.ts");
  // Original source lines (0-based) that emitted code maps to, per absolute file.
  const shipped = new Map<string, Set<number>>();
  const capture: Plugin = {
    name: "pymtheg-licence-inventory",
    generateBundle(options, bundle) {
      for (const chunk of Object.values(bundle))
        if (chunk.type === "chunk") {
          for (const [id, info] of Object.entries(chunk.modules))
            if (info.renderedLength > 0) modules.add(id);
          if (!chunk.map) continue;
          const base = join(options.dir!, dirname(chunk.fileName));
          for (const [index, lines] of mappedOriginalLines(
            chunk.map.mappings,
          )) {
            const file = resolve(base, chunk.map.sources[index]!);
            if (!shipped.has(file)) shipped.set(file, new Set());
            for (const l of lines) shipped.get(file)!.add(l);
          }
        } else
          // A file copied as it is (a font), under the package it is from.
          for (const name of chunk.originalFileNames)
            if (name.includes("node_modules/"))
              modules.add(resolve(root, "web", name));
    },
  };
  const outDir = await mkdtemp(join(tmpdir(), "pymtheg-licence-bundle-"));
  try {
    await build({
      configFile: join(root, "web/vite.config.ts"),
      configLoader: "runner",
      logLevel: "silent",
      plugins: [capture],
      build: { write: false, outDir, emptyOutDir: false, sourcemap: true },
    });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
  const packages = new Map<
    string,
    { directory: string; pkg: PackageJson; modules: Set<string> }
  >();
  const injected = new Map<
    string,
    { rule: InjectedOrigin; ids: Set<string> }
  >();
  const unattributed = new Set<string>();
  for (const raw of modules) {
    const id = raw.startsWith("\0") ? raw.slice(1) : raw;
    if (raw.startsWith("\0") || /\?commonjs-[a-z-]+$/.test(id)) {
      // A virtual module is build-tool code, even when it wraps a package file.
      const rule = injectedOrigins.find((r) =>
        r.test(id.includes("node_modules") ? "x?" + id.split("?").pop() : id),
      );
      const shown = id.includes("node_modules")
        ? `<package file>?${id.split("?").pop()}`
        : id;
      if (rule) {
        if (!injected.has(rule.origin))
          injected.set(rule.origin, { rule, ids: new Set() });
        injected.get(rule.origin)!.ids.add(shown);
      } else unattributed.add(shown);
      if (!id.includes("node_modules")) continue;
    }
    if (!id.includes(`node_modules${sep}`) && !id.includes("node_modules/"))
      continue;
    let directory = dirname(id.split("?")[0]!);
    while (directory !== parse(directory).root) {
      const file = join(directory, "package.json");
      if (existsSync(file)) {
        const pkg = JSON.parse(await readFile(file, "utf8")) as PackageJson;
        if (typeof pkg.name === "string" && typeof pkg.version === "string") {
          const key = `${pkg.name}@${pkg.version}`;
          if (!packages.has(key))
            packages.set(key, { directory, pkg, modules: new Set() });
          packages.get(key)!.modules.add(id.split("?")[0]!);
          break;
        }
      }
      directory = dirname(directory);
    }
  }
  const out: Component[] = [];
  for (const { directory, pkg, modules: files_ } of packages.values()) {
    const { files, texts } = await licenceFiles(directory);
    const component: Component & { preProblems: string[] } = {
      name: pkg.name,
      version: pkg.version,
      shipped: [...files_].every((file) => file.endsWith(".woff2"))
        ? "font files copied into dist-web"
        : "bundled in dist-web",
      direct: false,
      declared: declaredLicence(pkg),
      files,
      texts,
      source: sourceUrl(pkg),
      location: relative(root, directory),
      preProblems: [],
    };
    out.push(component);
    // Notices inside the bundled files that this package's licence files do not cover.
    for (const file of [...files_].sort()) {
      if (!existsSync(file) || file.endsWith(".woff2")) continue;
      const key = file.replaceAll("\\", "/").split("node_modules/").pop();
      for (const notice of uncoveredNotices(
        await readFile(file, "utf8"),
        texts,
      )) {
        const reviewed = reviewEmbedded(key!, notice, component);
        if (reviewed.problem) component.preProblems.push(reviewed.problem);
        else if (reviewed.provenance) {
          // Does the code right after the comment reach the bundle?
          const lines = (await readFile(file, "utf8")).split("\n");
          let code = reviewed.provenance.line;
          while (
            code < lines.length &&
            (!lines[code]!.trim() || /^\s*(\/\/|\/\*|\*)/.test(lines[code]!))
          )
            code++;
          provenance.push({
            ...reviewed.provenance,
            ships: shipped.get(resolve(file))?.has(code) ? "yes" : "no",
          });
        } else out.push(...reviewed.components!);
      }
    }
  }
  const tool = async (
    name: string,
  ): Promise<Omit<Component, "shipped" | "direct">> => {
    const directory = join(root, "node_modules", name);
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    ) as PackageJson;
    return {
      name,
      version: pkg.version,
      declared: declaredLicence(pkg),
      ...(await ownLicence(directory)),
      source: sourceUrl(pkg),
      location: `node_modules/${name}`,
    };
  };
  for (const [origin, { rule, ids }] of injected) {
    const base = rule.host
      ? await vendoredInside(rule.host, origin)
      : await tool(origin);
    out.push({
      ...base,
      shipped: "build-tool code in dist-web",
      direct: false,
      note: `${rule.what}: ${[...ids].sort().join(", ")}`,
    });
  }
  // Rollup writes the import/export statements that link the chunks.
  out.push({
    ...(await tool("rollup")),
    shipped: "build-tool code in dist-web",
    direct: false,
    note: "import/export statements linking the bundle's chunks",
  });
  for (const id of unattributed)
    out.push({
      name: `unattributed build-tool module ${id}`,
      version: "-",
      shipped: "build-tool code in dist-web",
      direct: false,
      declared: null,
      files: [],
      texts: [],
      source: null,
      location: "-",
      unattributed: true,
    });
  return { components: out, provenance };
}

/** Code checked into this repository from other projects and shipped. */
export async function vendored(): Promise<Component[]> {
  const out: Component[] = [];
  for (const language of ["rust"]) {
    const directory = join(root, "grammars", language);
    const manifest = JSON.parse(
      await readFile(join(directory, "manifest.json"), "utf8"),
    ) as {
      output: string;
      upstream: {
        tag: string;
        commit: string;
        license: string;
        repository: string;
      };
      patches: { file: string; pullRequest?: string; what: string }[];
      tools?: Record<string, string>;
    };
    const { files, texts } = await licenceFiles(directory);
    const upstream = manifest.upstream;
    out.push({
      name: `tree-sitter-${language} (grammar, built to grammars/${language}/${manifest.output})`,
      version: `${upstream.tag} @ ${upstream.commit}`,
      shipped: "vendored (compiled .wasm)",
      direct: false,
      declared: /^MIT\b/.test(upstream.license) ? "MIT" : upstream.license,
      files,
      texts,
      source: upstream.repository,
      location: `grammars/${language}`,
      patches: manifest.patches.map((p) => ({
        file: p.file,
        origin: p.pullRequest ?? "own patch (Pymtheg)",
        what: p.what,
      })),
      note: `built with ${Object.entries(manifest.tools ?? {})
        .map(([k, v]) => `${k} ${v}`)
        .join(
          ", ",
        )}; imports its libc functions from web-tree-sitter at load time`,
    });
  }
  return out;
}

/** What the compiler puts into the Go reader besides its own source. */
export async function compiledIn(): Promise<Component[]> {
  const directory = join(root, "readers/go");
  const { output, tools } = JSON.parse(
    await readFile(join(directory, "manifest.json"), "utf8"),
  ) as { output: string; tools: { rustc: string } };
  return [
    {
      name: "Rust standard library",
      version: tools.rustc,
      shipped: `compiled into readers/go/${output}`,
      direct: false,
      declared: "(MIT OR Apache-2.0) AND Unicode-3.0",
      ...(await licenceFiles(directory)),
      source: "https://github.com/rust-lang/rust",
      location: "readers/go",
      note: "the parts of core, alloc and std that the reader uses, with the crates hashbrown and dlmalloc in std; the reader itself uses no crates",
    },
  ];
}

/** The Go helper shipped as source: confirm it uses the standard library only. */
export async function goHelper(): Promise<{
  path: string;
  imports: string[];
  external: string[];
}> {
  const path = "src/graph/languages/go/toolchain/golinks.go";
  const text = await readFile(join(root, path), "utf8");
  const block = /import\s*\(([\s\S]*?)\)/.exec(text)?.[1] ?? "";
  const single = [...text.matchAll(/^import\s+"([^"]+)"/gm)].map((m) => m[1]!);
  const imports = [...block.matchAll(/"([^"]+)"/g)]
    .map((m) => m[1]!)
    .concat(single);
  const external = imports.filter((p) => p.split("/")[0]!.includes("."));
  return { path, imports: [...new Set(imports)].sort(), external };
}

/** Tracked binary assets the tarball ships (fonts, icons, images). */
export async function assets(): Promise<{ fonts: string[]; images: string[] }> {
  const { files } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { files: string[] };
  void files;
  const html = await readFile(join(root, "web/index.html"), "utf8");
  const css: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/\.(css|tsx?)$/.test(e.name))
        css.push(await readFile(p, "utf8"));
    }
  };
  await walk(join(root, "web/src"));
  const all = [html, ...css].join("\n");
  return {
    fonts: [
      ...new Set(
        [
          ...all.matchAll(
            /url\("?([^)"]*\.(woff2?|ttf|otf))"?\)|fonts\.googleapis/g,
          ),
        ].map((m) => (m[1] ? `\`${m[1]}\`` : m[0])),
      ),
    ],
    images: [
      ...new Set(
        [
          ...all.matchAll(
            /["'(]([^"'()]*\.(png|jpe?g|gif|webp|ico|svg))["')]/g,
          ),
        ].map((m) => m[1]!),
      ),
    ],
  };
}
