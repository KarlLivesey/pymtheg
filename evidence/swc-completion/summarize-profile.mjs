// summarize-profile.mjs: top self-time functions and the inclusive share of
// each Pymtheg frame (dist/graph) in one V8 CPU profile.
export function summarize(profile) {
  const lines = [];
  const console = { log: (...parts) => lines.push(parts.join(" ")) };

  const self = new Map();
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const counts = new Map();
  for (const sample of profile.samples) counts.set(sample, (counts.get(sample) ?? 0) + 1);
  for (const [nodeId, count] of counts) {
    const frame = byId.get(nodeId).callFrame;
    const key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + count);
  }
  const total = profile.samples.length;
  console.log(JSON.stringify({ samples: total }));
  for (const [key, count] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25))
    console.log((100 * count / total).toFixed(1).padStart(5), key);
  // Inclusive share of each Pymtheg frame (dist/graph): which product step
  // the compiler work runs under.
  const parent = new Map();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parent.set(child, node.id);
  const inclusive = new Map();
  for (const [nodeId, count] of counts) {
    const seen = new Set();
    for (let at = nodeId; at !== undefined; at = parent.get(at)) {
      const frame = byId.get(at).callFrame;
      if (!frame.url.includes("/dist/graph/")) continue;
      const key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      inclusive.set(key, (inclusive.get(key) ?? 0) + count);
    }
  }
  console.log("inclusive (Pymtheg frames)");
  for (const [key, count] of [...inclusive].sort((a, b) => b[1] - a[1]).slice(0, 25))
    console.log((100 * count / total).toFixed(1).padStart(5), key);
  
  return lines.join("\n");
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import("node:fs");
  console.log(summarize(JSON.parse(readFileSync(process.argv[2], "utf8"))));
}
