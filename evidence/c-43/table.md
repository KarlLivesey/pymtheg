# C-43 per-pin figures

Cold indexes of each pin, source-only and with the Rust toolchain route (rust-analyzer 1.98.1, offline, the measurement's own crate cache filled by `cargo fetch` and online `cargo metadata` on throwaway copies). Level 2 counts Rust links only (resolved, or a library target with a symbol); D20 library module links are given apart. Times and memory are observations.

## Level 2 and the route's state

| Pin | State | Rust links | Source-only Level 2 | of which assumption-marked | With the route | Toolchain-decided | Confirmed | Kept where different | Library module links (D20) | RA wall s | RA CPU s | RA peak MiB | Index wall s, source-only / route |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| embassy-rs_embassy | unavailable (no Cargo.toml at the project root) | 515,233 | 174,016 (33.77%) | 268 | 174,016 (33.77%) | 0 | 0 | 0 | 0 | — | — | — | 1788.5 / 1740.3 |
| DioxusLabs_dioxus | partial (build script of atk-sys did not finish) | 150,404 | 73,311 (48.74%) | 3,668 | 73,311 (48.74%) | 0 | 0 | 0 | 0 | 374.3 | 1106.8 | 9718 | 428.9 / 1316 |
| helix-editor_helix | used | 90,583 | 40,673 (44.9%) | 2,491 | 51,521 (56.88%) | 10,848 | 14,155 | 5 | 0 | 112.8 | 1083.3 | 2461 | 86.8 / 337.5 |
| tauri-apps_tauri | partial (build script of atk-sys did not finish) | 88,113 | 42,580 (48.32%) | 3,401 | 42,580 (48.32%) | 0 | 0 | 0 | 0 | 105.7 | 514.4 | 5200 | 82.9 / 472.3 |
| actix_actix-web | used | 86,640 | 36,227 (41.81%) | 3,111 | 41,641 (48.06%) | 5,414 | 8,622 | 5 | 0 | 106.6 | 307.8 | 3045 | 91.3 / 276.6 |
| cberner_redb | used | 73,731 | 35,223 (47.77%) | 110 | 44,285 (60.06%) | 9,062 | 10,408 | 28 | 0 | 137.7 | 1942.9 | 2061 | 62.1 / 264.4 |
| rustls_rustls | used | 70,802 | 23,060 (32.57%) | 299 | 36,752 (51.91%) | 13,692 | 6,844 | 0 | 0 | 111.2 | 512.8 | 2368 | 125.3 / 284.7 |
| clap-rs_clap | used | 60,489 | 20,474 (33.85%) | 41 | 38,598 (63.81%) | 18,124 | 4,961 | 5 | 0 | 49.1 | 85.7 | 1670 | 47.2 / 139.4 |
| ratatui_ratatui | used | 60,424 | 25,892 (42.85%) | 1,793 | 37,711 (62.41%) | 11,819 | 10,143 | 1 | 0 | 72 | 279.5 | 2859 | 66.2 / 200.4 |
| tree-sitter_tree-sitter | used | 54,645 | 25,212 (46.14%) | 2,914 | 29,974 (54.85%) | 4,762 | 8,207 | 0 | 0 | 52.5 | 129.9 | 1653 | 48.7 / 141.5 |
| tokio-rs_axum | used | 41,067 | 16,583 (40.38%) | 1,144 | 18,120 (44.12%) | 1,537 | 2,546 | 0 | 0 | 39 | 87.7 | 1950 | 37.9 / 127 |
| BurntSushi_ripgrep | used | 39,819 | 26,307 (66.07%) | 1 | 30,418 (76.39%) | 4,111 | 9,894 | 2 | 0 | 24.2 | 47.8 | 1197 | 29.7 / 70.1 |
| crossbeam-rs_crossbeam | used | 34,081 | 19,138 (56.15%) | 0 | 22,081 (64.79%) | 2,943 | 1,521 | 0 | 0 | 37.3 | 50.3 | 1251 | 27 / 81.7 |
| alacritty_alacritty | partial (build script of crossfont did not finish) | 31,393 | 15,477 (49.3%) | 252 | 15,477 (49.3%) | 0 | 0 | 0 | 0 | 34.9 | 88.9 | 1695 | 25.2 / 105.6 |
| serde-rs_serde | used | 30,714 | 8,297 (27.01%) | 0 | 13,990 (45.55%) | 5,693 | 591 | 0 | 0 | 25.3 | 45.8 | 1146 | 32.7 / 89.2 |
| rust-lang_mdBook | used | 13,866 | 7,263 (52.38%) | 404 | 8,186 (59.04%) | 923 | 2,002 | 0 | 0 | 25.9 | 103.6 | 1899 | 18.9 / 79.9 |
| fjall-rs_fjall | used | 13,361 | 6,072 (45.45%) | 97 | 6,481 (48.51%) | 409 | 1,320 | 0 | 0 | 15.7 | 28.5 | 1097 | 11.8 / 43.7 |
| RustCrypto_hashes | used | 12,911 | 6,414 (49.68%) | 301 | 6,942 (53.77%) | 528 | 1,632 | 0 | 0 | 35.5 | 41.3 | 932 | 9.9 / 86.3 |
| rust-embedded_cortex-m | used | 5,531 | 3,347 (60.51%) | 7 | 3,596 (65.02%) | 249 | 611 | 0 | 0 | 14.3 | 33.3 | 929 | 6.1 / 34.1 |
| **19 pins** | 15 used | 1,473,807 | 605,566 (41.09%) | 20,302 | 695,680 (47.20%) | 90,114 | 83,457 | 46 | 0 | | | | |
| **15 used pins** | | 688,664 | 43.59% | | 56.67% | | | | | | | | |

No pin lost a source-only link or changed a source-only Level 2 link (`check` in each pin's JSON).

## Where the links source-only leaves open go (used pins)

Each open link is counted in the first bucket that applies (funnel.mjs). C-19 columns are C-19's own strict join on the same pins (evidence/c-19/joins), at the commit it measured: its checkout gain credited local bindings to their enclosing item, and its library gain is the part this first PR does not apply.

| Pin | Open after source-only | No answer at the name site | Gate: kind/namespace | Gate: known error classes | Gate: trait-method declaration | Gate: cfg other than test | Gate: cfg-variant guard | Gate: module twin, or module conditions unseen (review) | Gate: conditional candidates (review) | Gate: library/outside set kept | No identity: library item | of which pass the cfg gate | No identity: generated item | No identity: no graph symbol (fields…) | No identity: local binding | Credited | C-19 checkout gain | C-19 library gain | C-19 gated | Route now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| helix-editor_helix | 49,651 | 4,357 | 51 | 40 | 1,558 | 0 | 0 | 0 | 0 | 0 | 23,187 | 22,556 | 505 | 473 | 7,954 | 10,848 | 19,518 | 25,034 | 90.96% | 56.88% |
| actix_actix-web | 49,944 | 4,507 | 272 | 61 | 1,358 | 0 | 0 | 0 | 0 | 0 | 22,834 | 20,387 | 1,040 | 1,241 | 3,942 | 5,414 | 19,439 | 24,639 | 84.82% | 48.06% |
| cberner_redb | 38,394 | 2,872 | 54 | 106 | 1,223 | 0 | 0 | 0 | 0 | 0 | 19,167 | 15,384 | 364 | 10 | 3,416 | 9,062 | 15,259 | 23,621 | 84.59% | 60.06% |
| rustls_rustls | 47,713 | 633 | 176 | 47 | 1,549 | 0 | 0 | 0 | 0 | 0 | 18,482 | 13,605 | 1,263 | 2,173 | 5,166 | 13,692 | 24,234 | 21,421 | 74.17% | 51.91% |
| clap-rs_clap | 39,979 | 4,978 | 21 | 454 | 1,234 | 0 | 0 | 0 | 0 | 0 | 12,185 | 10,654 | 363 | 0 | 2,165 | 18,124 | 16,761 | 10,837 | 83.1% | 63.81% |
| ratatui_ratatui | 34,256 | 2,963 | 69 | 25 | 1,400 | 0 | 0 | 0 | 0 | 0 | 9,794 | 9,496 | 1,279 | 601 | 4,104 | 11,819 | 18,261 | 12,691 | 87.96% | 62.41% |
| tree-sitter_tree-sitter | 29,425 | 1,568 | 31 | 17 | 1,114 | 0 | 0 | 0 | 0 | 0 | 13,662 | 12,986 | 745 | 53 | 6,173 | 4,762 | 13,032 | 15,362 | 90.3% | 54.85% |
| tokio-rs_axum | 24,208 | 10,635 | 34 | 44 | 459 | 0 | 0 | 0 | 0 | 0 | 6,748 | 6,514 | 197 | 611 | 1,325 | 1,537 | 5,515 | 7,354 | 68.68% | 44.12% |
| BurntSushi_ripgrep | 12,255 | 260 | 9 | 8 | 625 | 0 | 0 | 0 | 0 | 0 | 6,027 | 5,786 | 125 | 0 | 949 | 4,111 | 5,432 | 6,620 | 93.36% | 76.39% |
| crossbeam-rs_crossbeam | 14,929 | 4,698 | 39 | 185 | 227 | 0 | 0 | 0 | 0 | 0 | 6,449 | 6,155 | 18 | 10 | 310 | 2,943 | 7,454 | 8,272 | 94.18% | 64.79% |
| serde-rs_serde | 22,417 | 537 | 63 | 75 | 908 | 0 | 0 | 0 | 0 | 0 | 10,225 | 8,481 | 637 | 12 | 2,845 | 5,693 | 10,504 | 10,457 | 75.66% | 45.55% |
| rust-lang_mdBook | 6,570 | 164 | 6 | 3 | 346 | 0 | 0 | 0 | 0 | 0 | 4,595 | 4,572 | 38 | 0 | 495 | 923 | 1,009 | 4,597 | 95.25% | 59.04% |
| fjall-rs_fjall | 7,289 | 1,795 | 0 | 0 | 250 | 0 | 0 | 0 | 0 | 0 | 2,823 | 2,721 | 86 | 0 | 425 | 409 | 2,336 | 3,114 | 82.2% | 48.51% |
| RustCrypto_hashes | 6,412 | 2,419 | 5 | 26 | 121 | 0 | 0 | 0 | 0 | 0 | 2,341 | 2,317 | 20 | 131 | 778 | 528 | 1,349 | 2,716 | 78.06% | 53.77% |
| rust-embedded_cortex-m | 2,171 | 972 | 6 | 51 | 37 | 0 | 0 | 0 | 0 | 0 | 736 | 635 | 0 | 0 | 99 | 249 | 375 | 1,055 | 76.33% | 65.02% |
| **15 used pins** | 385,613 | 43,358 | 836 | 1,142 | 12,409 | 0 | 0 | 0 | 0 | 0 | 159,255 | 142,249 | 6,680 | 5,315 | 40,146 | 90,114 | 160,478 | 177,790 | | |
