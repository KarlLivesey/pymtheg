mod inner { pub mod core { pub mod mem { pub fn swap() {} } } }
use inner::*;
pub use core::mem;
