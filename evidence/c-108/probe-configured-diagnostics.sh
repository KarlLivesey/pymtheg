#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run on the pinned dev server against the scratch prepared by reproduce.sh.
set -euo pipefail

probe=$(realpath "${1:?Usage: probe-configured-diagnostics.sh PREPARED_SCRATCH INDEX_SCIP}")
index=$(realpath "${2:?Usage: probe-configured-diagnostics.sh PREPARED_SCRATCH INDEX_SCIP}")
client="$(dirname "$(realpath "$0")")/configured-diagnostics.mjs"
node_binary=$(command -v node)
source="$probe/checkout"
[[ $(cat "$probe/check-backend-pair-all-inputs.exit") == 0 ]]
[[ $(cat "$probe/check-default-prepared.exit") == 101 ]]
rustc=$(rustup which --toolchain stable rustc)
cargo=$(rustup which --toolchain stable cargo)
[[ $("$rustc" -vV | awk '/^commit-hash:/ {print $2}') == 20ddd01716a87c0fcf06ae4752d85a4abc15bcdf ]]
[[ $("$cargo" -vV | awk '/^commit-hash:/ {print $2}') == 3acc79c0c841844675bc53a605922dbfc441e750 ]]
sysroot=$("$rustc" --print sysroot)
rust_src=$(find "$probe/rust-release" -type d -path '*/rustlib/src/rust/library')
analyzer=$(find "$probe/rust-release" -maxdepth 5 -type f -path '*/bin/rust-analyzer')
[[ -f "$rust_src/core/Cargo.toml" ]]
[[ $(env LD_LIBRARY_PATH="$sysroot/lib" "$analyzer" --version) == 'rust-analyzer 1.100.1 (20ddd01 2026-11-25)' ]]
mapfile -t v8_caches < <(find "$probe/target" -maxdepth 12 -type f -path '*/v8-prebuilt/11.9.7/*/include/v8.h')
[[ "${#v8_caches[@]}" == 1 ]]
v8="${v8_caches[0]%/include/v8.h}"
[[ -f "$v8/include/v8.h" && -f "$v8/lib/libv8.a" ]]
out=$(mktemp -d "$probe/analyzer-diagnostics.XXXXXXXX")
mkdir "$out/bin"
cat > "$out/bin/cargo" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >> "$WASMER_CARGO_TRACE"
printf '\n' >> "$WASMER_CARGO_TRACE"
set +e
"$WASMER_REAL_CARGO" "$@"
status=$?
printf '%s\t%s\n' "${1:-}" "$status" >> "$WASMER_CARGO_TRACE.status"
exit "$status"
SH
chmod +x "$out/bin/cargo"
cat > "$out/analyzer.json" <<'JSON'
{"cargo":{"features":["wasmer-bin-fuzz/cranelift","wasmer-bin-fuzz/singlepass"],"noDefaultFeatures":false,"allTargets":true,"target":"x86_64-unknown-linux-gnu","buildScripts":{"enable":true},"sysroot":"discover"},"procMacro":{"enable":true},"cfg":{"setTest":true}}
JSON
cd "$source"
verify_inputs() {
  [[ $(git rev-parse HEAD) == b18eb1c480f313708b1b3b350d8cb81e71242993 ]]
  [[ $(sha256sum Cargo.lock | cut -d' ' -f1) == 905c4e50fb485c866dcecb7ec4759008bdd0073ad7f8c43ba7b36d383a4c46e7 ]]
  [[ -z $(git status --porcelain) ]]
  local path revision
  while read -r path revision; do
    [[ $(git -C "$path" rev-parse HEAD) == "$revision" ]]
    [[ -z $(git -C "$path" status --porcelain) ]]
  done <<'INPUTS'
lib/napi 2dc61a15c253395f38862342d0688b71ac101d15
tests/wast/spec 67c8b9dc32c47d61c05a1681df349d01c85fa8ff
wasmer-test-files 971a7c43b49f9aac53628f833e4b6db0c8d006c4
INPUTS
}
verify_inputs
started=$(date +%s)
set +e
timeout --signal=INT --kill-after=20s 3600s unshare --user --map-root-user --net -- env -i \
  HOME="$HOME" PATH="$out/bin:$(dirname "$rustc"):/usr/bin:/bin" TMPDIR="$out" \
  CARGO="$out/bin/cargo" RUSTC="$rustc" RUST_SRC_PATH="$rust_src" \
  CARGO_HOME="$probe/cargo" CARGO_TARGET_DIR="$probe/target" CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4 \
  WASMER_REAL_CARGO="$cargo" WASMER_CARGO_TRACE="$out/cargo.args" \
  NAPI_V8_INCLUDE_DIR="$v8/include" NAPI_V8_LIBRARY="$v8/lib/libv8.a" \
  LLVM_SYS_231_PREFIX="$probe/llvm-host" LD_LIBRARY_PATH="$sysroot/lib" \
  RA_LOG=project_model::build_scripts=info,load_cargo=info \
  "$node_binary" "$client" "$analyzer" "$source" "$out/analyzer.json" "$index" "$out" \
  > "$out/diagnostics.out" 2> "$out/diagnostics.err"
rc=$?
set -e
printf '%s\n' "$rc" >"$out/diagnostics.exit"
printf 'Configured diagnostics exit %s after %s seconds\n' "$rc" "$(($(date +%s) - started))"
if [[ -f "$out/summary.json" ]]; then cat "$out/summary.json"; fi
awk -F '\t' '$1=="metadata" || $1=="check" {printf "%s exit %s\n",$1,$2}' "$out/cargo.args.status"
printf 'Cargo invocations %s, mentioning both features %s\n' \
  "$(wc -l < "$out/cargo.args")" \
  "$(awk '/wasmer-bin-fuzz\/cranelift/ && /wasmer-bin-fuzz\/singlepass/ {n++} END {print n+0}' "$out/cargo.args")"
if [[ "$rc" != 0 ]]; then
  tail -8 "$out/diagnostics.err" | sed "s|$probe|<scratch>|g; s|$HOME|<home>|g"
fi
verify_inputs
exit "$rc"
