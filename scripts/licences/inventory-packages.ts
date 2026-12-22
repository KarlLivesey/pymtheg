// SPDX-License-Identifier: MIT
// Installed package metadata: declared licences, licence files, copyrights
// and the production dependency tree.

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The fields of a package.json this inventory reads. */
export type PackageJson = {
  name: string;
  version: string;
  license?: string | { type?: unknown };
  licenses?: (string | { type: string })[];
  repository?: string | { url?: string };
  homepage?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
/** One entry of package-lock.json's `packages`. */
export type LockEntry = {
  dev?: boolean;
  link?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  version?: string;
  license?: string;
  os?: string[];
  cpu?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};
export type Lockfile = { packages: Record<string, LockEntry> };
export type Patch = { file: string; origin: string; what: string };
/** One shipped third-party component, before `assess` reads its texts. */
export type Component = {
  name: string;
  version: string;
  shipped: string;
  direct: boolean;
  declared: string | null;
  files: string[];
  texts: string[];
  source: string | null;
  location: string;
  preProblems?: string[];
  unattributed?: boolean;
  note?: string;
  patches?: Patch[];
};
/** A component with what `assess` found in it. */
export type Assessed = Component & {
  found: string[];
  embedded: string[];
  copyright: string[];
  problems: string[];
  explanation?: string | undefined;
  allowedByReview: string[];
};
/** A rule naming the origin of code a build tool writes into dist-web. */
export type InjectedOrigin = {
  test: (id: string) => boolean;
  origin: string;
  host?: string;
  what: string;
};

const licenceFile =
  /^(LICEN[CS]E|COPYING|NOTICE|UNLICENSE|ThirdPartyNotice(Text)?|CopyrightNotice)([._-].*)?$/i;
/** Files that carry notices rather than a licence grant. */
export const noticeFile = /^(NOTICE|ThirdPartyNotice|CopyrightNotice)/i;

export function declaredLicence(pkg: PackageJson): string | null {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string")
    return pkg.license.type;
  if (Array.isArray(pkg.licenses))
    return pkg.licenses
      .map((l) => (typeof l === "string" ? l : l.type))
      .join(" OR ");
  return null;
}
export function sourceUrl(pkg: PackageJson): string | null {
  const repo =
    typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (repo) {
    const shorthand = /^(github:)?([\w.-]+\/[\w.-]+)$/.exec(repo);
    if (shorthand) return `https://github.com/${shorthand[2]}`;
    return repo
      .replace(/^git\+/, "")
      .replace(/^git:\/\//, "https://")
      .replace(/^ssh:\/\/git@/, "https://")
      .replace(/\.git$/, "");
  }
  return pkg.homepage ?? null;
}
export function copyrights(texts: string[]): string[] {
  const lines = new Set<string>();
  for (const text of texts)
    for (const line of text.split("\n")) {
      const l = line.trim();
      if (
        /^(copyright\s|\(c\)\s|©)/i.test(l) &&
        (/\d{4}/.test(l) || /^copyright\s/i.test(l)) &&
        !/You must retain|this (license|notice)|^copyright\s(and|or|to)\b/i.test(
          l,
        ) &&
        !/^copyright (notice|holder|owner|license)/i.test(l) &&
        !/\[(yyyy|year)\]|<year>|\{yyyy\}/i.test(l)
      )
        lines.add(l.replace(/\s+/g, " "));
    }
  return [...lines];
}
export async function licenceFiles(
  directory: string,
): Promise<{ files: string[]; texts: string[] }> {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((e) => e.isFile() && licenceFile.test(e.name))
    .map((e) => e.name)
    .sort();
  const texts = [];
  for (const f of files) texts.push(await readFile(join(directory, f), "utf8"));
  return { files, texts };
}

/** Every package the published tarball's production install contains. */
export async function dependencies(): Promise<Component[]> {
  const lock = JSON.parse(
    await readFile(join(root, "package-lock.json"), "utf8"),
  ) as Lockfile;
  const out: Component[] = [];
  const direct = lock.packages[""]!;
  const perPlatform = new Map<string, [path: string, entry: LockEntry][]>();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev || entry.link) continue;
    if (entry.os) {
      // One program built for several platforms, of which npm installs one.
      const name = path.replace("node_modules/", "");
      if (!Object.hasOwn(direct.optionalDependencies ?? {}, name)) continue;
      const family = name.replace(`-${entry.os[0]}-${entry.cpu?.[0]}`, "");
      perPlatform.set(family, [
        ...(perPlatform.get(family) ?? []),
        [path, entry],
      ]);
      continue;
    }
    const directory = join(root, path);
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    ) as PackageJson;
    const { files, texts } = await licenceFiles(directory);
    out.push({
      name: pkg.name,
      version: pkg.version,
      shipped:
        entry.optional || entry.devOptional
          ? "optional dependency"
          : "dependency",
      direct:
        Object.hasOwn(lock.packages[""]!.dependencies ?? {}, pkg.name) ||
        Object.hasOwn(lock.packages[""]!.optionalDependencies ?? {}, pkg.name),
      declared: declaredLicence(pkg),
      files,
      texts,
      source: sourceUrl(pkg),
      location: path,
    });
  }
  for (const [family, builds] of perPlatform)
    out.push(await platformBuilds(family, builds));
  return out;
}

/**
 * One component for a program's builds: the same release under the same
 * licence, whose texts are read from the build installed here.
 */
async function platformBuilds(
  family: string,
  builds: [path: string, entry: LockEntry][],
): Promise<Component> {
  const here = builds.find(([path]) => existsSync(join(root, path)));
  if (!here) throw Error(`No build of ${family} is installed on this platform`);
  for (const [path, { version, license }] of builds)
    if (version !== here[1].version || license !== here[1].license)
      throw Error(`${path} is another release or licence than ${here[0]}`);
  const directory = join(root, here[0]);
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ) as PackageJson;
  const platforms = builds.map(([, { os, cpu }]) => `${os![0]}-${cpu![0]}`);
  return {
    name: `${family}-*`,
    version: pkg.version,
    shipped: "optional dependency",
    direct: true,
    declared: declaredLicence(pkg),
    ...(await licenceFiles(directory)),
    source: sourceUrl(pkg),
    location: `node_modules/${family}-*`,
    note: `a program; npm installs the one for the user's platform (${platforms.join(", ")})`,
  };
}

/** Code of a development dependency that a build step writes into dist/. */
export async function bundledInDist(): Promise<Component[]> {
  const directory = join(root, "node_modules/typescript-native");
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ) as PackageJson;
  return [
    {
      name: `${pkg.name} (API client)`,
      version: pkg.version,
      shipped: "bundled in dist",
      direct: false,
      declared: declaredLicence(pkg),
      ...(await licenceFiles(directory)),
      source: sourceUrl(pkg),
      location: "dist/typescript-native",
      note: "bundled into dist/typescript-native/api.js by scripts/native-client.mjs",
    },
  ];
}

/**
 * Code a build tool writes into dist-web itself, by the virtual module id the
 * bundler gives it ("\0" prefix stripped). Each rule names the project the
 * code comes from and, when that project is vendored inside another package,
 * the host whose LICENSE.md carries its licence. A virtual module matching no
 * rule is reported as unattributed and fails the licence test.
 */
export const injectedOrigins: InjectedOrigin[] = [
  {
    test: (id) => id === "commonjsHelpers.js" || /\?commonjs-[a-z-]+$/.test(id),
    origin: "@rollup/plugin-commonjs",
    host: "vite",
    what: "CommonJS interop helpers and module wrappers",
  },
  {
    test: (id) =>
      /^vite\/(modulepreload-polyfill|preload-helper)(\.js)?$/.test(id),
    origin: "vite",
    what: "module preload code",
  },
];
/** A package's own licence: the part of LICENSE.md before its bundled-dependency notices. */
export async function ownLicence(
  directory: string,
): Promise<{ files: string[]; texts: string[] }> {
  const { files, texts } = await licenceFiles(directory);
  return {
    files,
    texts: texts.map(
      (t) => t.split(/\n#+ Licenses of bundled dependencies/i)[0]!,
    ),
  };
}
/** A project vendored inside `host`, from the host's LICENSE.md bundled-dependency section. */
export async function vendoredInside(
  host: string,
  name: string,
): Promise<Omit<Component, "shipped" | "direct">> {
  const directory = join(root, "node_modules", host);
  const hostPkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ) as PackageJson;
  const text = await readFile(join(directory, "LICENSE.md"), "utf8");
  const section = text.split(/\n-{5,}\n/).find((part) => {
    const heading = /^## (.+)$/m.exec(part)?.[1] ?? "";
    return heading.split(/,\s*/).includes(name);
  });
  if (!section) throw Error(`${host}/LICENSE.md has no section for ${name}`);
  const licence = section
    .split("\n")
    .filter((l) => l.startsWith(">"))
    .map((l) => l.replace(/^> ?/, ""))
    .join("\n");
  return {
    name,
    version:
      hostPkg.devDependencies?.[name] ??
      hostPkg.dependencies?.[name] ??
      `bundled in ${host}`,
    declared: /^License: (.+)$/m.exec(section)?.[1] ?? null,
    files: [`${host}/LICENSE.md (section "${/^## (.+)$/m.exec(section)![1]}")`],
    texts: [licence],
    source: /^Repository: (.+)$/m.exec(section)?.[1] ?? null,
    location: `node_modules/${host} (vendored inside ${host}@${hostPkg.version})`,
  };
}
