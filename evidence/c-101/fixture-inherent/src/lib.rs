// SPDX-License-Identifier: MIT
pub struct Thing;
pub struct Other;
pub struct Wrapper<T>(pub T);
pub type Alias = Thing;

pub trait Named {
    fn shared() -> u32;
    fn describe(&self) -> u32 { 0 }
}

impl Thing {
    pub fn make() -> u32 { 1 }
    pub fn shared() -> u32 { 2 }
}

impl Named for Thing {
    fn shared() -> u32 { 3 }
}

impl Named for Other {
    fn shared() -> u32 { 4 }
}

impl<T: Default> Wrapper<T> {
    pub fn new() -> Self { Wrapper(T::default()) }
}

#[cfg(not(feature = "never"))]
impl Thing {
    pub fn gated() -> u32 { 5 }
}

#[cfg(feature = "never")]
impl Thing {
    pub fn gated() -> u32 { 6 }
}

macro_rules! make_impl {
    () => {
        impl Thing {
            pub fn made() -> u32 { 7 }
        }
    };
}
make_impl!();

macro_rules! twice {
    ($e:expr) => { $e + $e };
}

pub mod concrete {
    #[test]
    fn run() { crate::Thing::make(); }
}

pub mod imported {
    use crate::Thing;

    #[test]
    fn run() { Thing::make(); }
}

pub mod namesake {
    use crate::Thing;

    #[test]
    fn run() { Thing::shared(); }
}

pub mod trait_only {
    use crate::{Named, Other};

    #[test]
    fn run() { Other::shared(); }
}

pub mod trait_qualified {
    use crate::{Named, Thing};

    #[test]
    fn run() { <Thing as Named>::shared(); }
}

pub mod trait_path {
    use crate::{Named, Thing};

    #[test]
    fn run() { Named::describe(&Thing); }
}

pub mod generic_receiver {
    use crate::{Named, Thing};

    fn pick<T: Named>() -> u32 { T::shared() }

    #[test]
    fn run() { pick::<Thing>(); }
}

pub mod generic_impl {
    use crate::Wrapper;

    #[test]
    fn run() { let _: Wrapper<u32> = Wrapper::new(); }
}

pub mod written_arguments {
    use crate::Wrapper;

    #[test]
    fn run() { Wrapper::<u32>::new(); }
}

pub mod alias {
    use crate::Alias;

    #[test]
    fn run() { Alias::make(); }
}

pub mod generated {
    use crate::Thing;

    #[test]
    fn run() { Thing::made(); }
}

pub mod conditional {
    use crate::Thing;

    #[test]
    fn run() { Thing::gated(); }
}

pub mod standard {
    use crate::Thing;

    #[test]
    fn run() { assert_eq!(Thing::make(), 1); }
}

pub mod repeated {
    use crate::Thing;

    #[test]
    fn run() { twice!(Thing::make()); }
}

pub mod cross_crate {
    #[test]
    fn run() { helpers::Helper::build(); }
}

pub mod cross_generated {
    #[test]
    fn run() { helpers::Helper::kept(); }
}
