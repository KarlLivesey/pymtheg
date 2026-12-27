// SPDX-License-Identifier: MIT
// The projects the code-link and plan-version tests copy: set up once per
// test file, each test working on its own copy.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { promisify } from "node:util";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import { executeGraph } from "../dist/graph/commands.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  readStoreDocument,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeDocumentPaths,
} from "../dist/architecture/store.js";

export const run = promisify(execFile);
export const cli = join(import.meta.dirname, "..", "dist", "cli", "main.js");
export const pym = async (cwd: string, ...args: string[]) => {
  try {
    const { stdout } = await run(process.execPath, [cli, ...args], { cwd });
    return { code: 0, stdout };
  } catch (error) {
    const failed = error as { code?: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
};
let tick = 0;
export const writer = {
  origin: { machine: "machine-1", actor: "actor-1", author: "Link Tester" },
  now: () => new Date(Date.UTC(2026, 10, 15, 12, 0, tick++)).toISOString(),
};
export const goSource = `package gopkg

// Save writes.
func Save(x int) int {
	return x + 1
}

type Repo struct{}

func (r *Repo) Load() int { return Save(1) }
`;
export const rustSource = `pub struct Index;
impl Index {
    pub fn lookup(&self, k: u32) -> u32 {
        k * 2
    }
}
fn helper() {}
`;
export const tsSource = `export function start(n: number): number {
  return n + 1;
}
export class Index {}
function inner() { return start(2); }
`;
/**
 * Projects are set up once per file and copied for each test: the stores keep
 * paths relative to the root, so a copy is fresh at its new path. The copy
 * gets the trust answer `init` records for a new checkout (source only).
 */
export const templates = new Map<string, Promise<string>>();
after(async () => {
  for (const made of templates.values())
    await rm(await made, { recursive: true, force: true });
});
export async function copyOf(
  name: string,
  make: () => Promise<string>,
): Promise<string> {
  if (!templates.has(name)) templates.set(name, make());
  const root = await mkdtemp(join(tmpdir(), `pym-code-links-${name}-`));
  await cp(await templates.get(name)!, root, { recursive: true });
  await writeLocalTrust(root, "source-only");
  return root;
}
export async function initialized(
  write: (root: string) => Promise<void>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pym-code-links-template-"));
  await write(root);
  const init = await pym(root, "init", ".", "--format", "json");
  assert.equal(init.code, 0, init.stdout + init.stderr);
  return root;
}
/** The Go, Rust and TypeScript project, initialised and indexed. */
export const project = () =>
  copyOf("mixed", async () => {
    const root = await initialized(async (root) => {
      await mkdir(join(root, "gopkg"));
      await mkdir(join(root, "rs", "src"), { recursive: true });
      await mkdir(join(root, "ts"));
      await writeFile(
        join(root, "go.mod"),
        "module example.com/demo\n\ngo 1.22\n",
      );
      await writeFile(join(root, "gopkg", "store.go"), goSource);
      await writeFile(
        join(root, "rs", "Cargo.toml"),
        '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      await writeFile(join(root, "rs", "src", "lib.rs"), rustSource);
      await writeFile(join(root, "ts", "app.ts"), tsSource);
    });
    const index = await executeGraph({ command: "index", root });
    assert.equal(index.sync.complete, true);
    return root;
  });
/** Starts v1 with A and B, in a plan of one document that defines A twice. */
export async function planDefinedTwice(root: string) {
  const at = { root, writer };
  await changePlanVersion({
    ...at,
    source: "test",
    action: "start",
    id: "v1",
    items: [
      { item: "A", title: "A" },
      { item: "B", title: "B" },
    ],
  });
  const store = await openArchitectureStore(root, { writer });
  try {
    const head = storeActiveRevisionId(store)!;
    await saveStoreCheckpoint(store, "Repeated A", "test", [
      ...storeDocumentPaths(store, head)
        .filter((path) => !path.startsWith("architecture/plan"))
        .map((path) => readStoreDocument(store, head, path)),
      {
        path: "architecture/plan.json",
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            { ...newPlanItem("A"), title: "A" },
            { ...newPlanItem("B"), title: "B" },
            {
              ...newPlanItem("A"),
              title: "A again",
              links: [{ kind: "depends-on", target: "plan:B" }],
            },
          ],
        }),
      },
    ]);
  } finally {
    closeArchitectureStore(store);
  }
}
export const byIdentity = <
  Row extends { link: { symbol: { identity: string } } },
>(
  list: { links: readonly Row[] },
  identity: string,
) => list.links.find((r) => r.link.symbol.identity === identity);
