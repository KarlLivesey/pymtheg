// edition 2024. turbofish inside a type (`Option<NonNull::<u8>>`, `-> HashMap::<K, V>`)
use std::collections::HashMap;
use std::ptr::NonNull;
pub fn f() -> Option<NonNull::<u8>> { None }
pub fn g() -> HashMap::<u8, u8> { HashMap::new() }
pub struct Wrapper<T>(T);
pub fn h() -> Option<Wrapper::<u8>> { None }
