#!/usr/bin/env bash
# Release trial step: the dependency question at `pymtheg init`, end to end
# on a terminal, on mdBook (Rust and JavaScript), with an empty crate cache.
# Answers "t" (temp copy) for Rust and "n" for TypeScript, then runs a
# non-interactive `graph index` and checks what was fetched.
#   evidence/usage-cli-mcp/init-dependencies.sh <pymtheg command> <scratch dir>
# Needs git, python3, cargo and network access. Prints PASS/FAIL per check.
set -u
PYMTHEG=$1; S=$2; HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$S" && cd "$S" || exit 2
export PYMTHEG_CONFIG_HOME=$S/config PYMTHEG_CACHE_HOME=$S/cache CARGO_HOME=$S/cargo
if [ ! -d mdbook/.git ]; then
  git init -q mdbook && git -C mdbook fetch -q --depth 1 https://github.com/rust-lang/mdBook.git 7f307f5e845284f41adeaf7f18f4783f7711343c && git -C mdbook checkout -q FETCH_HEAD
fi
cd mdbook && rm -rf .pymtheg
python3 -I "$HERE/ttyrun.py" "t,n" $PYMTHEG init --trust > "$S/init.out" 2>&1
python3 - "$S/init.out" <<'PY'
import sys
out = open(sys.argv[1], errors="replace").read()
def check(name, ok): print(("PASS" if ok else "FAIL"), name)
check("Rust question names the missing crates", "These rust packages aren't downloaded:" in out)
check("Rust question offers yes, temp copy and no", all(s in out for s in ["[y] yes, run `cargo fetch`", "[t] temp copy", "[n] no"]))
check("TypeScript question follows, without a temp copy", "These typescript packages aren't downloaded:" in out and "temp copy: not available" in out)
check("init finishes", "Initialized mdbook" in out)
PY
$PYMTHEG graph index --json < /dev/null 2>/dev/null > "$S/index.json"
python3 - "$S/index.json" "$CARGO_HOME" <<'PY'
import glob, json, sys
r = json.load(open(sys.argv[1]))
def check(name, ok): print(("PASS" if ok else "FAIL"), name)
rust = [g for g in r.get("dependencies", []) if g["language"] == "rust" and g["directory"] == "."]
check("temp copy fetched the workspace's crates (none missing at the root)", not rust)
check("crates are in the crate cache", len(glob.glob(sys.argv[2] + "/registry/cache/*/*.crate")) > 200)
root_fail = [w for w in r["warnings"] if w["code"] == "dependency-fetch-failed" and w["files"] == ["Cargo.toml"]]
check("no failed fetch for the root workspace", not root_fail)
check("TypeScript still listed as not downloaded (answered no)", any(g["language"] == "typescript" for g in r.get("dependencies", [])))
PY
