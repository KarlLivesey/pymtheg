// Builds a measurement-only copy of coverage-export.mjs that also writes one
// JSON line per Rust link that does not earn Level 2 (RANK_DUMP=path).
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const [source, target] = process.argv.slice(2);
const dir = resolve(source, "..");
let text = readFileSync(source, "utf8");
text = text.replaceAll('from "./', `from "${dir}/`);
text = text.replace('import { createHash } from "node:crypto";',
  'import { createHash } from "node:crypto";\nimport { appendFileSync as __append } from "node:fs";');
const anchor = "        const library = externalIdentity(link, evidence, project, disposition);\n";
if (!text.includes(anchor)) throw Error("anchor missing");
text = text.replace(anchor, anchor + `        if (process.env.RANK_DUMP && link.module === "rust" && !(link.resolution === "resolved" || library?.level === 2)) {
          const where = location(source, link.range?.start);
          const candidates = link.resolution === "ambiguous" ? candidatesFor.all(row.id) : undefined;
          __append(process.env.RANK_DUMP, JSON.stringify({ repo: repo.id, file: file.path, line: where.line, code: where.code,
            kind: link.kind, resolution: link.resolution, targetName: link.targetName, scope, disposition,
            level: library?.level ?? null, gap: library?.gap ?? null, data: link.data ?? null,
            candidates: candidates?.map((c) => ({ file: c.file, name: c.name, kind: c.kind })) }) + "\\n");
        }
`);
writeFileSync(target, text);
