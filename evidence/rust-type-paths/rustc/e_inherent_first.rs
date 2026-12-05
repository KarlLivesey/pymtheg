// An inherent associated function wins over a trait one in scope.
struct Buffer;
mod a { pub trait Make { fn make() -> Self; } }
use a::Make;
impl Make for Buffer { fn make() -> Self { panic!("trait") } }
impl Buffer { fn make() -> Self { Buffer } }
fn main() { let _ = Buffer::make(); }
