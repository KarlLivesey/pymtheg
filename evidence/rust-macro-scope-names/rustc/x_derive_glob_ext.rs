// derive name supplied by a glob that also exports a different derive under the std name
mod m { #[allow(unused_imports)] pub use std::hash::Hash as Debug; }
#[allow(unused_imports)]
use m::*;
#[derive(Debug)]
struct S;
fn main() {}
