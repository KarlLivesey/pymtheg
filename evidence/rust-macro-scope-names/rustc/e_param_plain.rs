macro_rules! gen { () => { #[allow(non_camel_case_types)] #[derive(Clone, Copy)] pub struct x; } }
gen!();
pub fn f(x: x) -> x { x }
fn main() { let _ = f(x); }
