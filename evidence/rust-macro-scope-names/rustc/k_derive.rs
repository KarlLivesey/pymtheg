// a macro-expanded import binds Debug in the macro namespace (the Hash derive)
macro_rules! gen { () => { #[allow(unused_imports)] use std::hash::Hash as Debug; } }
gen!();
#[derive(Debug)]
pub struct S;
fn main() {}
