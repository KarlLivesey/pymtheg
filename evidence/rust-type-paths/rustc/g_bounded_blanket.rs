// A blanket impl whose bound the type fails is not applicable: the checkout
// trait's impl is chosen.
struct Buffer;
mod a { pub trait Make { fn make() -> Self; } }
mod lib { pub trait Any2 { fn make() -> Self; } impl<T: Copy + Default> Any2 for T { fn make() -> Self { T::default() } } }
use a::Make;
#[allow(unused_imports)]
use lib::Any2;
impl Make for Buffer { fn make() -> Self { Buffer } }
fn main() { let _ = Buffer::make(); }
