mod inner { pub mod dep { pub fn f() {} } }
use inner::*;
pub use dep::f;
