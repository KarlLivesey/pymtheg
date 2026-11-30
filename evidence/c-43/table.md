# C-43 per-pin figures

Cold indexes of each pin, source-only and with the Rust toolchain route (rust-analyzer 1.98.1, offline, the measurement's own crate cache filled by `cargo fetch` and online `cargo metadata` on throwaway copies). Level 2 counts Rust links only (resolved, or a library target with a symbol); D20 library module links are given apart. Times and memory are observations.

## Level 2 and the route's state

| Pin | State | Rust links | Source-only Level 2 | of which assumption-marked | With the route | Toolchain checkout | Toolchain library (D24) | Confirmed | Kept where different | Library module links (D20) | RA wall s | RA CPU s | RA peak MiB | Index wall s, source-only / route |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| embassy-rs_embassy | unavailable (no Cargo.toml at the project root) | 515,233 | 174,016 (33.77%) | 268 | 174,016 (33.77%) | 0 | 0 | 0 | 0 | 0 | — | — | — | 1788.5 / 1740.3 |
| DioxusLabs_dioxus | partial (build script of atk-sys did not finish) | 150,404 | 73,311 (48.74%) | 3,668 | 73,311 (48.74%) | 0 | 0 | 0 | 0 | 0 | 376.3 | 1121.5 | 9721 | 456.4 / 1279.4 |
| helix-editor_helix | used | 90,583 | 40,673 (44.9%) | 2,491 | 73,474 (81.11%) | 10,848 | 21,953 | 14,155 | 5 | 0 | 132.5 | 1126.4 | 2452 | 96.3 / 351.7 |
| tauri-apps_tauri | partial (build script of atk-sys did not finish) | 88,113 | 42,580 (48.32%) | 3,401 | 42,580 (48.32%) | 0 | 0 | 0 | 0 | 0 | 112.4 | 539.8 | 5191 | 84.7 / 473.2 |
| actix_actix-web | used | 86,640 | 36,227 (41.81%) | 3,111 | 54,868 (63.33%) | 5,414 | 13,227 | 8,622 | 5 | 0 | 118.4 | 307.4 | 3026 | 78.6 / 308.1 |
| cberner_redb | used | 73,731 | 35,223 (47.77%) | 110 | 59,488 (80.68%) | 9,062 | 15,203 | 10,408 | 28 | 0 | 134.9 | 1962.4 | 2057 | 57.7 / 258.9 |
| rustls_rustls | used | 70,802 | 23,060 (32.57%) | 299 | 50,038 (70.67%) | 13,692 | 13,286 | 6,844 | 0 | 0 | 123 | 511.7 | 2372 | 117.9 / 300.9 |
| clap-rs_clap | used | 60,489 | 20,474 (33.85%) | 41 | 50,336 (83.22%) | 18,124 | 11,738 | 4,961 | 5 | 0 | 49.5 | 86.4 | 1669 | 46.8 / 150.3 |
| ratatui_ratatui | used | 60,424 | 25,892 (42.85%) | 1,793 | 45,864 (75.9%) | 11,819 | 8,153 | 10,143 | 1 | 0 | 76 | 309.8 | 2857 | 64.7 / 224.8 |
| tree-sitter_tree-sitter | used | 54,645 | 25,212 (46.14%) | 2,914 | 42,487 (77.75%) | 4,762 | 12,513 | 8,207 | 0 | 0 | 58.1 | 144.6 | 1656 | 53.1 / 160.3 |
| tokio-rs_axum | used | 41,067 | 16,583 (40.38%) | 1,144 | 22,085 (53.78%) | 1,537 | 3,965 | 2,546 | 0 | 0 | 37.9 | 87.1 | 1950 | 37.1 / 130.6 |
| BurntSushi_ripgrep | used | 39,819 | 26,307 (66.07%) | 1 | 36,136 (90.75%) | 4,111 | 5,718 | 9,894 | 2 | 0 | 24.9 | 48.9 | 1199 | 30.9 / 83 |
| crossbeam-rs_crossbeam | used | 34,081 | 19,138 (56.15%) | 0 | 28,324 (83.11%) | 2,943 | 6,243 | 1,521 | 0 | 0 | 43.4 | 57.2 | 1257 | 28.2 / 99.3 |
| alacritty_alacritty | partial (build script of crossfont did not finish) | 31,393 | 15,477 (49.3%) | 252 | 15,477 (49.3%) | 0 | 0 | 0 | 0 | 0 | 34 | 87.2 | 1683 | 25.7 / 100.8 |
| serde-rs_serde | used | 30,714 | 8,297 (27.01%) | 0 | 23,258 (75.72%) | 5,693 | 9,268 | 591 | 0 | 0 | 27.6 | 50.3 | 1144 | 36.2 / 101.8 |
| rust-lang_mdBook | used | 13,866 | 7,263 (52.38%) | 404 | 12,601 (90.88%) | 923 | 4,415 | 2,002 | 0 | 0 | 26.1 | 104.7 | 1904 | 18.8 / 85.9 |
| fjall-rs_fjall | used | 13,361 | 6,072 (45.45%) | 97 | 7,913 (59.22%) | 409 | 1,432 | 1,320 | 0 | 0 | 15.4 | 28 | 1095 | 11.8 / 49.1 |
| RustCrypto_hashes | used | 12,911 | 6,414 (49.68%) | 301 | 9,018 (69.85%) | 528 | 2,076 | 1,632 | 0 | 0 | 38.4 | 44.3 | 931 | 10 / 96.1 |
| rust-embedded_cortex-m | used | 5,531 | 3,347 (60.51%) | 7 | 4,277 (77.33%) | 249 | 681 | 611 | 0 | 0 | 14 | 33.4 | 931 | 6.3 / 38.9 |
| **19 pins** | 15 used | 1,473,807 | 605,566 (41.09%) | 20,302 | 825,551 (56.01%) | 90,114 | 129,871 | 83,457 | 46 | 0 | | | | |
| **15 used pins** | | 688,664 | 43.59% | | 75.53% | | | | | | | | |

No pin lost a source-only link or changed a source-only Level 2 link (`check` in each pin's JSON).

## Where the links source-only leaves open go (used pins)

Each open link is counted in the first bucket that applies (funnel.mjs). C-19 columns are C-19's own strict join on the same pins (evidence/c-19/joins), at the commit it measured: its checkout gain credited local bindings to their enclosing item, and its library gain is the part this first PR does not apply.

| Pin | Open after source-only | No answer at the name site | Gate: kind/namespace | Gate: known error classes | Gate: trait-method declaration | Gate: cfg other than test | Gate: cfg-variant guard | Gate: module twin, or module conditions unseen (review) | Gate: conditional candidates (review) | Gate: library/outside set kept | No identity: library item | of which pass the cfg gate | No identity: generated item | No identity: no graph symbol (fields…) | No identity: local binding | Library: source-only target kept | Library: outside the candidate set | Credited: checkout | Credited: library (D24) | C-19 checkout gain | C-19 library gain | C-19 gated | Route now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| helix-editor_helix | 49,651 | 4,357 | 51 | 40 | 1,558 | 0 | 0 | 0 | 0 | 0 | 712 | 688 | 505 | 473 | 7,954 | 0 | 0 | 10,848 | 21,953 | 19,518 | 25,034 | 90.96% | 81.11% |
| actix_actix-web | 49,944 | 4,507 | 272 | 61 | 1,358 | 0 | 0 | 0 | 0 | 0 | 417 | 390 | 1,040 | 1,241 | 3,942 | 0 | 0 | 5,414 | 13,227 | 19,439 | 24,639 | 84.82% | 63.33% |
| cberner_redb | 38,394 | 2,872 | 54 | 106 | 1,223 | 0 | 0 | 0 | 0 | 0 | 363 | 348 | 364 | 10 | 3,416 | 0 | 0 | 9,062 | 15,203 | 15,259 | 23,621 | 84.59% | 80.68% |
| rustls_rustls | 47,713 | 633 | 176 | 47 | 1,549 | 0 | 0 | 0 | 0 | 0 | 864 | 575 | 1,263 | 2,173 | 5,166 | 0 | 0 | 13,692 | 13,286 | 24,234 | 21,421 | 74.17% | 70.67% |
| clap-rs_clap | 39,979 | 4,978 | 21 | 454 | 1,234 | 0 | 0 | 0 | 0 | 0 | 332 | 307 | 363 | 0 | 2,165 | 0 | 0 | 18,124 | 11,738 | 16,761 | 10,837 | 83.1% | 83.22% |
| ratatui_ratatui | 34,256 | 2,963 | 69 | 25 | 1,400 | 0 | 0 | 0 | 0 | 0 | 248 | 244 | 1,279 | 601 | 4,104 | 0 | 0 | 11,819 | 8,153 | 18,261 | 12,691 | 87.96% | 75.9% |
| tree-sitter_tree-sitter | 29,425 | 1,568 | 31 | 17 | 1,114 | 0 | 0 | 0 | 0 | 0 | 433 | 389 | 745 | 53 | 6,173 | 0 | 0 | 4,762 | 12,513 | 13,032 | 15,362 | 90.3% | 77.75% |
| tokio-rs_axum | 24,208 | 10,635 | 34 | 44 | 459 | 0 | 0 | 0 | 0 | 0 | 85 | 85 | 197 | 611 | 1,325 | 0 | 0 | 1,537 | 3,965 | 5,515 | 7,354 | 68.68% | 53.78% |
| BurntSushi_ripgrep | 12,255 | 260 | 9 | 8 | 625 | 0 | 0 | 0 | 0 | 0 | 146 | 142 | 125 | 0 | 949 | 0 | 0 | 4,111 | 5,718 | 5,432 | 6,620 | 93.36% | 90.75% |
| crossbeam-rs_crossbeam | 14,929 | 4,698 | 39 | 185 | 227 | 0 | 0 | 0 | 0 | 0 | 20 | 19 | 18 | 10 | 310 | 0 | 0 | 2,943 | 6,243 | 7,454 | 8,272 | 94.18% | 83.11% |
| serde-rs_serde | 22,417 | 537 | 63 | 75 | 908 | 0 | 0 | 0 | 0 | 0 | 92 | 87 | 637 | 12 | 2,845 | 0 | 0 | 5,693 | 9,268 | 10,504 | 10,457 | 75.66% | 75.72% |
| rust-lang_mdBook | 6,570 | 164 | 6 | 3 | 346 | 0 | 0 | 0 | 0 | 0 | 155 | 155 | 38 | 0 | 495 | 0 | 0 | 923 | 4,415 | 1,009 | 4,597 | 95.25% | 90.88% |
| fjall-rs_fjall | 7,289 | 1,795 | 0 | 0 | 250 | 0 | 0 | 0 | 0 | 0 | 71 | 71 | 86 | 0 | 425 | 0 | 0 | 409 | 1,432 | 2,336 | 3,114 | 82.2% | 59.22% |
| RustCrypto_hashes | 6,412 | 2,419 | 5 | 26 | 121 | 0 | 0 | 0 | 0 | 0 | 173 | 173 | 20 | 131 | 778 | 0 | 0 | 528 | 2,076 | 1,349 | 2,716 | 78.06% | 69.85% |
| rust-embedded_cortex-m | 2,171 | 972 | 6 | 51 | 37 | 0 | 0 | 0 | 0 | 0 | 37 | 37 | 0 | 0 | 99 | 0 | 0 | 249 | 681 | 375 | 1,055 | 76.33% | 77.33% |
| **15 used pins** | 385,613 | 43,358 | 836 | 1,142 | 12,409 | 0 | 0 | 0 | 0 | 0 | 4,148 | 3,710 | 6,680 | 5,315 | 40,146 | 0 | 0 | 90,114 | 129,871 | 160,478 | 177,790 | | |
