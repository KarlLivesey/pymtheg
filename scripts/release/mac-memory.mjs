// Temporary: see .github/workflows/mac-memory.yml.
import { spawn, spawnSync } from "node:child_process";
import { freemem, totalmem } from "node:os";
import { randomFillSync } from "node:crypto";
const mb = (n) => String(Math.round(n / 2 ** 20)).padStart(6);
const out = (c, ...a) => spawnSync(c, a, { encoding: "utf8" }).stdout;
if (process.argv[2]) {
  // Memory nobody can drop: filled with noise, touched again and again.
  const held = [];
  process.stdin.on("data", () => {
    for (let i = 0; i < 4; i++) held.push(randomFillSync(Buffer.allocUnsafeSlow(2 ** 28)));
    process.stdout.write("held\n");
  });
  setInterval(() => { for (const b of held) for (let i = 0; i < b.length; i += 16384) b[i]++; }, 500);
} else {
  const child = spawn(process.execPath, [process.argv[1], "hold"], { stdio: ["pipe", "pipe", "inherit"] });
  console.log("total", mb(totalmem()), process.version, out("vm_stat").split("\n")[0]);
  console.log("held GB | free, node available, free+file+purgeable | file, inactive, anonymous, compressor | level, swap");
  for (let gb = 0; gb <= 9; gb++) {
    if (gb) { child.stdin.write("x"); const ok = await Promise.race([new Promise((r) => child.stdout.once("data", () => r(true))), new Promise((r) => child.once("exit", () => r(false)))]); if (!ok) { console.log("ended at", gb); break; } }
    await new Promise((r) => setTimeout(r, 3000));
    const t = performance.now(), s = out("vm_stat"), ms = performance.now() - t, size = Number(/page size of (\d+)/.exec(s)[1]);
    const p = (name) => Number(new RegExp(`^"?${name}"?:\\s+(\\d+)`, "m").exec(s)[1]) * size;
    console.log(gb, "|", mb(freemem()), mb(process.availableMemory()), mb(p("Pages free") + p("File-backed pages") + p("Pages purgeable")), "|", mb(p("File-backed pages")), mb(p("Pages inactive")), mb(p("Anonymous pages")), mb(p("Pages occupied by compressor")), "|", out("sysctl", "-n", "kern.memorystatus_vm_pressure_level", "vm.swapusage").trim().replace(/\s+/g, " "), `| vm_stat ${ms.toFixed(0)} ms`);
  }
  child.kill("SIGKILL");
}
