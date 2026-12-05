// macro-expanded `mod rustfmt` vs the rustfmt tool
macro_rules! gen { () => { #[allow(dead_code)] mod rustfmt { pub fn skip() {} } } }
#[rustfmt::skip]
fn f() {}
gen!();
fn main() { f() }
