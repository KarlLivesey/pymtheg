mod inner { pub mod std { pub mod io { pub fn read() {} } } }
use inner::*;
pub use std::io;
