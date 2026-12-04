#!/usr/bin/env bash
# Run with the pinned rustc. Each fixture uses distinct return types to prove
# which file the compiler opens, without running the resulting code.
set -euo pipefail
stage=$(mktemp -d "$1/rust-parent-path-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

compile() {
  local root="$1" name="$2" path="$3" type="$4"
  printf '#[path = "%s"] mod chosen;\nfn main() { let _: %s = chosen::pick(); }\n' "$path" "$type" > "$root/tools/nested/main.rs"
  rustc --edition=2024 --crate-name "$name" --emit=metadata \
    "$root/tools/nested/main.rs" -o "$stage/$name.rmeta"
  printf '%s selected %s\n' "$name" "$type"
}

rustc --version
root="$stage/checkout"
mkdir -p "$root/tools/nested" "$root/shared" "$root/other" "$root/alternate/part"
printf '%s\n' 'pub fn pick() -> u8 { 1 }' > "$root/shared/mod.rs"
printf '%s\n' 'pub fn pick() -> u16 { 2 }' > "$root/other/mod.rs"
compile "$root" captured_parent ../../shared/mod.rs u8
compile "$root" retargeted_parent ../../other/mod.rs u16

printf '%s\n' 'pub fn pick() -> u8 { 1 }' > "$root/tools/nested/pick.rs"
printf '%s\n' 'pub fn pick() -> u16 { 2 }' > "$root/alternate/pick.rs"
ln -s ../../alternate/part "$root/tools/nested/via_link"
compile "$root" embedded_parent via_link/../pick.rs u16

printf '%s\n' 'pub fn pick() -> u32 { 3 }' > "$stage/outside.rs"
compile "$root" outside_checkout ../../../outside.rs u32
