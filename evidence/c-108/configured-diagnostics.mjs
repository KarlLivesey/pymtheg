// SPDX-License-Identifier: MIT
// Usage: node configured-diagnostics.mjs ANALYZER PROJECT SETTINGS SCIP_OR_PATHS_JSON OUTPUT_DIR
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readScip } from "../c-19/scip.mjs";

const [analyzer, projectPath, settingsPath, input, output] = process.argv.slice(2);
assert(analyzer && projectPath && settingsPath && input && output);
const project = resolve(projectPath);
const rootUri = pathToFileURL(project).href;
const folders = [{ uri: rootUri, name: "diagnostics" }];
const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
const paths = input.endsWith(".scip")
  ? readScip(input).documents.map(({ path }) => path)
  : JSON.parse(readFileSync(input, "utf8"));
assert(paths.length > 0 && new Set(paths).size === paths.length);
for (const path of paths) {
  assert(path && !path.includes("\\") && !path.split("/").some((part) => !part || part === "." || part === ".."));
}
paths.sort();

const child = spawn(analyzer, [], { cwd: project, stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (data) => appendFileSync(join(output, "lsp.err"), data));
const stopped = once(child, "exit");
const pending = new Map();
const states = [];
let resolveReady;
const ready = new Promise((resolve) => { resolveReady = resolve; });
let nextId = 1;

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
  child.stdin.write(body);
}

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

function incoming(message) {
  if (message.id !== undefined && message.method) {
    let result = null;
    if (message.method === "workspace/configuration") result = message.params.items.map(() => settings);
    if (message.method === "workspace/workspaceFolders") result = folders;
    send({ id: message.id, result });
  } else if (message.id !== undefined) {
    const waiter = pending.get(message.id);
    assert(waiter, "unexpected LSP response");
    pending.delete(message.id);
    if (message.error) waiter.reject(Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  } else if (message.method === "experimental/serverStatus") {
    const { quiescent, health } = message.params;
    states.push({ quiescent, health });
    if (quiescent && states.some((status) => !status.quiescent)) resolveReady();
  }
}

let buffer = Buffer.alloc(0);
child.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (let end; (end = buffer.indexOf("\r\n\r\n")) !== -1;) {
    const length = Number(/content-length:\s*(\d+)/i.exec(buffer.toString("ascii", 0, end))?.[1]);
    assert(Number.isInteger(length) && length >= 0 && length <= 64 * 1024 * 1024);
    if (buffer.length < end + 4 + length) break;
    const message = JSON.parse(buffer.toString("utf8", end + 4, end + 4 + length));
    buffer = buffer.subarray(end + 4 + length);
    incoming(message);
  }
});

const whileRunning = (work) => Promise.race([
  work,
  stopped.then(([code, signal]) => { throw Error(`rust-analyzer exited during scan (${code ?? signal})`); }),
]);

async function scan() {
  const initialized = await request("initialize", {
    processId: process.pid,
    rootUri,
    workspaceFolders: folders,
    capabilities: {
      workspace: { workspaceFolders: true, configuration: true },
      textDocument: { diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true } },
      experimental: { serverStatusNotification: true },
    },
    initializationOptions: settings,
  });
  assert(initialized.capabilities.diagnosticProvider);
  send({ method: "initialized", params: {} });
  await ready;
  const checked = new Set();
  const codes = {};
  const macroErrors = new Set();
  let offset = 0;
  const completed = join(output, "reports.jsonl");
  async function worker() {
    for (let path; (path = paths[offset++]) !== undefined;) {
      const uri = pathToFileURL(join(project, path)).href;
      const report = await request("textDocument/diagnostic", { textDocument: { uri } });
      assert.equal(report.kind, "full");
      if (report.resultId === "rust-analyzer") checked.add(path);
      appendFileSync(completed, `${JSON.stringify({ path, report })}\n`);
      const documents = [[uri, report], ...Object.entries(report.relatedDocuments ?? {})];
      for (const [document, diagnostics] of documents) {
        for (const diagnostic of diagnostics.items ?? []) {
          const code = String(diagnostic.code ?? "unknown");
          if (document === uri) codes[code] = (codes[code] ?? 0) + 1;
          if (code === "macro-error" && /proc[- ]macro/i.test(diagnostic.message)) {
            macroErrors.add(JSON.stringify([document, diagnostic.range, diagnostic.message]));
          }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return {
    features: settings.cargo.features,
    quiescence: states,
    requested: paths.length,
    analyzed: checked.size,
    missing: paths.filter((path) => !checked.has(path)),
    reportedDiagnosticCodes: codes,
    procMacroErrors: macroErrors.size,
  };
}

try {
  const summary = await whileRunning(scan());
  await whileRunning(request("shutdown", null));
  send({ method: "exit" });
  assert.deepEqual(await stopped, [0, null]);
  writeFileSync(join(output, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary));
} finally {
  child.stdin.end();
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
