mod inner { pub mod std { pub mod io { pub fn read() {} } } }
use inner::*;
pub fn g() { std::io::read(); }
