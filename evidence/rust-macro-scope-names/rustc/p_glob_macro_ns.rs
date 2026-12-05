// glob-imported bang macro vs macro-expanded import of another macro under the same name
mod m { macro_rules! a { () => { 1 } } pub(crate) use a; }
mod o { macro_rules! b { () => { 2 } } pub(crate) use b; }
use m::*;
macro_rules! gen { () => { #[allow(unused_imports)] use crate::o::b as a; } }
gen!();
fn main() { let _: i32 = a!(); }
