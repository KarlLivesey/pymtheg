// macro-expanded import named test, expanded after the #[test] item
#[test]
fn t() {}
macro_rules! gen { () => { #[allow(unused_imports)] use std::prelude::v1::bench as test; } }
gen!();
fn main() {}
