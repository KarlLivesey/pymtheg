#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run on the dev server with a fresh directory under $PYM_SCRATCH.
set -euo pipefail

phase=${1:?Usage: reproduce.sh PHASE SCRATCH_DIR}
probe=${2:?Usage: reproduce.sh PHASE SCRATCH_DIR}
parent=b18eb1c480f313708b1b3b350d8cb81e71242993
child=2dc61a15c253395f38862342d0688b71ac101d15
spec=67c8b9dc32c47d61c05a1681df349d01c85fa8ff
test_files=971a7c43b49f9aac53628f833e4b6db0c8d006c4
lock=905c4e50fb485c866dcecb7ec4759008bdd0073ad7f8c43ba7b36d383a4c46e7
target=x86_64-unknown-linux-gnu
v8_hash=54e19938a034ee77888b10cf27704b19e317dfbfe8f68d7a5f8ad8968fe731ba
llvm_hash=c3107384835f788768f614db610e87fba7077f125ca950eb02a78bab0a308065

cargo_binary=$(rustup which --toolchain stable cargo)
rustc_binary=$(rustup which --toolchain stable rustc)
revision() {
  "$1" --version --verbose | awk '/^commit-hash:/ {print $2}'
}
[[ $(revision "$cargo_binary") == 3acc79c0c841844675bc53a605922dbfc441e750 ]]
[[ $(revision "$rustc_binary") == 20ddd01716a87c0fcf06ae4752d85a4abc15bcdf ]]

checkout() {
  git init -q "$1"
  git -C "$1" -c core.hooksPath=/dev/null fetch -q --depth 1 --no-tags "$2" "$3"
  git -C "$1" -c core.hooksPath=/dev/null checkout -q --detach FETCH_HEAD
  [[ $(git -C "$1" rev-parse HEAD) == "$3" ]]
}

checkout_child() {
  local path=$1 pin=$2 path_key url
  [[ $(git -C "$source" ls-tree HEAD -- "$path") == "$(printf '160000 commit %s\t%s' "$pin" "$path")" ]]
  path_key=$(git -C "$source" config -f .gitmodules --get-regexp '^submodule\..*\.path$' |
    awk -v path="$path" '$2 == path {print $1}')
  url=$(git -C "$source" config -f .gitmodules --get "${path_key%.path}.url")
  [[ "$url" == https://github.com/* ]]
  checkout "$source/$path" "$url" "$pin"
}

if [[ "$phase" == prepare ]]; then
  mkdir "$probe"
  probe=$(realpath "$probe")
  source="$probe/checkout"
  checkout "$source" https://github.com/wasmerio/wasmer.git "$parent"
  checkout_child lib/napi "$child"
  mkdir "$probe/cargo"
else
  probe=$(realpath "$probe")
  source="$probe/checkout"
fi

cd "$source"
verify_inputs() {
  [[ $(git rev-parse HEAD) == "$parent" ]]
  [[ $(git -C lib/napi rev-parse HEAD) == "$child" ]]
  [[ $(sha256sum Cargo.lock | cut -d' ' -f1) == "$lock" ]]
  [[ -z $(git status --porcelain) ]]
  [[ -z $(git -C lib/napi status --porcelain) ]]
}
verify_spec() {
  [[ $(git -C tests/wast/spec rev-parse HEAD) == "$spec" ]]
  [[ -d tests/wast/spec/proposals/wide-arithmetic && -d tests/wast/spec/proposals/threads ]]
  [[ -z $(git -C tests/wast/spec status --porcelain) ]]
}
verify_test_files() {
  [[ $(git -C wasmer-test-files rev-parse HEAD) == "$test_files" ]]
  [[ -f wasmer-test-files/wasix/envvar.wasm && -f wasmer-test-files/wasix/stdin-hello.wasm ]]
  [[ -z $(git -C wasmer-test-files status --porcelain) ]]
}
verify_v8_archive() {
  [[ $(sha256sum "$probe/v8-linux-amd64.tar.xz" | cut -d' ' -f1) == "$v8_hash" ]]
}
verify_llvm() {
  [[ $("$probe/llvm-23.1.5/bin/llvm-config" --version) == 23.1.5 ]]
}
verify_inputs

case "$phase" in
prepare)
  cargo_env=(CARGO_HOME="$probe/cargo" RUSTC="$rustc_binary")
  env "${cargo_env[@]}" "$cargo_binary" metadata --offline --locked --no-deps \
    --format-version 1 >"$probe/no-deps.json"
  timeout --signal=INT --kill-after=15s 240s env "${cargo_env[@]}" CARGO_NET_OFFLINE=false \
    "$cargo_binary" fetch --locked --target "$target" >"$probe/fetch.out" 2>"$probe/fetch.err"
  env "${cargo_env[@]}" "$cargo_binary" metadata --offline --locked \
    --filter-platform "$target" --format-version 1 >"$probe/metadata.json"
  jq '{workspaceMembers:(.workspace_members|length), resolvedPackages:(.resolve.nodes|length)}' "$probe/metadata.json"
  ;;
prepare-spec)
  checkout_child tests/wast/spec "$spec"
  verify_spec
  ;;
prepare-v8)
  verify_spec
  mapfile -t caches < <(find "$probe/target" -maxdepth 10 -type d -path '*/v8-prebuilt/11.9.7/*')
  [[ "${#caches[@]}" == 1 ]]
  cache=${caches[0]}
  curl --fail --show-error --silent --location --proto '=https' --max-time 90 \
    https://github.com/wasmerio/v8-custom-builds/releases/download/11.9.7/v8-linux-amd64.tar.xz \
    --output "$probe/v8-linux-amd64.tar.xz"
  verify_v8_archive
  python3 - "$probe/v8-linux-amd64.tar.xz" "$cache" <<'PY'
import sys
import tarfile

with tarfile.open(sys.argv[1], "r:xz") as archive:
    archive.extractall(sys.argv[2], filter="data")
PY
  [[ -f "$cache/include/v8.h" && -f "$cache/lib/libv8.a" ]]
  ;;
prepare-llvm)
  archive="$probe/LLVM-23.1.5-Linux-X64.tar.zst"
  curl --fail --show-error --silent --location --proto '=https' --max-time 300 \
    https://github.com/llvm/llvm-project/releases/download/llvmorg-23.1.5/LLVM-23.1.5-Linux-X64.tar.zst \
    --output "$archive.partial"
  [[ $(sha256sum "$archive.partial" | cut -d' ' -f1) == "$llvm_hash" ]]
  mv "$archive.partial" "$archive"
  mkdir "$probe/llvm-23.1.5"
  nice -n 10 zstd --decompress --stdout --long=30 "$archive" |
    nice -n 10 tar --no-same-owner --no-same-permissions --strip-components=1 \
      -xf - -C "$probe/llvm-23.1.5"
  verify_llvm
  ;;
prepare-host-llvm)
  verify_llvm
  host="$probe/llvm-host"
  mkdir -p "$host/bin" "$host/lib"
  [[ $(sha256sum /usr/lib64/libzstd.so.1 | cut -d' ' -f1) == b7fd8fbde7517b7d0326ae690134b1adfa2c9456c073a01c9691eb8d0be2c9d3 ]]
  [[ $(sha256sum /usr/lib64/libxml2.so.2 | cut -d' ' -f1) == 8473a76caaed1e702f5c4f2dfac69b4aa92d2f18217edcf23c73214ea7750ab5 ]]
  ln -s /usr/lib64/libzstd.so.1 "$host/lib/libzstd.so"
  ln -s /usr/lib64/libxml2.so.2 "$host/lib/libxml2.so"
  cat >"$host/bin/llvm-config" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
host=$(cd "$(dirname "$0")/.." && pwd -P)
original="$host/../llvm-23.1.5/bin/llvm-config"
case " $* " in
  *" --system-libs "*)
    result=$("$original" "$@")
    [[ "$result" == '-lrt -ldl -lm -lz /usr/lib/x86_64-linux-gnu/libzstd.a -lxml2' ]]
    printf '%s %s %s\n' '-lrt -ldl -lm -lz' "$host/lib/libzstd.so" "$host/lib/libxml2.so"
    ;;
  *) exec "$original" "$@" ;;
esac
SH
  chmod +x "$host/bin/llvm-config"
  cat >"$host/smoke.c" <<'C'
#include <llvm-c/Core.h>

extern unsigned ZSTD_versionNumber(void);
extern void xmlInitParser(void);

int main(void) {
    LLVMContextRef context = LLVMContextCreate();
    LLVMModuleRef module = LLVMModuleCreateWithNameInContext("probe", context);
    xmlInitParser();
    unsigned version = ZSTD_versionNumber();
    LLVMDisposeModule(module);
    LLVMContextDispose(context);
    return version == 10600 ? 0 : 1;
}
C
  llvm_config="$host/bin/llvm-config"
  read -r -a cflags <<< "$("$llvm_config" --cflags)"
  read -r -a ldflags <<< "$("$llvm_config" --ldflags)"
  read -r -a libraries <<< "$("$llvm_config" --link-static --libs core)"
  read -r -a system_libraries <<< "$("$llvm_config" --link-static --system-libs)"
  cc "${cflags[@]}" "$host/smoke.c" "${ldflags[@]}" "${libraries[@]}" \
    "${system_libraries[@]}" -lstdc++ -o "$host/smoke"
  unshare --user --map-root-user --net -- "$host/smoke"
  ;;
prepare-all-targets)
  verify_spec
  timeout --signal=INT --kill-after=15s 240s env CARGO_HOME="$probe/cargo" \
    RUSTC="$rustc_binary" CARGO_NET_OFFLINE=false "$cargo_binary" fetch --locked \
    >"$probe/fetch-all-targets.out" 2>"$probe/fetch-all-targets.err"
  ;;
prepare-test-files)
  checkout_child wasmer-test-files "$test_files"
  verify_test_files
  ;;
check|check-spec|check-v8|check-llvm|check-host-llvm|check-all-targets|check-default-member|check-backend|check-backend-pair|check-backend-pair-all-inputs|check-default-prepared)
  [[ -s "$probe/metadata.json" ]]
  if [[ "$phase" != check ]]; then verify_spec; fi
  if [[ "$phase" != check && "$phase" != check-spec ]]; then verify_v8_archive; fi
  native_env=()
  if [[ "$phase" == check-llvm ]]; then
    verify_llvm
    native_env=(LLVM_SYS_231_PREFIX="$probe/llvm-23.1.5")
  fi
  if [[ "$phase" == check-host-llvm || "$phase" == check-all-targets ||
        "$phase" == check-default-* || "$phase" == check-backend* ]]; then
    [[ -x "$probe/llvm-host/smoke" ]]
    unshare --user --map-root-user --net -- "$probe/llvm-host/smoke"
    native_env=(LLVM_SYS_231_PREFIX="$probe/llvm-host")
  fi
  selection=(--workspace)
  case "$phase" in
    check-default-member) selection=() ;;
    check-backend) selection+=(--features wasmer-bin-fuzz/cranelift) ;;
    check-backend-pair*) selection+=(--features wasmer-bin-fuzz/cranelift,wasmer-bin-fuzz/singlepass) ;;
  esac
  if [[ "$phase" == check-backend-pair-all-inputs || "$phase" == check-default-prepared ]]; then verify_test_files; fi
  set +e
  timeout --signal=INT --kill-after=20s 900s unshare --user --map-root-user --net -- env -i \
    HOME="$HOME" PATH="$(dirname "$cargo_binary"):/usr/bin:/bin" TMPDIR="$probe" \
    CARGO_HOME="$probe/cargo" CARGO_TARGET_DIR="$probe/target" CARGO_NET_OFFLINE=true \
    RUSTC="$rustc_binary" "${native_env[@]}" "$cargo_binary" check "${selection[@]}" --offline --locked --all-targets \
    --target "$target" --jobs 4 >"$probe/$phase.out" 2>"$probe/$phase.err"
  result=$?
  set -e
  printf '%s\n' "$result" >"$probe/$phase.exit"
  if [[ "$phase" != check ]]; then verify_spec; fi
  if [[ "$phase" == check-backend-pair-all-inputs || "$phase" == check-default-prepared ]]; then verify_test_files; fi
  verify_inputs
  exit "$result"
  ;;
*) exit 2 ;;
esac

verify_inputs
