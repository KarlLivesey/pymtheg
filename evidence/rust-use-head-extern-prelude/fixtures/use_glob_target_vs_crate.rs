mod inner { pub mod dep { pub mod prelude { pub fn q() {} } } }
use inner::*;
pub use dep::prelude::*;
