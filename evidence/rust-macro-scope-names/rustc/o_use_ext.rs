// `use` head naming the extern prelude crate `core` while a macro generates `mod core`
macro_rules! gen { () => { #[allow(dead_code)] mod core { pub mod convert { pub enum Infallible {} } } } }
gen!();
#[allow(unused_imports)]
use core::convert::Infallible;
fn main() {}
