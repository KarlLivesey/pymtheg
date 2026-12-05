pub fn leaf_rust() {}
pub fn mid_rust() { leaf_rust(); }
pub fn Shared() {}
pub struct Engine;
impl Engine { pub fn new() -> Self { Engine } pub fn step(&self) {} }
pub fn each(_f: impl Fn(&Engine)) {}
pub fn possible_caller() { each(|e| e.step()); }
