#!/usr/bin/env bash
# `pymtheg install` as a user, on a scratch HOME only: pack this tree, install
# the tarball globally into a scratch prefix, then run install/uninstall on a
# fresh HOME and on one with other servers configured. Ends by asking any
# agent CLI on PATH to list the servers in the written config.
# Usage: install-scratch-home.sh <scratch dir>
set -u
S=$1
mkdir -p "$S/pack" && rm -f "$S"/pack/*.tgz
npm pack --ignore-scripts --pack-destination "$S/pack" >/dev/null 2>&1
rm -rf "$S/prefix" && npm install --global --prefix "$S/prefix" "$S"/pack/*.tgz >/dev/null 2>&1
export PATH="$S/prefix/bin:$PATH"
agents=$(for a in claude codex gemini opencode cursor code; do command -v $a >/dev/null && echo $a; done)
step() { echo "\$ $*"; "$@" < /dev/null; echo "[rc $?]"; }

echo "## fresh HOME"
export HOME="$S/home-fresh" XDG_CONFIG_HOME="$S/home-fresh/.config"
rm -rf "$HOME" && mkdir -p "$HOME/.claude" "$HOME/.codex"
step pymtheg install -y
step pymtheg install -y
find "$HOME" -type f | sed "s|$HOME|~|" | sort

echo "## HOME with other servers"
export HOME="$S/home-other" XDG_CONFIG_HOME="$S/home-other/.config"
rm -rf "$HOME" && mkdir -p "$HOME/.codex" "$HOME/.gemini" "$HOME/.claude"
printf '{\n    "mcpServers": {\n        "other": { "command": "x", "args": [] }\n    },\n    "theme": "dark"\n}\n' > "$HOME/.claude.json"
printf '# mine\nmodel = "m"\n\n[mcp_servers.other]\ncommand = "x"\n\n[profiles.p]\nmodel = "n"\n' > "$HOME/.codex/config.toml"
cp "$HOME/.codex/config.toml" "$S/codex-before.toml"; cp "$HOME/.claude.json" "$S/claude-before.json"
step pymtheg install -t claude,codex,gemini -l global
echo "--- ~/.codex/config.toml"; cat "$HOME/.codex/config.toml"
echo "--- ~/.claude.json"; cat "$HOME/.claude.json"
step pymtheg install --refresh -l global
step pymtheg install --print-config codex
step pymtheg install --print-config opencode
# A scratch project the agent is opened in, initialised, with one local entry too.
P="$S/project" && rm -rf "$P" && mkdir -p "$P" && printf 'type Id = Nat;\n' > "$P/main.pym"
(cd "$P" && step pymtheg init . --name scratch --source-only && step pymtheg install -t claude -l local)
# Claude Code checks a server's health only in a folder it trusts (scratch HOME only).
python3 -c 'import json,sys; f=sys.argv[1]; d=json.load(open(f)); d.setdefault("projects",{})[sys.argv[2]]={"hasTrustDialogAccepted":True}; json.dump(d,open(f,"w"),indent=4)' "$HOME/.claude.json" "$P"
for a in $agents; do
  case $a in
    claude) (cd "$P" && step claude mcp list && step claude mcp get pymtheg) ;;
    codex) step codex mcp list ;;
    gemini) (cd "$P" && step gemini mcp list) ;;
  esac
done
(cd "$P" && step pymtheg uninstall && step pymtheg uninstall --yes && ls -a "$P" | tr '\n' ' ' && echo && cat "$P/.mcp.json")
cmp "$HOME/.codex/config.toml" "$S/codex-before.toml" && echo "codex config back to the original bytes"
python3 -c 'import json,sys; print("claude servers after uninstall:", list(json.load(open(sys.argv[1]))["mcpServers"]))' "$HOME/.claude.json"
echo "agent CLIs on PATH: ${agents:-none}"
