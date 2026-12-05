// glob-imported module named diagnostic vs the diagnostic tool
mod m { #[allow(dead_code)] pub mod diagnostic { pub fn on_unimplemented() {} } }
#[allow(unused_imports)]
use m::*;
#[diagnostic::on_unimplemented(message = "x")]
trait Tr {}
fn main() {}
