mod inner { pub mod dep { pub fn f() {} } }
use inner::*;
pub fn g() { dep::f(); }
