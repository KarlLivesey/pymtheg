// A macro-generated unit struct turns a plain `let x` into a path pattern.
macro_rules! gen { () => { #[allow(non_camel_case_types)] #[derive(Clone, Copy)] pub struct x; } }
gen!();
pub fn f(v: x) -> x { let x = v; x }
fn main() { let _ = f(x); }
