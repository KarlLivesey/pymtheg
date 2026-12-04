mod inner { pub mod dep { pub fn f() {} } }
pub fn g() { use inner::*; use dep::f; f(); }
