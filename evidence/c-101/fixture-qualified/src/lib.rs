// SPDX-License-Identifier: MIT
pub mod left {
    pub fn chosen() -> u32 { 1 }
    pub fn pick<T: Default>() -> T { T::default() }
}
pub mod right {
    pub fn chosen() -> u32 { 2 }
}
#[cfg(not(feature = "never"))]
pub mod gated {
    pub fn chosen() -> u32 { 3 }
}
#[cfg(feature = "never")]
pub mod gated {
    pub fn chosen() -> u32 { 4 }
}
pub struct Thing;
impl Thing {
    pub fn make() -> u32 { 5 }
    pub fn read(&self) -> u32 { 6 }
}
pub trait Maker {
    fn make() -> u32;
}
impl Maker for Thing {
    fn make() -> u32 { 7 }
}
pub enum Choice {
    One(u32),
}
macro_rules! make_module {
    () => {
        pub mod made {
            pub fn chosen() -> u32 { 8 }
        }
    };
}
make_module!();
macro_rules! twice {
    ($e:expr) => { $e + $e };
}

pub mod plain {
    #[test]
    fn run() { crate::left::chosen(); }
}

pub mod imported {
    use crate::left;

    #[test]
    fn run() { left::chosen(); }
}

pub mod parent {
    pub fn helper() -> u32 { 9 }

    pub mod child {
        #[test]
        fn run() { super::helper(); }
    }
}

pub mod generic {
    #[test]
    fn run() { crate::left::pick::<u32>(); }
}

pub mod alias {
    use crate::left as other;

    #[test]
    fn run() { other::chosen(); }
}

pub mod alias_mismatch {
    use crate::right as left;

    #[test]
    fn run() { left::chosen(); }
}

pub mod same_name {
    #[test]
    fn run() { crate::right::chosen(); }
}

pub mod shadowed {
    use crate::*;

    mod left {
        pub fn chosen() -> u32 { 10 }
    }

    #[test]
    fn run() { left::chosen(); }
}

pub mod conditional {
    #[test]
    fn run() { crate::gated::chosen(); }
}

pub mod generated {
    #[test]
    fn run() { crate::made::chosen(); }
}

pub mod associated {
    #[test]
    fn run() { crate::Thing::make(); }
}

pub mod trait_call {
    use crate::Maker;

    #[test]
    fn run() { <crate::Thing as Maker>::make(); }
}

pub mod method_path {
    #[test]
    fn run() { crate::Thing::read(&crate::Thing); }
}

pub mod variant {
    #[test]
    fn run() { crate::Choice::One(1); }
}

pub mod library {
    #[test]
    fn run() { ::core::convert::identity(1); }
}

pub mod standard {
    #[test]
    fn run() { assert_eq!(crate::left::chosen(), 1); }
}

pub mod repeated {
    #[test]
    fn run() { twice!(crate::left::chosen()); }
}

pub mod cross_crate {
    #[test]
    fn run() { helpers::shared(); }
}

pub mod cross_generated {
    #[test]
    fn run() { helpers::kept(); }
}
