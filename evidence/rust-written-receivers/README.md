# Rust: locals typed inside std macro arguments

Bucket 6 of rank-rust-2, sampled on main `61534115` (19 Rust pins, source-only,
`evidence/rust-dyn-trait/sweep.sh`): of the only-blocker links, 8,125 of 14,450
were method calls inside std macro arguments (`assert_eq!(3, err.valid_up_to())`,
`format!("{}", alias.name())`) whose receiver, a local with no written type, got
no receiver facts. They now carry the local's value recipe, as outside the macro.

Level 2 50.29% → 50.31% (212 calls resolved; the rest now report the receiver's
own gap). 0 symbol keys and 0 definite links changed or lost; sample of 30 right
(`rdr.fill()` → `LineBufferReader::fill`, `rect.clip_right(10)` → `Rect::clip_right`).
