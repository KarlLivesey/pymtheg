#!/bin/sh
# SPDX-License-Identifier: MIT
# C-57: the 19-pin comparison against main, from the dev server's pin copies.
# Usage: compare-all.sh MAIN_DIST PINS_DIR EMBASSY_PIN OUT_DIR
set -u
main="$1"; pins="$2"; embassy="$3"; out="$4"
bash evidence/c-57/compare-pins.sh "$main" dist "$out" "$embassy" \
  "$pins/helix-editor_helix" "$pins/actix_actix-web" "$pins/cberner_redb" \
  "$pins/rustls_rustls" "$pins/clap-rs_clap" "$pins/ratatui_ratatui" \
  "$pins/tree-sitter_tree-sitter" "$pins/tokio-rs_axum" \
  "$pins/BurntSushi_ripgrep" "$pins/crossbeam-rs_crossbeam" \
  "$pins/serde-rs_serde" "$pins/rust-lang_mdBook" "$pins/fjall-rs_fjall" \
  "$pins/RustCrypto_hashes" "$pins/rust-embedded_cortex-m" \
  "$pins/DioxusLabs_dioxus" "$pins/tauri-apps_tauri" \
  "$pins/alacritty_alacritty"
