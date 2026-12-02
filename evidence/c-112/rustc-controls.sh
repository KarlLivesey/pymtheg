#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-112 rustc controls: the tuple-element attribute shapes the parser controls
# use, compiled and run under each feature setting, and the malformed shapes,
# which rustc must reject. Prints one JSON line per case.
set -uo pipefail
out=${1:?pass an empty scratch directory}
cd "$out" || exit 2
run() { # name expected-tuple features...
  local name=$1 expect=$2; shift 2
  local flags=() f
  for f in "$@"; do flags+=(--cfg "feature=\"$f\""); done
  cat > "$name.rs" <<RS
fn on() -> u8 { 2 }
#[allow(dead_code)]
fn off() -> u8 { 3 }
fn main() {
    let t = $SHAPE;
    assert_eq!(format!("{:?}", t), "$expect");
}
RS
  if rustc --edition 2021 -o "$name" "${flags[@]}" "$name.rs" 2>"$name.err" && ./"$name"; then
    echo "{\"name\":\"$name\",\"compiledAndRan\":true}"
  else
    echo "{\"name\":\"$name\",\"compiledAndRan\":false}"
  fi
}
SHAPE='(1u8, #[cfg(feature = "control")] on(),)'
run enabled '(1, 2)' control
run disabled '(1,)'
SHAPE='(1u8, #[cfg(not(feature = "control"))] off(), on())'
run complementEnabled '(1, 2)' control
run complementDisabled '(1, 3, 2)'
SHAPE='(1u8, #[cfg(feature = "control")] #[cfg(feature = "second")] on())'
run multipleBoth '(1, 2)' control second
run multipleOne '(1,)' control
SHAPE='(#[cfg(feature = "control")] on(), 1u8)'
run firstEnabled '(2, 1)' control
run firstDisabled '(1,)'
SHAPE='(1u8, on(), off())'
run ordinary '(1, 2, 3)'
for shape in 'attributeOnly|(1u8, #[cfg(feature = "control")])' \
  'attributeComma|(1u8, #[cfg(feature = "control")], 2u8)' \
  'noComma|(1u8 #[cfg(feature = "control")] on())' \
  'innerAttribute|(1u8, #![cfg(feature = "control")] on())'; do
  name=malformed-${shape%%|*}
  printf 'fn on() -> u8 { 2 }\nfn main() { let _t = %s; }\n' "${shape#*|}" > "$name.rs"
  if rustc --edition 2021 --cfg 'feature="control"' -o "$name" "$name.rs" 2>"$name.err"; then
    echo "{\"name\":\"$name\",\"rejected\":false}"
  else
    echo "{\"name\":\"$name\",\"rejected\":true,\"error\":$(grep -m1 '^error' "$name.err" | sed 's/"/\\"/g; s/.*/"&"/')}"
  fi
done
echo "{\"compiler\":\"$(rustc --version | cut -d' ' -f1-2)\"}"
