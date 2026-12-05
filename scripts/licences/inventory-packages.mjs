// SPDX-License-Identifier: MIT
// Installed package metadata: declared licences, licence files, copyrights
// and the production dependency tree.

import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const licenceFile =
  /^(LICEN[CS]E|COPYING|NOTICE|UNLICENSE|ThirdPartyNotice(Text)?|CopyrightNotice)([._-].*)?$/i;
/** Files that carry notices rather than a licence grant. */
export const noticeFile = /^(NOTICE|ThirdPartyNotice|CopyrightNotice)/i;

export function declaredLicence(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string")
    return pkg.license.type;
  if (Array.isArray(pkg.licenses))
    return pkg.licenses
      .map((l) => (typeof l === "string" ? l : l.type))
      .join(" OR ");
  return null;
}
export function sourceUrl(pkg) {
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
export function copyrights(texts) {
  const lines = new Set();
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
export async function licenceFiles(directory) {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((e) => e.isFile() && licenceFile.test(e.name))
    .map((e) => e.name)
    .sort();
  const texts = [];
  for (const f of files) texts.push(await readFile(join(directory, f), "utf8"));
  return { files, texts };
}

/** Every package the published tarball's production install contains. */
export async function dependencies() {
  const lock = JSON.parse(
    await readFile(join(root, "package-lock.json"), "utf8"),
  );
  const out = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev || entry.link) continue;
    const directory = join(root, path);
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const { files, texts } = await licenceFiles(directory);
    out.push({
      name: pkg.name,
      version: pkg.version,
      shipped:
        entry.optional || entry.devOptional
          ? "optional dependency"
          : "dependency",
      direct:
        Object.hasOwn(lock.packages[""].dependencies ?? {}, pkg.name) ||
        Object.hasOwn(lock.packages[""].optionalDependencies ?? {}, pkg.name),
      declared: declaredLicence(pkg),
      files,
      texts,
      source: sourceUrl(pkg),
      location: path,
    });
  }
  return out;
}

/**
 * Code a build tool writes into dist-web itself, by the virtual module id the
 * bundler gives it ("\0" prefix stripped). Each rule names the project the
 * code comes from and, when that project is vendored inside another package,
 * the host whose LICENSE.md carries its licence. A virtual module matching no
 * rule is reported as unattributed and fails the licence test.
 */
export const injectedOrigins = [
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
export async function ownLicence(directory) {
  const { files, texts } = await licenceFiles(directory);
  return {
    files,
    texts: texts.map(
      (t) => t.split(/\n#+ Licenses of bundled dependencies/i)[0],
    ),
  };
}
/** A project vendored inside `host`, from the host's LICENSE.md bundled-dependency section. */
export async function vendoredInside(host, name) {
  const directory = join(root, "node_modules", host);
  const hostPkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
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
    files: [`${host}/LICENSE.md (section "${/^## (.+)$/m.exec(section)[1]}")`],
    texts: [licence],
    source: /^Repository: (.+)$/m.exec(section)?.[1] ?? null,
    location: `node_modules/${host} (vendored inside ${host}@${hostPkg.version})`,
  };
}
