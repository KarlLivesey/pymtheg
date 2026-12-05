// `let mut x` with a macro-generated unit struct x in scope.
macro_rules! gen { () => { #[allow(non_camel_case_types)] #[derive(Clone, Copy)] pub struct x; } }
gen!();
pub fn f(v: x) -> x { let mut x = v; x = v; x }
fn main() { let _ = f(x); }
