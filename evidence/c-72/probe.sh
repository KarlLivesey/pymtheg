#!/usr/bin/env bash
# Run through pymtheg-dev from the Pymtheg checkout.
set -euo pipefail
pin=41d7b34f69fa530d30439516dced774eedebcd02
study=$(mktemp -d "$PYM_SCRATCH/c72.XXXXXXXX")
printf 'Scratch subdirectory %s\n' "${study##*/}"
mkdir "$study/embassy"
curl --fail --silent --show-error --location --max-time 60 \
  "https://codeload.github.com/embassy-rs/embassy/tar.gz/$pin" |
  tar -xz --strip-components=1 -C "$study/embassy"

# Ask the installed compiler outside Embassy so its rust-toolchain.toml
# cannot select or install another toolchain.
export RUSTUP_AUTO_INSTALL=0
sysroot=$(rustc --print sysroot)
if [[ $(basename "$(dirname "$sysroot")") == toolchains ]]; then
  export RUSTUP_TOOLCHAIN=${sysroot##*/}
else
  export RUSTUP_TOOLCHAIN=$sysroot
fi
rustc --version
cargo --version
rust-analyzer --version
host=$(rustc -vV | awk '/^host: / {print $2}')
if [[ ! -d $sysroot/lib/rustlib/src/rust/library ]]; then
  printf 'rust-src missing in the pinned toolchain\n'
fi

cache=${CARGO_HOME:-$HOME/.cargo}
export CARGO_NET_OFFLINE=true CARGO_TERM_COLOR=never
export CARGO_HOME=$study/cargo-home
mkdir -p "$CARGO_HOME/registry" "$CARGO_HOME/git"
for name in config config.toml registry/index; do
  if [[ -e $cache/$name ]]; then
    cp -a --reflink=auto "$cache/$name" "$CARGO_HOME/$name"
  fi
done
for name in registry/cache git/db; do
  if [[ -d $cache/$name ]]; then
    ln -s "$cache/$name" "$CARGO_HOME/$name"
  fi
done
cat > "$study/analyzer.json" <<'JSON'
{"cargo":{"features":[],"noDefaultFeatures":false,"allTargets":true,"buildScripts":{"enable":true},"sysroot":"discover"},"procMacro":{"enable":true},"cfg":{"setTest":true}}
JSON

probe() (
  label=$1
  directory=$2
  out=$study/$label
  mkdir "$out"
  export CARGO_TARGET_DIR=$out/target
  cd "$study/embassy/$directory"
  printf '\n%s\n' "$directory"
  if RUSTC_BOOTSTRAP=1 timeout 20s cargo -Zunstable-options config get \
      --format json-value build.target > "$out/config" 2> "$out/config.err"; then
    target=$(python3 -c 'import json,sys; value=json.load(sys.stdin); assert isinstance(value,str); print(value)' < "$out/config")
  elif grep -q 'is not set' "$out/config.err"; then
    target=$host
  else
    printf 'Unable to verify build.target (details in scratch)\n'
    return
  fi
  printf 'effective target %s\n' "$target"
  target_ready=no
  if compgen -G "$sysroot/lib/rustlib/$target/lib/libcore-*.rlib" >/dev/null; then
    target_ready=yes
  fi
  printf 'pinned target libcore present: %s\n' "$target_ready"
  if timeout 45s cargo metadata --format-version 1 --offline --filter-platform "$target" \
      > "$out/metadata.json" 2> "$out/metadata.err"; then
    python3 - "$study/embassy" "$out/metadata.json" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
metadata = json.loads(Path(sys.argv[2]).read_text())
print('workspace root', Path(metadata['workspace_root']).relative_to(root))
print('resolved package graph:', metadata.get('resolve') is not None)
for pkg in metadata['packages']:
    manifest = Path(pkg['manifest_path'])
    if not manifest.is_relative_to(root):
        continue
    label = 'member' if pkg['id'] in metadata['workspace_members'] else 'checkout dependency'
    print(label, pkg['name'], manifest.relative_to(root))
    for target in pkg['targets']:
        print(' ', ','.join(target['kind']), Path(target['src_path']).relative_to(root),
              'required-features', target.get('required-features', []))
PY
  else
    status=$?
    printf 'offline metadata exit %s (details in scratch)\n' "$status"
    return
  fi
  if [[ $label == host && $target_ready == yes && -d $sysroot/lib/rustlib/src/rust/library ]]; then
    if timeout 90s rust-analyzer scip . --output "$out/index.scip" \
        --config-path "$study/analyzer.json" > "$out/scip.log" 2>&1; then
      printf 'SCIP bytes %s\n' "$(wc -c < "$out/index.scip")"
      printf 'SCIP exit alone does not establish route completeness\n'
    else
      printf 'SCIP exit %s (details in scratch)\n' "$?"
    fi
  fi
)

probe host cyw43-firmware
probe embedded examples/stm32n6-flashboot
