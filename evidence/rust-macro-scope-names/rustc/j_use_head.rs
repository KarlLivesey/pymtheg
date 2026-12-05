// `use` head `fmt` that a macro also generates as a module (2021)
macro_rules! gen { () => { mod std { pub mod fmt { pub struct Debug; } } } }
gen!();
use std::fmt::Write;
fn main() { let mut s = String::new(); let _ = write!(s, "x"); }
