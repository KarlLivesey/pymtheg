// SPDX-License-Identifier: MIT
pub mod left {
    pub fn chosen() -> u32 { 1 }
}

macro_rules! local {
    ($e:expr) => { $e };
}

macro_rules! twice {
    ($e:expr) => { $e + $e };
}

pub mod native {
    use crate::left::chosen;

    #[test]
    fn run() { chosen(); }
}

pub mod standard {
    use crate::left::chosen;

    #[test]
    fn run() { assert_eq!(chosen(), 1); }
}

pub mod stacked {
    use crate::left::chosen;

    #[test]
    #[stack_macros::keep]
    fn run() { chosen(); }
}

pub mod wrapped {
    use crate::left::chosen;

    #[stack_macros::wrap_test]
    fn run() { chosen(); }
}

#[stack_macros::keep]
pub mod module {
    use crate::left::chosen;

    #[test]
    fn run() { chosen(); }
}

pub mod bang {
    use crate::left::chosen;

    #[test]
    fn run() { stack_macros::passthrough!(chosen()); }
}

pub mod rules {
    use crate::left::chosen;

    #[test]
    fn run() { local!(chosen()); }
}

pub mod repeated {
    use crate::left::chosen;

    #[test]
    fn run() { assert_eq!(twice!(chosen()), 2); }
}

pub mod excluded {
    use crate::left::chosen;

    #[cfg(feature = "never")]
    #[test]
    fn run() { chosen(); }
}
